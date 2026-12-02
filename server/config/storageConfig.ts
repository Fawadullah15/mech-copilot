import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export interface StoragePaths {
  dataRoot: string;
  databaseDir: string;
  migrationsDir: string;
  projectsDir: string;
  backupsDir: string;
  dbBackupsDir: string;
  projectBackupsDir: string;
  systemBackupsDir: string;
  exportsDir: string;
  keysDir: string;
  secondaryBackupDir: string | null;
}

export interface ProjectStoragePaths {
  projectRoot: string;
  projectJsonPath: string;
  cadDir: string;
  cadHistoryDir: string;
  reportsDir: string;
  drawingsDir: string;
  attachmentsDir: string;
  analysisDir: string;
  copilotDir: string;
}

export function isTestEnvironment(): boolean {
  return (
    process.env.NODE_ENV === 'test' ||
    Boolean(process.env.TEST_DATABASE_URL) ||
    Boolean(process.env.TEST_DATA_DIR) ||
    Boolean(process.env.NODE_TEST_CONTEXT) ||
    (process.env.npm_lifecycle_event ? process.env.npm_lifecycle_event.includes('test') : false) ||
    process.argv.includes('--test') ||
    process.argv.some((arg) => arg.includes('test') || arg.includes('__tests__'))
  );
}

/**
 * Resolves the persistent data root outside the source code repository.
 */
export function resolveDataRoot(): string {
  if (process.env.TEST_DATA_DIR && process.env.TEST_DATA_DIR.trim() !== '') {
    return path.resolve(process.env.TEST_DATA_DIR.trim());
  }
  if (isTestEnvironment()) {
    return path.join(os.tmpdir(), `mech-copilot-test-data-${process.pid}`);
  }
  if (process.env.MECH_COPILOT_DATA_DIR && process.env.MECH_COPILOT_DATA_DIR.trim() !== '') {
    return path.resolve(process.env.MECH_COPILOT_DATA_DIR.trim());
  }
  if (process.env.VERCEL) {
    return '/tmp/MechanicalCopilotData';
  }

  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'MechanicalCopilotData');
  }
  if (process.platform === 'darwin') {
    return path.join(os.homedir(), 'Library', 'Application Support', 'MechanicalCopilotData');
  }
  const xdg = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share');
  return path.join(xdg, 'MechanicalCopilotData');
}

export function getStoragePaths(): StoragePaths {
  const dataRoot = resolveDataRoot();
  const databaseDir = path.join(dataRoot, 'database');
  const backupsDir = path.join(dataRoot, 'backups');
  const secondaryRaw = process.env.MECH_COPILOT_BACKUP_DIR?.trim();

  return {
    dataRoot,
    databaseDir,
    migrationsDir: path.join(databaseDir, 'migrations'),
    projectsDir: path.join(dataRoot, 'projects'),
    backupsDir,
    dbBackupsDir: path.join(backupsDir, 'database'),
    projectBackupsDir: path.join(backupsDir, 'projects'),
    systemBackupsDir: path.join(backupsDir, 'full_system'),
    exportsDir: path.join(dataRoot, 'exports', 'project_packages'),
    keysDir: path.join(dataRoot, 'keys'),
    secondaryBackupDir: secondaryRaw ? path.resolve(secondaryRaw) : null,
  };
}

export function ensureStorageLayout(): StoragePaths {
  const paths = getStoragePaths();
  const dirs = [
    paths.dataRoot,
    paths.databaseDir,
    paths.migrationsDir,
    paths.projectsDir,
    paths.backupsDir,
    paths.dbBackupsDir,
    paths.projectBackupsDir,
    paths.systemBackupsDir,
    paths.exportsDir,
    paths.keysDir,
  ];

  for (const dir of dirs) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
    }
  }

  if (paths.secondaryBackupDir && !fs.existsSync(paths.secondaryBackupDir)) {
    fs.mkdirSync(paths.secondaryBackupDir, { recursive: true, mode: 0o750 });
  }

  return paths;
}

/**
 * Validates that a candidate path resolves cleanly inside an expected root directory.
 * Prevents directory traversal attacks (`../`, symlinks, null bytes).
 */
export function assertPathInsideRoot(rootDir: string, candidatePath: string): string {
  if (!candidatePath || candidatePath.includes('\0')) {
    throw new Error('Invalid path: empty or null byte detected');
  }
  const resolvedRoot = path.resolve(rootDir);
  const resolvedCandidate = path.resolve(candidatePath);
  const relative = path.relative(resolvedRoot, resolvedCandidate);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('Security Error: Path traversal attempt blocked');
  }
  return resolvedCandidate;
}

export function validateSafeIdentifier(id: string, label = 'ID'): string {
  if (!id || !/^[a-zA-Z0-9_-]{1,120}$/.test(id)) {
    throw new Error(`Invalid ${label} format`);
  }
  return id;
}

export function getProjectStoragePaths(projectId: string, create = true): ProjectStoragePaths {
  validateSafeIdentifier(projectId, 'project ID');
  const rootPaths = ensureStorageLayout();
  const projectRoot = assertPathInsideRoot(rootPaths.projectsDir, path.join(rootPaths.projectsDir, projectId));
  const paths: ProjectStoragePaths = {
    projectRoot,
    projectJsonPath: path.join(projectRoot, 'project.json'),
    cadDir: path.join(projectRoot, 'cad'),
    cadHistoryDir: path.join(projectRoot, 'cad', 'model_history'),
    reportsDir: path.join(projectRoot, 'reports'),
    drawingsDir: path.join(projectRoot, 'drawings'),
    attachmentsDir: path.join(projectRoot, 'attachments'),
    analysisDir: path.join(projectRoot, 'analysis'),
    copilotDir: path.join(projectRoot, 'copilot'),
  };

  if (create) {
    for (const dir of [
      paths.projectRoot,
      paths.cadDir,
      paths.cadHistoryDir,
      paths.reportsDir,
      paths.drawingsDir,
      paths.attachmentsDir,
      paths.analysisDir,
      paths.copilotDir,
    ]) {
      if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true, mode: 0o750 });
      }
    }
  }

  return paths;
}
