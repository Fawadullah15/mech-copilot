import { Router, Request, Response } from 'express';
import { requireRole } from '../middleware/auth.js';
import { backupService } from '../services/backupService.js';

export const adminBackupsRouter = Router();

adminBackupsRouter.use(requireRole(['owner', 'administrator']));

adminBackupsRouter.get('/backups', (req: Request, res: Response) => {
  const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
  const backups = backupService.listBackups(limit);
  res.json({ count: backups.length, backups });
});

adminBackupsRouter.post('/backups', (req: Request, res: Response) => {
  try {
    const backupType = req.body?.backupType || 'manual';
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId : null;
    const record = backupService.createVerifiedBackup({
      backupType,
      projectId,
      createdBy: req.authUser!.id,
    });
    res.status(201).json({ success: true, backup: record });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Failed to create verified database backup' });
  }
});

adminBackupsRouter.post('/backups/validate', (req: Request, res: Response) => {
  const backupPath = typeof req.body?.backupLocation === 'string' ? req.body.backupLocation : '';
  const expectedChecksum = typeof req.body?.checksum === 'string' ? req.body.checksum : undefined;
  if (!backupPath) {
    return res.status(400).json({ error: 'backupLocation is required' });
  }
  const result = backupService.validateBackupFile(backupPath, expectedChecksum);
  res.status(result.valid ? 200 : 400).json(result);
});

adminBackupsRouter.post('/integrity-check', (req: Request, res: Response) => {
  try {
    const report = backupService.runFullIntegrityAudit(req.authUser!.id);
    res.json({ success: true, report });
  } catch (err: any) {
    res.status(500).json({ error: err?.message || 'Integrity audit failed' });
  }
});
