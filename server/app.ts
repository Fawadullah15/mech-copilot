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
// Init DB
try {
  initDatabase();
} catch (e) {
  console.error("Database initialization failed:", e);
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
app.use(cors({
  origin: (origin, callback) => {
    if (
      !origin ||
      origin === env.FRONTEND_URL ||
      (process.env.VERCEL_URL && origin === `https://${process.env.VERCEL_URL}`) ||
      /^https:\/\/[a-z0-9-]+\.vercel\.app$/.test(origin) ||
      /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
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

// Routes
app.use('/api/health', healthRouter);
app.use('/api/auth', authRateLimiter, authRouter);
app.use('/api/chat', requireAuth, chatRateLimiter, chatRouter);
app.use('/api/projects', requireAuth, projectRouter);
app.use('/api/products', requireAuth, productsRouter);
app.use('/api/boms', requireAuth, bomsRouter);
app.use('/api/reports', requireAuth, reportsRouter);
app.use('/api/files', requireAuth, filesRouter);
app.use('/api/resources', requireAuth, resourcesRouter);
app.use('/api/process-plans', requireAuth, processPlansRouter);
app.use('/api/simulations', requireAuth, simulationRouter);
app.use('/api/agent', requireAuth, agentWorkflowRouter);
app.use('/api/audit-logs', requireAuth, auditLogsRouter);
app.use('/api/pilot', requireAuth, industrialPilotRouter);
app.use('/api/benchmark', requireAuth, benchmarkRouter);
app.use('/api/admin', requireAuth, adminBackupsRouter);
app.use('/api/production', requireAuth, productionRouter);
app.use('/api/supply-chain', requireAuth, supplyChainRouter);

// Error Handling
app.use(notFoundHandler);
app.use(errorHandler);

export default app;
