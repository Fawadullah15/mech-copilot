import { Router, Request, Response } from 'express';
import { reportService } from '../services/reportService.ts';
import { fileStorageService } from '../services/fileStorageService.js';
import { checkProjectPermission } from '../services/authService.js';

export const reportsRouter = Router();

reportsRouter.get('/', (req: Request, res: Response) => {
  const reports = reportService.listReportsForUser(req.authUser!);
  res.json({ count: reports.length, reports });
});

reportsRouter.get('/:id', (req: Request, res: Response) => {
  const report = reportService.getReportById(String(req.params.id));
  if (!report) {
    return res.status(404).json({ error: 'Report not found' });
  }
  const access = checkProjectPermission(req.authUser!, report.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  res.json(report);
});

reportsRouter.get('/:id/download', (req: Request, res: Response) => {
  const report = reportService.getReportById(String(req.params.id));
  if (!report) {
    return res.status(404).json({ error: 'Report not found' });
  }
  const access = checkProjectPermission(req.authUser!, report.projectId, 'read');
  if (!access.allowed) {
    return res.status(access.status).json({ error: access.reason });
  }
  if (!report.fileId) {
    return res.status(404).json({ error: 'Report PDF artifact missing' });
  }

  try {
    const { file, buffer } = fileStorageService.readVerifiedFile(report.fileId);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${file.originalFilename}"`);
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('X-Content-Checksum', file.checksum);
    res.send(buffer);
  } catch (err: any) {
    res.status(404).json({ error: err.message || 'Failed to read verified PDF report' });
  }
});
