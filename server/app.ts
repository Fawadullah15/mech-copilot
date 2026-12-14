import express from 'express';
import cors from 'cors';
import { env } from './config/env';
import { requestLogger } from './middleware/requestLogger';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { healthRouter } from './routes/health';
import { authRouter } from './routes/auth.js';
import { chatRouter } from './routes/chat.js';
import { router as projectRouter } from './routes/projects.js';
import { productsRouter } from './routes/products.js';
import { bomsRouter } from './routes/boms.js';
import { reportsRouter } from './routes/reports.js';
import { filesRouter } from './routes/files.js';
import { resourcesRouter } from './routes/resources.js';
import { processPlansRouter } from './routes/processPlans.js';
import { simulationRouter } from './routes/simulations.js';
import { agentWorkflowRouter } from './routes/agentWorkflows.js';
import { auditLogsRouter } from './routes/auditLogs.js';
import { industrialPilotRouter } from './routes/industrialPilot.js';
import { benchmarkRouter } from './routes/benchmark.js';
import { adminBackupsRouter } from './routes/adminBackups.js';
import { productionRouter } from './routes/production.js';
import { supplyChainRouter } from './routes/supplyChain.js';
import { requireAuth } from './middleware/auth.js';
import { createRateLimiter } from './middleware/rateLimit.js';
import { initDatabase } from './db/client.js';
import { ensurePgSchema, isPostgresEnabled } from './db/pgClient.js';

// Database init: Postgres mode never touches SQLite. A production
// deployment on Vercel without a Postgres URL would silently fall back
// to ephemeral /tmp SQLite and lose the core workflow across cold
// starts, so it fails fast instead of serving.
const isProduction = env.NODE_ENV === 'production';
if (process.env.VERCEL && isProduction && !isPostgresEnabled()) {
  console.error(
    'FATAL: Vercel production deployment requires POSTGRES_URL or DATABASE_URL (Neon Postgres). Refusing to start on ephemeral SQLite storage.'
  );
  process.exit(1);
}
if (isPostgresEnabled()) {
  ensurePgSchema().catch((e) => {
    console.error('Postgres schema initialization failed:', e);
    if (isProduction) process.exit(1);
  });
} else {
  try {
    initDatabase();
  } catch (e) {
    console.error('Database initialization failed:', e);
    if (isProduction) process.exit(1);
  }
}

const app = express();
app.disable('x-powered-by');

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-DNS-Prefetch-Control', 'off');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
  next();
});

// CORS & bounded body parsing
const corsAllowlist = new Set<string>([
  env.FRONTEND_URL,
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(env.CORS_ALLOWED_ORIGINS ? env.CORS_ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean) : []),
]);
app.use(cors({
  origin: (origin, callback) => {
    if (
      !origin ||
      corsAllowlist.has(origin) ||
      (!isProduction && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin))
    ) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'x-test-ratelimit', 'x-file-name'],
}));
app.use(express.json({ limit: '250kb' }));
app.use(express.urlencoded({ extended: false, limit: '100kb' }));
app.use(requestLogger);

const authRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 30, keyPrefix: 'auth' });
const chatRateLimiter = createRateLimiter({ windowMs: 60_000, maxRequests: 60, keyPrefix: 'chat' });

// Routes. In Postgres mode, routers that still persist only to the
// local SQLite store return an explicit 501 instead of silently
// writing to ephemeral storage (split-brain guard).
function pgGuard(feature: string) {
  return (_req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (!isPostgresEnabled()) return next();
    return res.status(501).json({
      error: `${feature} is not available in Postgres mode yet. It still runs on the local SQLite store and is disabled here rather than silently writing to ephemeral storage.`,
      code: 'NOT_AVAILABLE_IN_PG_MODE',
      feature,
    });
  };
}
app.use('/api/health', healthRouter);
app.use('/api/auth', authRateLimiter, authRouter);
app.use('/api/chat', requireAuth, chatRateLimiter, pgGuard('AI copilot chat'), chatRouter);
app.use('/api/projects', requireAuth, projectRouter);
app.use('/api/products', requireAuth, pgGuard('Products'), productsRouter);
app.use('/api/boms', requireAuth, pgGuard('Bills of materials'), bomsRouter);
app.use('/api/reports', requireAuth, pgGuard('Top-level report downloads (use project-scoped report endpoints)'), reportsRouter);
app.use('/api/files', requireAuth, pgGuard('Top-level file downloads (use project-scoped file endpoints)'), filesRouter);
app.use('/api/resources', requireAuth, resourcesRouter);
app.use('/api/process-plans', requireAuth, pgGuard('Process plans'), processPlansRouter);
app.use('/api/simulations', requireAuth, pgGuard('CNC simulations'), simulationRouter);
app.use('/api/agent', requireAuth, pgGuard('Agentic workflows'), agentWorkflowRouter);
app.use('/api/audit-logs', requireAuth, auditLogsRouter);
app.use('/api/pilot', requireAuth, pgGuard('Industrial pilot'), industrialPilotRouter);
app.use('/api/benchmark', requireAuth, pgGuard('Benchmarks'), benchmarkRouter);
app.use('/api/admin', requireAuth, pgGuard('Admin backups'), adminBackupsRouter);
app.use('/api/production', requireAuth, pgGuard('Production'), productionRouter);
app.use('/api/supply-chain', requireAuth, pgGuard('Supply chain'), supplyChainRouter);

// Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
