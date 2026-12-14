import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { pgQuery, pgQueryOne, pgExecute } from '../db/pgClient.js';
import { isBlobStorageEnabled, uploadPrivateBlob, downloadPrivateBlob, deletePrivateBlob } from './blobStorageHelper.js';
import { resolveDataRoot, validateSafeIdentifier } from '../config/storageConfig.js';
import { sanitizeFilename } from '../utils/security.js';
import { sha256Hex } from './cryptoService.js';

/**
 * Durable artifact storage for Postgres mode.
 *
 * Production (Postgres mode outside tests) requires Vercel Blob
 * (BLOB_READ_WRITE_TOKEN): file bytes go to Blob, metadata to the PG
 * `files` table. Without Blob the store fails loudly with
 * STORAGE_NOT_CONFIGURED instead of silently writing to ephemeral disk.
 * In tests (NODE_ENV=test with TEST_POSTGRES_URL) bytes go to the isolated
 * test data root so CI can prove the PG workflow without a Blob account;
 * metadata still lives in Postgres.
 */

export class StorageNotConfiguredError extends Error {
  code = 'STORAGE_NOT_CONFIGURED';
  statusCode = 503;
  constructor() {
    super(
      'Durable artifact storage is not configured for Postgres mode. Set BLOB_READ_WRITE_TOKEN (Vercel Blob) so CAD, report, and analysis artifacts survive cold starts.'
    );
    this.name = 'StorageNotConfiguredError';
  }
}

export interface PgStoredFileRecord {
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
  updatedAt: string | null;
}

function mapFileRow(r: any): PgStoredFileRecord {
  return {
    id: r.id,
    projectId: r.project_id,
    componentId: r.component_id || null,
    componentRevision: r.component_revision || null,
    originalFilename: r.original_filename,
    storedFilename: r.stored_filename,
    fileType: r.file_type,
    mimeType: r.mime_type,
    fileSize: Number(r.file_size) || 0,
    storagePath: r.storage_path,
    checksum: r.checksum,
    category: r.category,
    uploadedBy: r.uploaded_by,
    deletedAt: r.deleted_at || null,
    createdAt: r.created_at,
    updatedAt: r.updated_at || null,
  };
}

function isTestDiskStorage(): boolean {
  return process.env.NODE_ENV === 'test' && Boolean(process.env.TEST_POSTGRES_URL);
}

export function pgArtifactStorageBackend(): 'blob' | 'test-disk' | 'unconfigured' {
  if (isBlobStorageEnabled()) return 'blob';
  if (isTestDiskStorage()) return 'test-disk';
  return 'unconfigured';
}

export async function storePgArtifact(input: {
  projectId: string;
  componentId?: string | null;
  componentRevision?: string | null;
  category: string;
  originalFilename: string;
  buffer: Buffer;
  mimeType: string;
  fileType?: string;
  uploadedBy: string;
}): Promise<PgStoredFileRecord> {
  validateSafeIdentifier(input.projectId, 'projectId');
  const backend = pgArtifactStorageBackend();
  if (backend === 'unconfigured') throw new StorageNotConfiguredError();

  const fileId = `file-${randomUUID()}`;
  const safeName = sanitizeFilename(input.originalFilename);
  const checksum = sha256Hex(input.buffer);
  const now = new Date().toISOString();
  let storagePath: string;
  let storedFilename: string;

  if (backend === 'blob') {
    storedFilename = `projects/${input.projectId}/${input.category}/${fileId}-${safeName}`;
    storagePath = await uploadPrivateBlob(storedFilename, input.buffer, input.mimeType);
  } else {
    storedFilename = `${fileId}-${safeName}`;
    const dir = path.join(resolveDataRoot(), 'pg-artifacts', input.projectId, input.category);
    fs.mkdirSync(dir, { recursive: true });
    storagePath = path.join(dir, storedFilename);
    fs.writeFileSync(storagePath, input.buffer);
  }

  await pgExecute(
    `INSERT INTO files (
       id, project_id, component_id, component_revision, original_filename, stored_filename,
       file_type, mime_type, file_size, storage_path, checksum, category, uploaded_by,
       deleted_at, created_at, updated_at
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL, $14, $14);`,
    [
      fileId,
      input.projectId,
      input.componentId || null,
      input.componentRevision || null,
      input.originalFilename,
      storedFilename,
      input.fileType || input.category,
      input.mimeType,
      input.buffer.length,
      storagePath,
      checksum,
      input.category,
      input.uploadedBy,
      now,
    ]
  );

  const row = await pgQueryOne('SELECT * FROM files WHERE id = $1;', [fileId]);
  return mapFileRow(row);
}

export async function getPgFileById(fileId: string): Promise<PgStoredFileRecord | null> {
  const row = await pgQueryOne('SELECT * FROM files WHERE id = $1 AND deleted_at IS NULL;', [fileId]);
  return row ? mapFileRow(row) : null;
}

export async function listPgFilesByProject(projectId: string): Promise<PgStoredFileRecord[]> {
  const rows = await pgQuery(
    'SELECT * FROM files WHERE project_id = $1 AND deleted_at IS NULL ORDER BY created_at DESC;',
    [projectId]
  );
  return rows.map(mapFileRow);
}

/**
 * Permanently deletes one PG artifact: removes the stored bytes (Blob or
 * test disk) and the files metadata row. Missing artifacts are tolerated
 * so partially-cleaned models can still be removed.
 */
export async function deletePgArtifact(fileId: string): Promise<void> {
  const row = await pgQueryOne('SELECT * FROM files WHERE id = $1;', [fileId]);
  if (!row) return;
  const file = mapFileRow(row);
  try {
    if (/^https?:\/\//.test(file.storagePath) || isBlobStorageEnabled()) {
      await deletePrivateBlob(file.storagePath);
    } else {
      const root = resolveDataRoot();
      const resolved = path.resolve(file.storagePath);
      if (resolved.startsWith(path.resolve(root)) && fs.existsSync(resolved)) {
        fs.unlinkSync(resolved);
      }
    }
  } catch {}
  await pgExecute('DELETE FROM files WHERE id = $1;', [fileId]);
}

export async function readPgArtifact(fileId: string): Promise<{ file: PgStoredFileRecord; buffer: Buffer }> {
  const file = await getPgFileById(fileId);
  if (!file) throw new Error(`File '${fileId}' not found.`);

  let buffer: Buffer;
  if (/^https?:\/\//.test(file.storagePath) || isBlobStorageEnabled()) {
    buffer = await downloadPrivateBlob(file.storagePath);
  } else {
    const root = resolveDataRoot();
    const resolved = path.resolve(file.storagePath);
    if (!resolved.startsWith(path.resolve(root))) {
      throw new Error('Stored artifact path is outside the storage root.');
    }
    buffer = fs.readFileSync(resolved);
  }

  const actual = sha256Hex(buffer);
  if (actual !== file.checksum) {
    throw new Error(`Artifact checksum mismatch for file '${fileId}' (expected ${file.checksum}, got ${actual}).`);
  }
  return { file, buffer };
}
