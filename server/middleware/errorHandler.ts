import { Request, Response, NextFunction } from 'express';
import { sanitizeErrorForClient } from '../utils/security.js';

export function errorHandler(err: any, req: Request, res: Response, next: NextFunction) {
  const status = err.status || err.statusCode || 500;
  const safeMessage = sanitizeErrorForClient(err, 'Internal Server Error');
  console.error(`[API Error] ${req.method} ${req.url} -> ${status}:`, safeMessage);

  res.status(status).json({
    error: safeMessage,
  });
}

export function notFoundHandler(req: Request, res: Response) {
  res.status(404).json({ error: 'Route not found' });
}
