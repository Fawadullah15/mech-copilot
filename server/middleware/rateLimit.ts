import type { Request, Response, NextFunction } from 'express';
import { isTestMode } from '../db/client.js';

interface BucketEntry {
  count: number;
  resetAt: number;
}

export interface RateLimiterOptions {
  windowMs: number;
  maxRequests: number;
  keyPrefix: string;
}

/**
 * Lightweight fixed-window in-memory rate limiter for sensitive auth and AI routes.
 * During automated test runs (NODE_ENV=test), rate limiting only engages when
 * explicit test enforcement header `x-test-ratelimit: enforce` is sent so multi-user
 * test suites remain deterministic while still allowing full rate-limit testing.
 */
export function createRateLimiter(options: RateLimiterOptions) {
  const buckets = new Map<string, BucketEntry>();

  return (req: Request, res: Response, next: NextFunction): void => {
    const forceInTest = req.headers['x-test-ratelimit'] === 'enforce';
    if (isTestMode() && !forceInTest) {
      next();
      return;
    }

    const now = Date.now();
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
    const userPart = req.authUser?.id || 'anon';
    const bucketKey = `${options.keyPrefix}:${clientIp}:${userPart}`;

    let entry = buckets.get(bucketKey);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + options.windowMs };
      buckets.set(bucketKey, entry);
    }

    entry.count += 1;
    const remaining = Math.max(0, options.maxRequests - entry.count);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));
    res.setHeader('X-RateLimit-Reset', String(Math.ceil(entry.resetAt / 1000)));

    if (entry.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many requests; please slow down and retry shortly.',
        retryAfterSeconds: retryAfterSec,
      });
      return;
    }

    // Periodic bounded cleanup to avoid unbounded map growth
    if (buckets.size > 5000) {
      for (const [k, v] of buckets.entries()) {
        if (v.resetAt <= now) buckets.delete(k);
      }
    }

    next();
  };
}
