import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import { getProjectStoragePaths } from '../config/storageConfig.js';
import { sanitizeFilename, validateUploadedFile } from '../utils/security.js';
import { sha256Hex } from './cryptoService.js';
import { atomicWriteFileSync, fileStorageService, type ProjectFileCategory } from './fileStorageService.js';
import { recordAuditEvent } from './auditService.js';
import { detectEngineeringFormat, type CadFormatDefinition } from './cadFormatRegistry.js';
import { processDxfBuffer } from './cadProcessors/dxfProcessor.js';
import { processGcodeBuffer } from './cadProcessors/gcodeProcessor.js';
import { processObjBuffer, processStlBuffer } from './cadProcessors/meshProcessor.js';
import { inspectNativeCadContainer } from './cadProcessors/nativeInspector.js';
import { processIgesBuffer, processStepBuffer } from './cadProcessors/stepIgesProcessor.js';
import type { CadProcessingOutput, ViewerPayload } from './cadProcessors/types.js';

export const DEFAULT_MAX_UPLOAD_BYTES = 50 * 1024 * 1024; // 50 MB
export const DEFAULT_PROJECT_QUOTA_BYTES = 500 * 1024 * 1024; // 500 MB
export const DEFAULT_PROCESSING_TIMEOUT_MS = 15000;
const MAX_CONCURRENT_JOBS = 2;

export interface UploadIngestionInput {
  projectId: string;
  componentId?: string | null;
  componentRevision?: string | null;
  originalFilename: string;
  buffer: Buffer;
  uploadedBy: string;
  idempotencyKey?: string;
  processingTimeoutMs?: number;
}

export interface IngestedFileSummary {
  file: any;
  job: any;
  duplicateOfFileId: string | null;
}

interface QueuedTask {
  jobId: string;
  fileId: string;
  projectId: string;
  format: CadFormatDefinition;
  timeoutMs: number;
  cancelled: boolean;
}

export class CadIngestionService {
  private get db(): DatabaseSync {
    return getDb();
  }

  private queue: QueuedTask[] = [];
  private activeCount = 0;
  private activeWaiters = new Map<string, Array<() => void>>();

  /**
   * Validates, stores, registers, and enqueues an engineering file upload for processing.
   * Never trusts client MIME types or unsanitized filenames.
   */
  public ingestUploadedFile(input: UploadIngestionInput): IngestedFileSummary {
    const safeName = sanitizeFilename(input.originalFilename);
    // Validate buffer size & dangerous double extensions
    validateUploadedFile(safeName, input.buffer, DEFAULT_MAX_UPLOAD_BYTES);

    // Check per-project storage quota
    const quotaRow = this.db
      .prepare('SELECT COALESCE(SUM(file_size), 0) AS totalBytes FROM files WHERE project_id = ? AND deleted_at IS NULL;')
      .get(input.projectId) as { totalBytes: number };
    if (Number(quotaRow?.totalBytes || 0) + input.buffer.length > DEFAULT_PROJECT_QUOTA_BYTES) {
      throw new Error('Project storage quota exceeded (500 MB maximum active file storage per project)');
    }

    // Format & signature verification
    const detection = detectEngineeringFormat(safeName, input.buffer);
    if (!detection.valid || !detection.format) {
      throw new Error(detection.error || detection.detectedNote);
    }
    const fmt = detection.format;

    // Duplicate detection by SHA-256 within project
    const checksum = sha256Hex(input.buffer);
    const existingDup = this.db
      .prepare('SELECT id FROM files WHERE project_id = ? AND checksum = ? AND deleted_at IS NULL LIMIT 1;')
      .get(input.projectId, checksum) as { id: string } | undefined;

    // Idempotency check if same idempotencyKey already created a job
    if (input.idempotencyKey) {
      const existingJob = this.db
        .prepare('SELECT * FROM file_processing_jobs WHERE project_id = ? AND idempotency_key = ? LIMIT 1;')
        .get(input.projectId, input.idempotencyKey) as any;
      if (existingJob) {
        return {
          file: this.getFileRecord(existingJob.file_id),
          job: this.mapJobRow(existingJob),
          duplicateOfFileId: existingDup?.id || null,
        };
      }
    }

    const stored = fileStorageService.storeProjectFile({
      projectId: input.projectId,
      componentId: input.componentId || null,
      componentRevision: input.componentRevision || null,
      originalFilename: safeName,
      buffer: input.buffer,
      category: fmt.storageCategory as ProjectFileCategory,
      uploadedBy: input.uploadedBy,
      fileTypeOverride: fmt.category,
      mimeTypeOverride: fmt.mimeTypes[0],
    });

    const jobId = `job-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();
    const initialStatus = fmt.supportStatus === 'REQUIRES_CONVERSION' ? 'REQUIRES_CONVERSION' : 'QUEUED';

    runInTransaction(() => {
      this.db
        .prepare(
          `UPDATE files SET
            format_code = ?, format_category = ?, processing_status = ?,
            conversion_guidance = ?, is_duplicate_of = ?
           WHERE id = ?;`
        )
        .run(
          fmt.code,
          fmt.category,
          initialStatus,
          fmt.conversionGuidance,
          existingDup?.id || null,
          stored.id
        );

      this.db
        .prepare(
          `INSERT INTO file_processing_jobs (
            id, file_id, project_id, processor, processing_stage, status,
            progress_percent, attempt_count, max_attempts, idempotency_key,
            created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'registered', 'queued', 10, 1, 3, ?, ?, ?, ?);`
        )
        .run(jobId, stored.id, input.projectId, fmt.processor, input.idempotencyKey || null, input.uploadedBy, now, now);

      recordAuditEvent(
        {
          userId: input.uploadedBy,
          projectId: input.projectId,
          actionType: 'cad_file_ingested',
          entityType: 'file',
          entityId: stored.id,
          actionSummary: `Ingested ${fmt.code} file "${safeName}" (${stored.fileSize} bytes, status=${fmt.supportStatus})`,
        },
        this.db
      );
    });

    this.enqueueJob({
      jobId,
      fileId: stored.id,
      projectId: input.projectId,
      format: fmt,
      timeoutMs: input.processingTimeoutMs ?? DEFAULT_PROCESSING_TIMEOUT_MS,
      cancelled: false,
    });

    return {
      file: this.getFileRecord(stored.id),
      job: this.getJobById(jobId),
      duplicateOfFileId: existingDup?.id || null,
    };
  }

  private enqueueJob(task: QueuedTask): void {
    this.queue.push(task);
    setImmediate(() => this.drainQueue());
  }

  private drainQueue(): void {
    while (this.activeCount < MAX_CONCURRENT_JOBS && this.queue.length > 0) {
      const next = this.queue.shift()!;
      if (next.cancelled) continue;
      this.activeCount++;
      this.executeTask(next)
        .catch((err) => {
          console.error('[CadIngestionService] Unhandled worker error:', err?.message);
        })
        .finally(() => {
          this.activeCount--;
          const waiters = this.activeWaiters.get(next.jobId) || [];
          this.activeWaiters.delete(next.jobId);
          waiters.forEach((fn) => fn());
          this.drainQueue();
        });
    }
  }

  public waitForJob(jobId: string, maxWaitMs = 20000): Promise<any> {
    const job = this.getJobById(jobId);
    if (!job) return Promise.resolve(null);
    if (['completed', 'failed', 'cancelled', 'timed_out', 'requires_conversion', 'unsupported'].includes(job.status)) {
      return Promise.resolve(job);
    }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        resolve(this.getJobById(jobId));
      }, maxWaitMs);
      const arr = this.activeWaiters.get(jobId) || [];
      arr.push(() => {
        clearTimeout(timer);
        resolve(this.getJobById(jobId));
      });
      this.activeWaiters.set(jobId, arr);
    });
  }

  private async executeTask(task: QueuedTask): Promise<void> {
    const startedAt = new Date().toISOString();
    try {
      this.db
        .prepare(
          `UPDATE file_processing_jobs
           SET status = 'running', processing_stage = 'parsing', progress_percent = 35, started_at = ?, updated_at = ?
           WHERE id = ?;`
        )
        .run(startedAt, startedAt, task.jobId);

      this.db
        .prepare("UPDATE files SET processing_status = 'PROCESSING' WHERE id = ?;")
        .run(task.fileId);

      const fileRow = this.db.prepare('SELECT * FROM files WHERE id = ? LIMIT 1;').get(task.fileId) as any;
      if (!fileRow || fileRow.deleted_at) {
        throw new Error('File no longer exists or was deleted before processing');
      }

      const { buffer } = fileStorageService.readVerifiedFile(task.fileId);

      const runWithTimeout = async (): Promise<CadProcessingOutput> => {
        if (task.timeoutMs <= 0) {
          throw new Error(`PROCESSING_TIMEOUT: exceeded ${task.timeoutMs}ms`);
        }
        return await Promise.race([
          new Promise<CadProcessingOutput>((resolve, reject) => {
            setImmediate(() => {
              try {
                resolve(
                  this.runFormatProcessor(task.format, buffer, fileRow.storage_path, fileRow.original_filename)
                );
              } catch (e) {
                reject(e);
              }
            });
          }),
          new Promise<never>((_, reject) => {
            setTimeout(() => reject(new Error(`PROCESSING_TIMEOUT: exceeded ${task.timeoutMs}ms`)), task.timeoutMs);
          }),
        ]);
      };

      const output = await runWithTimeout();
      this.persistProcessingResult(task, output);
    } catch (err: any) {
      const msg = err?.message || 'Processing error';
      const isTimeout = msg.includes('PROCESSING_TIMEOUT');
      const doneAt = new Date().toISOString();
      this.db
        .prepare(
          `UPDATE file_processing_jobs
           SET status = ?, processing_stage = 'error', error_code = ?, error_details = ?, completed_at = ?, updated_at = ?
           WHERE id = ?;`
        )
        .run(isTimeout ? 'timed_out' : 'failed', isTimeout ? 'TIMEOUT' : 'PARSE_ERROR', msg, doneAt, doneAt, task.jobId);

      this.db
        .prepare("UPDATE files SET processing_status = ? WHERE id = ?;")
        .run(isTimeout ? 'TIMED_OUT' : 'FAILED', task.fileId);
    }
  }

  private runFormatProcessor(
    format: CadFormatDefinition,
    buffer: Buffer,
    storagePath: string,
    originalFilename: string
  ): CadProcessingOutput {
    switch (format.processor) {
      case 'stl_processor':
        return processStlBuffer(buffer, originalFilename);
      case 'obj_processor':
        return processObjBuffer(buffer, originalFilename);
      case 'step_processor':
        return processStepBuffer(buffer, storagePath, originalFilename);
      case 'iges_processor':
        return processIgesBuffer(buffer, storagePath, originalFilename);
      case 'dxf_processor':
        return processDxfBuffer(buffer, originalFilename);
      case 'gcode_processor':
        return processGcodeBuffer(buffer, originalFilename);
      case 'native_container_inspector':
        return inspectNativeCadContainer(buffer, format, originalFilename);
      default:
        throw new Error(`No processor available for format ${format.code}`);
    }
  }

  private persistProcessingResult(task: QueuedTask, output: CadProcessingOutput): void {
    const now = new Date().toISOString();
    let viewerPayloadPath: string | null = null;
    if (output.viewerPayload) {
      const dirs = getProjectStoragePaths(task.projectId, true);
      viewerPayloadPath = path.join(dirs.analysisDir, `${task.fileId}.viewer.json`);
      atomicWriteFileSync(viewerPayloadPath, JSON.stringify(output.viewerPayload));
    }

    const finalJobStatus =
      output.supportStatus === 'REQUIRES_CONVERSION'
        ? 'requires_conversion'
        : output.supportStatus === 'UNSUPPORTED'
        ? 'unsupported'
        : 'completed';

    runInTransaction(() => {
      this.db
        .prepare(
          `INSERT INTO file_processing_results (
            id, file_id, job_id, project_id, format_code, support_status,
            processor_name, processor_version, measurement_basis, units, units_assumed,
            document_name, author, creation_timestamp, bounding_box_json,
            extracted_metadata_json, geometry_metadata_json, assembly_hierarchy_json,
            viewer_payload_path, warnings_json, provenance_json, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(file_id) DO UPDATE SET
            job_id = excluded.job_id,
            support_status = excluded.support_status,
            processor_name = excluded.processor_name,
            processor_version = excluded.processor_version,
            measurement_basis = excluded.measurement_basis,
            units = excluded.units,
            units_assumed = excluded.units_assumed,
            document_name = excluded.document_name,
            author = excluded.author,
            creation_timestamp = excluded.creation_timestamp,
            bounding_box_json = excluded.bounding_box_json,
            extracted_metadata_json = excluded.extracted_metadata_json,
            geometry_metadata_json = excluded.geometry_metadata_json,
            assembly_hierarchy_json = excluded.assembly_hierarchy_json,
            viewer_payload_path = excluded.viewer_payload_path,
            warnings_json = excluded.warnings_json,
            provenance_json = excluded.provenance_json,
            updated_at = excluded.updated_at;`
        )
        .run(
          `res-${randomUUID().slice(0, 10)}`,
          task.fileId,
          task.jobId,
          task.projectId,
          output.formatCode,
          output.supportStatus,
          output.processorName,
          output.processorVersion,
          output.measurementBasis,
          output.units,
          output.unitsAssumed ? 1 : 0,
          output.documentName,
          output.author,
          output.creationTimestamp,
          output.boundingBox ? JSON.stringify(output.boundingBox) : null,
          JSON.stringify(output.extractedMetadata),
          JSON.stringify(output.geometryMetadata),
          output.assemblyHierarchy ? JSON.stringify(output.assemblyHierarchy) : null,
          viewerPayloadPath,
          JSON.stringify(output.warnings),
          JSON.stringify(output.provenance),
          now,
          now
        );

      this.db
        .prepare(
          `UPDATE file_processing_jobs
           SET status = ?, processing_stage = 'persisted', progress_percent = 100, completed_at = ?, updated_at = ?
           WHERE id = ?;`
        )
        .run(finalJobStatus, now, now, task.jobId);

      this.db
        .prepare('UPDATE files SET processing_status = ? WHERE id = ?;')
        .run(output.supportStatus, task.fileId);
    });
  }

  public retryJob(fileId: string, actorUserId: string, timeoutMs = DEFAULT_PROCESSING_TIMEOUT_MS): any {
    const fileRow = this.db.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL LIMIT 1;').get(fileId) as any;
    if (!fileRow) throw new Error('File not found');

    const lastJob = this.db
      .prepare('SELECT * FROM file_processing_jobs WHERE file_id = ? ORDER BY created_at DESC LIMIT 1;')
      .get(fileId) as any;

    const attempt = (lastJob?.attempt_count || 0) + 1;
    const maxAttempts = lastJob?.max_attempts || 3;
    if (attempt > maxAttempts) {
      throw new Error(`Maximum retry attempts (${maxAttempts}) reached for file "${fileRow.original_filename}"`);
    }

    const { buffer } = fileStorageService.readVerifiedFile(fileId);
    const det = detectEngineeringFormat(fileRow.original_filename, buffer);
    if (!det.valid || !det.format) {
      throw new Error(det.error || 'Cannot retry invalid/unsupported file');
    }

    const jobId = `job-${randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO file_processing_jobs (
          id, file_id, project_id, processor, processing_stage, status,
          progress_percent, attempt_count, max_attempts, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'retry_queued', 'queued', 10, ?, ?, ?, ?, ?);`
      )
      .run(jobId, fileId, fileRow.project_id, det.format.processor, attempt, maxAttempts, actorUserId, now, now);

    this.enqueueJob({
      jobId,
      fileId,
      projectId: fileRow.project_id,
      format: det.format,
      timeoutMs,
      cancelled: false,
    });

    return this.getJobById(jobId);
  }

  public cancelJob(jobId: string): any {
    const task = this.queue.find((q) => q.jobId === jobId);
    if (task) task.cancelled = true;
    const now = new Date().toISOString();
    this.db
      .prepare(
        "UPDATE file_processing_jobs SET status = 'cancelled', processing_stage = 'cancelled', updated_at = ? WHERE id = ? AND status = 'queued';"
      )
      .run(now, jobId);
    return this.getJobById(jobId);
  }

  public listProjectFiles(projectId: string, filters?: { formatCategory?: string; processingStatus?: string }): any[] {
    const clauses: string[] = ['f.project_id = ?', 'f.deleted_at IS NULL'];
    const params: any[] = [projectId];

    if (filters?.formatCategory && filters.formatCategory !== 'All') {
      clauses.push('f.format_category = ?');
      params.push(filters.formatCategory);
    }
    if (filters?.processingStatus && filters.processingStatus !== 'All') {
      clauses.push('f.processing_status = ?');
      params.push(filters.processingStatus);
    }

    const rows = this.db
      .prepare(
        `SELECT f.*,
                r.measurement_basis, r.units, r.units_assumed, r.bounding_box_json,
                r.geometry_metadata_json, r.warnings_json, r.viewer_payload_path,
                (SELECT j.status FROM file_processing_jobs j WHERE j.file_id = f.id ORDER BY j.created_at DESC LIMIT 1) AS job_status,
                (SELECT j.id FROM file_processing_jobs j WHERE j.file_id = f.id ORDER BY j.created_at DESC LIMIT 1) AS job_id,
                (SELECT j.progress_percent FROM file_processing_jobs j WHERE j.file_id = f.id ORDER BY j.created_at DESC LIMIT 1) AS job_progress,
                (SELECT j.error_details FROM file_processing_jobs j WHERE j.file_id = f.id ORDER BY j.created_at DESC LIMIT 1) AS job_error
         FROM files f
         LEFT JOIN file_processing_results r ON r.file_id = f.id
         WHERE ${clauses.join(' AND ')}
         ORDER BY f.created_at DESC;`
      )
      .all(...params) as any[];

    return rows.map((row) => ({
      id: row.id,
      projectId: row.project_id,
      componentId: row.component_id || null,
      componentRevision: row.component_revision || null,
      originalFilename: row.original_filename,
      fileType: row.file_type,
      formatCode: row.format_code || null,
      formatCategory: row.format_category || row.file_type,
      mimeType: row.mime_type,
      fileSize: Number(row.file_size),
      checksum: row.checksum,
      category: row.category,
      uploadedBy: row.uploaded_by,
      processingStatus: row.processing_status || 'PENDING',
      processingVersion: Number(row.processing_version || 1),
      conversionGuidance: row.conversion_guidance || null,
      isDuplicateOf: row.is_duplicate_of || null,
      createdAt: row.created_at,
      hasViewerGeometry: Boolean(row.viewer_payload_path && fs.existsSync(row.viewer_payload_path)),
      units: row.units || null,
      unitsAssumed: Boolean(row.units_assumed),
      measurementBasis: row.measurement_basis || null,
      boundingBox: row.bounding_box_json ? JSON.parse(row.bounding_box_json) : null,
      geometrySummary: row.geometry_metadata_json ? JSON.parse(row.geometry_metadata_json) : null,
      warnings: row.warnings_json ? JSON.parse(row.warnings_json) : [],
      latestJob: row.job_id
        ? {
            id: row.job_id,
            status: row.job_status,
            progressPercent: Number(row.job_progress || 0),
            errorDetails: row.job_error || null,
          }
        : null,
    }));
  }

  public getFileRecord(fileId: string): any | null {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL LIMIT 1;').get(fileId) as any;
    if (!row) return null;
    return {
      id: row.id,
      projectId: row.project_id,
      componentId: row.component_id || null,
      componentRevision: row.component_revision || null,
      originalFilename: row.original_filename,
      fileType: row.file_type,
      formatCode: row.format_code || null,
      formatCategory: row.format_category || row.file_type,
      mimeType: row.mime_type,
      fileSize: Number(row.file_size),
      checksum: row.checksum,
      category: row.category,
      uploadedBy: row.uploaded_by,
      processingStatus: row.processing_status || 'PENDING',
      conversionGuidance: row.conversion_guidance || null,
      isDuplicateOf: row.is_duplicate_of || null,
      createdAt: row.created_at,
    };
  }

  public getFileProcessingDetails(fileId: string): any | null {
    const file = this.getFileRecord(fileId);
    if (!file) return null;

    const jobs = (
      this.db
        .prepare('SELECT * FROM file_processing_jobs WHERE file_id = ? ORDER BY created_at DESC;')
        .all(fileId) as any[]
    ).map((j) => this.mapJobRow(j));

    const resRow = this.db
      .prepare('SELECT * FROM file_processing_results WHERE file_id = ? LIMIT 1;')
      .get(fileId) as any;

    const result = resRow
      ? {
          id: resRow.id,
          formatCode: resRow.format_code,
          supportStatus: resRow.support_status,
          processorName: resRow.processor_name,
          processorVersion: resRow.processor_version,
          measurementBasis: resRow.measurement_basis,
          units: resRow.units || null,
          unitsAssumed: Boolean(resRow.units_assumed),
          documentName: resRow.document_name || null,
          author: resRow.author || null,
          creationTimestamp: resRow.creation_timestamp || null,
          boundingBox: resRow.bounding_box_json ? JSON.parse(resRow.bounding_box_json) : null,
          extractedMetadata: JSON.parse(resRow.extracted_metadata_json || '{}'),
          geometryMetadata: JSON.parse(resRow.geometry_metadata_json || '{}'),
          assemblyHierarchy: resRow.assembly_hierarchy_json ? JSON.parse(resRow.assembly_hierarchy_json) : null,
          hasViewerGeometry: Boolean(resRow.viewer_payload_path && fs.existsSync(resRow.viewer_payload_path)),
          warnings: JSON.parse(resRow.warnings_json || '[]'),
          provenance: JSON.parse(resRow.provenance_json || '{}'),
          createdAt: resRow.created_at,
          updatedAt: resRow.updated_at,
        }
      : null;

    return { file, jobs, result };
  }

  public getViewerGeometryPayload(fileId: string): ViewerPayload | null {
    const resRow = this.db
      .prepare(
        `SELECT r.viewer_payload_path
         FROM file_processing_results r
         JOIN files f ON f.id = r.file_id
         WHERE r.file_id = ? AND f.deleted_at IS NULL LIMIT 1;`
      )
      .get(fileId) as { viewer_payload_path: string | null } | undefined;

    if (!resRow?.viewer_payload_path || !fs.existsSync(resRow.viewer_payload_path)) {
      return null;
    }
    return JSON.parse(fs.readFileSync(resRow.viewer_payload_path, 'utf8')) as ViewerPayload;
  }

  public getJobById(jobId: string): any | null {
    const row = this.db.prepare('SELECT * FROM file_processing_jobs WHERE id = ? LIMIT 1;').get(jobId) as any;
    return row ? this.mapJobRow(row) : null;
  }

  public deleteProjectFile(fileId: string, actorUserId: string): boolean {
    const fileRow = this.db.prepare('SELECT * FROM files WHERE id = ? AND deleted_at IS NULL LIMIT 1;').get(fileId) as any;
    if (!fileRow) return false;

    const now = new Date().toISOString();
    runInTransaction(() => {
      this.db.prepare('UPDATE files SET deleted_at = ? WHERE id = ?;').run(now, fileId);
      recordAuditEvent(
        {
          userId: actorUserId,
          projectId: fileRow.project_id,
          actionType: 'cad_file_deleted',
          entityType: 'file',
          entityId: fileId,
          actionSummary: `Soft-deleted CAD/CAM file "${fileRow.original_filename}"`,
        },
        this.db
      );
    });
    return true;
  }

  private mapJobRow(j: any): any {
    return {
      id: j.id,
      fileId: j.file_id,
      projectId: j.project_id,
      processor: j.processor,
      processingStage: j.processing_stage,
      status: j.status,
      progressPercent: Number(j.progress_percent),
      attemptCount: Number(j.attempt_count),
      maxAttempts: Number(j.max_attempts),
      startedAt: j.started_at || null,
      completedAt: j.completed_at || null,
      errorCode: j.error_code || null,
      errorDetails: j.error_details || null,
      createdAt: j.created_at,
      updatedAt: j.updated_at,
    };
  }
}

export const cadIngestionService = new CadIngestionService();
