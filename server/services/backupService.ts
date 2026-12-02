import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { activeDbPath, checkpointWal, getDb, runSqliteIntegrityCheck } from '../db/client.js';
import { getCurrentSchemaVersion } from '../db/migrations.js';
import { ensureStorageLayout, isTestEnvironment } from '../config/storageConfig.js';
import { sha256File } from './cryptoService.js';
import { recordAuditEvent } from './auditService.js';
import { fileStorageService } from './fileStorageService.js';

export interface DatabaseBackupRecord {
  id: string;
  backupType: string;
  projectId: string | null;
  backupLocation: string;
  secondaryLocation: string | null;
  backupSize: number;
  checksum: string;
  schemaVersion: number;
  backupStatus: string;
  verificationStatus: string;
  errorMessage: string | null;
  createdBy: string | null;
  createdAt: string;
  verifiedAt: string | null;
}

export class BackupService {
  private get db(): DatabaseSync {
    return getDb();
  }

  public listBackups(limit = 50): DatabaseBackupRecord[] {
    const rows = this.db
      .prepare('SELECT * FROM database_backups ORDER BY created_at DESC LIMIT ?;')
      .all(Math.min(200, Math.max(1, limit))) as any[];
    return rows.map((r) => ({
      id: r.id,
      backupType: r.backup_type,
      projectId: r.project_id || null,
      backupLocation: r.backup_location,
      secondaryLocation: r.secondary_location || null,
      backupSize: Number(r.backup_size) || 0,
      checksum: r.checksum,
      schemaVersion: Number(r.schema_version) || 0,
      backupStatus: r.backup_status,
      verificationStatus: r.verification_status,
      errorMessage: r.error_message || null,
      createdBy: r.created_by || null,
      createdAt: r.created_at,
      verifiedAt: r.verified_at || null,
    }));
  }

  public createVerifiedBackup(options: {
    backupType?: 'manual' | 'daily' | 'weekly' | 'pre_migration' | 'pre_restore' | 'project' | 'full_system';
    projectId?: string | null;
    createdBy?: string;
    targetPath?: string;
  } = {}): DatabaseBackupRecord {
    const id = `bak-${randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const backupType = options.backupType || 'manual';
    const createdBy = options.createdBy || 'user-default-owner';
    const paths = ensureStorageLayout();
    const schemaVersion = getCurrentSchemaVersion(this.db);

    const backupLocation = options.targetPath
      ? path.resolve(options.targetPath)
      : path.join(paths.dbBackupsDir, `${backupType}-v${schemaVersion}-${Date.now()}-${id}.db`);

    const dir = path.dirname(backupLocation);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
    }

    checkpointWal(this.db);
    const escapedPath = backupLocation.replace(/'/g, "''");
    if (fs.existsSync(backupLocation)) {
      fs.unlinkSync(backupLocation);
    }
    this.db.exec(`VACUUM INTO '${escapedPath}';`);

    const verification = this.validateBackupFile(backupLocation);
    const stat = fs.statSync(backupLocation);
    const checksum = sha256File(backupLocation);

    let secondaryLocation: string | null = null;
    if (paths.secondaryBackupDir && !options.targetPath) {
      try {
        secondaryLocation = path.join(paths.secondaryBackupDir, path.basename(backupLocation));
        fs.copyFileSync(backupLocation, secondaryLocation);
      } catch {
        secondaryLocation = null;
      }
    }

    this.db
      .prepare(
        `INSERT INTO database_backups (
          id, backup_type, project_id, backup_location, secondary_location, backup_size, checksum,
          encrypted, encryption_alg, schema_version, backup_status, verification_status,
          error_message, created_by, created_at, verified_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, 'completed', ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        backupType,
        options.projectId || null,
        backupLocation,
        secondaryLocation,
        stat.size,
        checksum,
        schemaVersion,
        verification.valid ? 'verified' : 'failed',
        verification.valid ? null : verification.error || 'Backup validation failed',
        createdBy,
        now,
        now
      );

    recordAuditEvent({
      userId: createdBy,
      projectId: options.projectId || null,
      actionType: 'database_backup_created',
      entityType: 'database_backup',
      entityId: id,
      actionSummary: `Created ${verification.valid ? 'verified' : 'failed'} ${backupType} backup (${stat.size} bytes, sha256:${checksum.slice(0, 12)})`,
      metadata: { backupLocation, schemaVersion, verificationStatus: verification.valid ? 'verified' : 'failed' },
    });

    if (!verification.valid) {
      throw new Error(verification.error || 'Created backup failed integrity verification');
    }

    return this.listBackups(1)[0];
  }

  public validateBackupFile(backupPath: string, expectedChecksum?: string): {
    valid: boolean;
    schemaVersion: number;
    integrityCheck: string;
    foreignKeyViolations: any[];
    checksum: string;
    error?: string;
  } {
    if (!fs.existsSync(backupPath)) {
      return {
        valid: false,
        schemaVersion: 0,
        integrityCheck: 'missing',
        foreignKeyViolations: [],
        checksum: '',
        error: 'Backup file does not exist on disk',
      };
    }

    const actualChecksum = sha256File(backupPath);
    if (expectedChecksum && actualChecksum !== expectedChecksum) {
      return {
        valid: false,
        schemaVersion: 0,
        integrityCheck: 'checksum_mismatch',
        foreignKeyViolations: [],
        checksum: actualChecksum,
        error: 'Backup SHA-256 checksum mismatch',
      };
    }

    let candidateDb: DatabaseSync | null = null;
    try {
      candidateDb = new DatabaseSync(backupPath, { readOnly: true });
      candidateDb.exec('PRAGMA foreign_keys = ON;');
      const integrity = runSqliteIntegrityCheck(candidateDb);
      const ver = getCurrentSchemaVersion(candidateDb);
      const valid = integrity.ok && ver > 0;
      return {
        valid,
        schemaVersion: ver,
        integrityCheck: integrity.integrityCheck,
        foreignKeyViolations: integrity.foreignKeyViolations,
        checksum: actualChecksum,
        error: valid ? undefined : `Integrity/FK check failed (integrity=${integrity.integrityCheck}, fk=${integrity.foreignKeyViolations.length})`,
      };
    } catch (err: any) {
      return {
        valid: false,
        schemaVersion: 0,
        integrityCheck: 'error',
        foreignKeyViolations: [],
        checksum: actualChecksum,
        error: err?.message || 'Failed to inspect backup database',
      };
    } finally {
      try {
        candidateDb?.close();
      } catch {}
    }
  }

  public runFullIntegrityAudit(actorUserId = 'system'): {
    id: string;
    status: 'passed' | 'failed';
    sqliteIntegrity: string;
    foreignKeyOk: boolean;
    foreignKeyViolations: any[];
    missingFilesCount: number;
    corruptedFilesCount: number;
    verifiedFilesCount: number;
    checkedAt: string;
  } {
    const dbCheck = runSqliteIntegrityCheck(this.db);
    const activeFiles = this.db
      .prepare('SELECT id FROM files WHERE deleted_at IS NULL;')
      .all() as Array<{ id: string }>;

    let missingFilesCount = 0;
    let corruptedFilesCount = 0;
    let verifiedFilesCount = 0;
    for (const f of activeFiles) {
      const checkedFile = fileStorageService.getFileById(f.id, true);
      const status = checkedFile?.integrityStatus || 'missing';
      if (status === 'ok') verifiedFilesCount++;
      else if (status === 'missing') missingFilesCount++;
      else corruptedFilesCount++;
    }

    const passed = dbCheck.ok && missingFilesCount === 0 && corruptedFilesCount === 0;
    const status = passed ? 'passed' : 'failed';
    const id = `chk-${randomUUID().slice(0, 12)}`;
    const checkedAt = new Date().toISOString();

    this.db
      .prepare(
        `INSERT INTO integrity_checks (
          id, check_type, status, sqlite_integrity, foreign_key_ok,
          missing_files_count, corrupted_files_count, details_json, checked_at
        ) VALUES (?, 'full_system_audit', ?, ?, ?, ?, ?, ?, ?);`
      )
      .run(
        id,
        status,
        dbCheck.integrityCheck,
        dbCheck.foreignKeyViolations.length === 0 ? 1 : 0,
        missingFilesCount,
        corruptedFilesCount,
        JSON.stringify({
          schemaVersion: getCurrentSchemaVersion(this.db),
          activeDbPath: isTestEnvironment() ? ':memory_or_test:' : activeDbPath,
          foreignKeyViolations: dbCheck.foreignKeyViolations,
          verifiedFilesCount,
        }),
        checkedAt
      );

    recordAuditEvent({
      userId: actorUserId,
      actionType: 'integrity_audit_completed',
      entityType: 'integrity_check',
      entityId: id,
      actionSummary: `System integrity audit ${status.toUpperCase()} (FK violations: ${dbCheck.foreignKeyViolations.length}, Missing files: ${missingFilesCount}, Corrupted files: ${corruptedFilesCount})`,
    });

    return {
      id,
      status,
      sqliteIntegrity: dbCheck.integrityCheck,
      foreignKeyOk: dbCheck.foreignKeyViolations.length === 0,
      foreignKeyViolations: dbCheck.foreignKeyViolations,
      missingFilesCount,
      corruptedFilesCount,
      verifiedFilesCount,
      checkedAt,
    };
  }
}

export const backupService = new BackupService();
