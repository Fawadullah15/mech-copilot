import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const envSchema = z.object({
  PORT: z.string().default('3001'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  FRONTEND_URL: z.string().default('http://localhost:5173'),
  LLM_PROVIDER: z.string().default('gemini'),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default('gemini-3.8-flash'),
  GEMINI_ENABLED: z.string().default('true'),
  GEMINI_MAX_TOOL_ROUNDS: z.string().default('6'),
  GEMINI_REQUEST_TIMEOUT_MS: z.string().default('20000'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().default('gpt-4o-mini'),
  DATABASE_URL: z.string().optional(),
  POSTGRES_URL: z.string().optional(),
  POSTGRES_PRISMA_URL: z.string().optional(),
  BLOB_READ_WRITE_TOKEN: z.string().optional(),
  WORKERS_URL: z.string().optional(),
  CAD_WORKER_PYTHON: z.string().optional(),
  CORS_ALLOWED_ORIGINS: z.string().optional(),
  MECH_COPILOT_DATA_DIR: z.string().optional(),
  MECH_COPILOT_BACKUP_DIR: z.string().optional(),
  MECH_COPILOT_BACKUP_KEY: z.string().optional(),
});

const _env = envSchema.safeParse(process.env);

if (!_env.success) {
  console.error('❌ Invalid environment variables:', _env.error.format());
  process.exit(1);
}

export const env = _env.data;
