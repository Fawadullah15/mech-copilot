import { Router } from 'express';
import { isPostgresEnabled, getPgSchemaVersion, pgQueryOne } from '../db/pgClient.js';
import { getDb } from '../db/client.js';
import { pgArtifactStorageBackend } from '../services/pgArtifactStorage.js';
import { resolveDataRoot } from '../config/storageConfig.js';

const router = Router();

router.get('/', async (_req, res) => {
  try {
    if (isPostgresEnabled()) {
      await pgQueryOne('SELECT 1 AS ok;');
      const schemaVersion = await getPgSchemaVersion();
      return res.json({
        status: 'ok',
        service: 'mech-copilot-api',
        database: { backend: 'postgres', schemaVersion, reachable: true },
        artifactStorage: pgArtifactStorageBackend(),
      });
    }
    const db = getDb();
    db.prepare('SELECT 1;').get();
    const versionRow = db.prepare('SELECT MAX(version) AS v FROM schema_migrations;').get() as { v: number | null } | undefined;
    return res.json({
      status: 'ok',
      service: 'mech-copilot-api',
      database: { backend: 'sqlite', schemaVersion: Number(versionRow?.v || 0), reachable: true },
      artifactStorage: 'local-disk',
      dataRoot: resolveDataRoot(),
    });
  } catch (err: any) {
    return res.status(503).json({
      status: 'unavailable',
      service: 'mech-copilot-api',
      database: { backend: isPostgresEnabled() ? 'postgres' : 'sqlite', reachable: false },
      error: err?.message || 'Database check failed',
    });
  }
});

export { router as healthRouter };
