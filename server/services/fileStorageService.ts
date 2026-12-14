import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { getDb, runInTransaction } from '../db/client.js';
import {
  assertPathInsideRoot,
  getProjectStoragePaths,
  getStoragePaths,
  validateSafeIdentifier,
} from '../config/storageConfig.js';
import { sanitizeFilename, validateUploadedFile } from '../utils/security.js';
import { sha256Hex, sha256File } from './cryptoService.js';
import { recordAuditEvent } from './auditService.js';

export type ProjectFileCategory = 'cad' | 'reports' | 'drawings' | 'attachments' | 'analysis' | 'copilot';

export interface StoredFileRecord {
  id: string;
  projectId: string;
  componentId: string | null;
  componentRevision: string | null;
  originalFilename: string;
  storedFilename: string;
  fileType: string;
  mimeType: string;
  fileSize: number;
  storagePath: string;
  checksum: string;
  category: string;
  uploadedBy: string;
  deletedAt: string | null;
  createdAt: string;
  updatedAt?: string | null;
  integrityStatus?: 'ok' | 'missing' | 'corrupted';
}

export interface FileVersionRecord {
  id: string;
  fileId: string;
  versionNumber: number;
  storagePath: string;
  checksum: string;
  fileSize: number;
  createdAt: string;
}

/**
 * Writes a file atomically via a temporary file + fsync + rename so crashes never leave half-written blobs.
 */
export function atomicWriteFileSync(targetPath: string, data: Buffer | string, mode = 0o640): void {
  const dir = path.dirname(targetPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
  }
  const tmpPath = `${targetPath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 7)}`;
  const fd = fs.openSync(tmpPath, 'w', mode);
  try {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data;
    fs.writeSync(fd, buf);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmpPath, targetPath);
}

function getCategoryDir(projectId: string, category: ProjectFileCategory): string {
  const dirs = getProjectStoragePaths(projectId, true);
  switch (category) {
    case 'cad':
      return dirs.cadDir;
    case 'reports':
      return dirs.reportsDir;
    case 'drawings':
      return dirs.drawingsDir;
    case 'analysis':
      return dirs.analysisDir;
    case 'copilot':
      return dirs.copilotDir;
    default:
      return dirs.attachmentsDir;
  }
}

export class FileStorageService {
  private get db(): DatabaseSync {
    return getDb();
  }

  /**
   * Saves a validated uploaded or generated file into persistent project storage
   * with atomic write, SHA-256 checksum, version tracking, and audit record.
   */
  public storeProjectFile(input: {
    projectId: string;
    componentId?: string | null;
    componentRevision?: string | null;
    originalFilename: string;
    buffer: Buffer;
    category?: ProjectFileCategory;
    uploadedBy?: string;
    existingFileId?: string;
    fileTypeOverride?: string;
    mimeTypeOverride?: string;
    skipAudit?: boolean;
  }): StoredFileRecord {
    validateSafeIdentifier(input.projectId, 'project ID');
    const validated = validateUploadedFile(input.originalFilename, input.buffer);
    const category: ProjectFileCategory = (input.category ||
      (['cad', 'reports', 'drawings', 'analysis', 'copilot', 'attachments'].includes(validated.fileType)
        ? validated.fileType
        : 'attachments')) as ProjectFileCategory;

    const targetDir = getCategoryDir(input.projectId, category);
    const uuidPrefix = randomUUID().slice(0, 12);
    const storedFilename = `${uuidPrefix}_${validated.safeName}`;
    const fullPath = assertPathInsideRoot(targetDir, path.join(targetDir, storedFilename));
    const checksum = sha256Hex(input.buffer);
    const now = new Date().toISOString();
    const uploadedBy = input.uploadedBy || 'user-default-owner';

    // Atomic disk write first
    atomicWriteFileSync(fullPath, input.buffer);

    try {
      const fileType = input.fileTypeOverride || validated.fileType;
      const mimeType = input.mimeTypeOverride || validated.mimeType;

      if (input.existingFileId) {
        const existing = this.getFileById(input.existingFileId);
        if (!existing || existing.projectId !== input.projectId) {
          throw new Error('Existing file not found for versioning');
        }
        const verRow = this.db
          .prepare('SELECT COALESCE(MAX(version_number), 0) as maxVer FROM file_versions WHERE file_id = ?;')
          .get(existing.id) as { maxVer: number };
        const nextVer = (verRow?.maxVer ?? 0) + 1;

        runInTransaction(this.db, () => {
          this.db
            .prepare(
              `UPDATE files SET stored_filename = ?, file_size = ?, storage_path = ?, checksum = ?, mime_type = ?, deleted_at = NULL WHERE id = ?;`
            )
            .run(storedFilename, validated.sizeBytes, fullPath, checksum, mimeType, existing.id);

          this.db
            .prepare(
              `INSERT INTO file_versions (id, file_id, version_number, storage_path, checksum, file_size, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?);`
            )
            .run(`fver-${randomUUID()}`, existing.id, nextVer, fullPath, checksum, validated.sizeBytes, now);
        });
        return this.getFileById(existing.id)!;
      }

      const fileId = `file-${randomUUID()}`;
      runInTransaction(this.db, () => {
        if (input.componentId) {
          const comp = this.db
            .prepare('SELECT id FROM project_components WHERE id = ? AND project_id = ? LIMIT 1;')
            .get(input.componentId, input.projectId);
          if (!comp) {
            throw new Error('Target component does not belong to this project');
          }
        }
        this.db
          .prepare(
            `INSERT INTO files (
              id, project_id, component_id, component_revision, original_filename, stored_filename, file_type, mime_type,
              file_size, storage_path, checksum, category, uploaded_by, deleted_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?);`
          )
          .run(
            fileId,
            input.projectId,
            input.componentId || null,
            input.componentRevision || null,
            validated.safeName,
            storedFilename,
            fileType,
            mimeType,
            validated.sizeBytes,
            fullPath,
            checksum,
            category,
            uploadedBy,
            now,
            now
          );

        this.db
          .prepare(
            `INSERT INTO file_versions (id, file_id, version_number, storage_path, checksum, file_size, created_at)
             VALUES (?, ?, 1, ?, ?, ?, ?);`
          )
          .run(`fver-${randomUUID()}`, fileId, fullPath, checksum, validated.sizeBytes, now);

        if (!input.skipAudit) {
          recordAuditEvent(
            {
              userId: uploadedBy,
              projectId: input.projectId,
              actionType: 'file_uploaded',
              entityType: 'file',
              entityId: fileId,
              actionSummary: `Stored file "${validated.safeName}" (${validated.sizeBytes} bytes, sha256:${checksum.slice(0, 12)})`,
              metadata: { category, mimeType, sizeBytes: validated.sizeBytes, checksum },
            },
            this.db
          );
        }
      });

      return this.getFileById(fileId)!;
    } catch (err) {
      // Clean orphan file on DB error
      try {
        if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
      } catch {}
      throw err;
    }
  }

  public getFileById(fileId: string, withIntegrity = false): StoredFileRecord | null {
    const row = this.db.prepare('SELECT * FROM files WHERE id = ?;').get(fileId) as any;
    if (!row) return null;
    const mapped = this.mapRow(row);
    if (withIntegrity) {
      mapped.integrityStatus = this.verifyFileIntegrity(mapped).status;
    }
    return mapped;
  }

  public getFileVersions(fileId: string): FileVersionRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM file_versions WHERE file_id = ? ORDER BY version_number DESC;')
      .all(fileId) as any[];
    return rows.map((r) => ({
      id: r.id,
      fileId: r.file_id,
      versionNumber: r.version_number,
      storagePath: r.storage_path,
      checksum: r.checksum,
      fileSize: r.file_size,
      createdAt: r.created_at,
    }));
  }

  public listProjectFiles(
    projectId: string,
    options: { category?: string; includeIntegrity?: boolean; includeDeleted?: boolean } = {}
  ): StoredFileRecord[] {
    let sql = 'SELECT * FROM files WHERE project_id = ?';
    const params: any[] = [projectId];
    if (!options.includeDeleted) {
      sql += ' AND deleted_at IS NULL';
    }
    if (options.category) {
      sql += ' AND category = ?';
      params.push(options.category);
    }
    sql += ' ORDER BY created_at DESC;';
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map((r) => {
      const rec = this.mapRow(r);
      if (options.includeIntegrity) {
        rec.integrityStatus = this.verifyFileIntegrity(rec).status;
      }
      return rec;
    });
  }

  public listAllFiles(options: { category?: string; includeIntegrity?: boolean; limit?: number } = {}): StoredFileRecord[] {
    let sql = 'SELECT * FROM files WHERE deleted_at IS NULL';
    const params: any[] = [];
    if (options.category) {
      sql += ' AND category = ?';
      params.push(options.category);
    }
    sql += ' ORDER BY created_at DESC LIMIT ?;';
    params.push(Math.min(500, Math.max(1, options.limit ?? 200)));
    const rows = this.db.prepare(sql).all(...params) as any[];
    return rows.map((r) => {
      const rec = this.mapRow(r);
      if (options.includeIntegrity) {
        rec.integrityStatus = this.verifyFileIntegrity(rec).status;
      }
      return rec;
    });
  }

  /**
   * Verifies physical existence and SHA-256 checksum integrity for a file record.
   */
  public verifyFileIntegrity(file: StoredFileRecord): { status: 'ok' | 'missing' | 'corrupted'; actualChecksum?: string } {
    if (!file.storagePath || !fs.existsSync(file.storagePath)) {
      return { status: 'missing' };
    }
    try {
      const actual = sha256File(file.storagePath);
      if (actual !== file.checksum) {
        return { status: 'corrupted', actualChecksum: actual };
      }
      return { status: 'ok', actualChecksum: actual };
    } catch {
      return { status: 'corrupted' };
    }
  }

  /**
   * Reads a file buffer strictly after confirming file existence and checksum match.
   */
  public readVerifiedFile(fileId: string): { file: StoredFileRecord; buffer: Buffer } {
    const file = this.getFileById(fileId);
    if (!file || file.deletedAt) {
      throw new Error('FILE_NOT_FOUND');
    }
    if (!file.storagePath || !fs.existsSync(file.storagePath)) {
      throw new Error(`FILE_MISSING_ON_DISK: Physical file missing for ${file.originalFilename}`);
    }
    const buffer = fs.readFileSync(file.storagePath);
    const actualChecksum = sha256Hex(buffer);
    if (actualChecksum !== file.checksum) {
      throw new Error(`FILE_CHECKSUM_MISMATCH: Integrity check failed for ${file.originalFilename}`);
    }
    return { file, buffer };
  }

  /**
   * Permanently deletes one stored project file: removes the physical
   * bytes and the files row (plus version rows). Used when a CAD model
   * revision is permanently deleted; missing files are tolerated so a
   * partially-cleaned model can still be removed.
   */
  public deleteProjectFile(fileId: string): void {
    const file = this.getFileById(fileId);
    if (!file) return;
    try {
      if (file.storagePath && fs.existsSync(file.storagePath)) fs.unlinkSync(file.storagePath);
    } catch {}
    this.db.prepare('DELETE FROM file_versions WHERE file_id = ?;').run(fileId);
    this.db.prepare('DELETE FROM files WHERE id = ?;').run(fileId);
  }

  public renameProjectFile(projectId: string, fileId: string, newFilename: string): StoredFileRecord {
    const file = this.getFileById(fileId);
    if (!file || file.projectId !== projectId || file.deletedAt) {
      throw new Error('FILE_NOT_FOUND');
    }
    const safeName = sanitizeFilename(newFilename);
    this.db
      .prepare('UPDATE files SET original_filename = ? WHERE id = ? AND project_id = ?;')
      .run(safeName, fileId, projectId);
    return this.getFileById(fileId, true)!;
  }

  public saveProjectJsonSnapshot(project: Record<string, any>): string {
    const dirs = getProjectStoragePaths(project.id, true);
    atomicWriteFileSync(dirs.projectJsonPath, JSON.stringify(project, null, 2));
    return dirs.projectJsonPath;
  }

  public saveCopilotConversationSnapshot(projectId: string, conversationId: string, data: Record<string, any>): string {
    validateSafeIdentifier(conversationId, 'conversation ID');
    const dirs = getProjectStoragePaths(projectId, true);
    const targetPath = assertPathInsideRoot(dirs.copilotDir, path.join(dirs.copilotDir, `${conversationId}.json`));
    atomicWriteFileSync(targetPath, JSON.stringify(data, null, 2));
    return targetPath;
  }

  public saveAnalysisJsonSnapshot(projectId: string, runId: string, data: Record<string, any>): string {
    validateSafeIdentifier(runId, 'analysis run ID');
    const dirs = getProjectStoragePaths(projectId, true);
    const targetPath = assertPathInsideRoot(dirs.analysisDir, path.join(dirs.analysisDir, `${runId}.json`));
    atomicWriteFileSync(targetPath, JSON.stringify(data, null, 2));
    return targetPath;
  }

  /**
   * Permanently removes a project's physical storage directory after explicit deletion check.
   */
  public deleteProjectStorageDirectory(projectId: string): void {
    validateSafeIdentifier(projectId, 'project ID');
    const rootPaths = getStoragePaths();
    const projDir = assertPathInsideRoot(rootPaths.projectsDir, path.join(rootPaths.projectsDir, projectId));
    if (fs.existsSync(projDir)) {
      fs.rmSync(projDir, { recursive: true, force: true });
    }
  }

  private mapRow(row: any): StoredFileRecord {
    return {
      id: row.id,
      projectId: row.project_id,
      componentId: row.component_id || null,
      componentRevision: row.component_revision || null,
      originalFilename: row.original_filename,
      storedFilename: row.stored_filename,
      fileType: row.file_type,
      mimeType: row.mime_type,
      fileSize: Number(row.file_size) || 0,
      storagePath: row.storage_path,
      checksum: row.checksum,
      category: row.category || 'attachments',
      uploadedBy: row.uploaded_by || 'user-default-owner',
      deletedAt: row.deleted_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at || row.created_at,
    };
  }
}

export const fileStorageService = new FileStorageService();
