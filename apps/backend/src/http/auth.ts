import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

/** Constant-time string comparison that does not leak the length via an early exit. */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash('sha256').update(a).digest();
  const hb = createHash('sha256').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Read the admin token from X-Admin-Token or Authorization: Bearer. */
export function presentedToken(req: Request): string | undefined {
  const header = req.get('x-admin-token');
  if (header) return header.trim();
  const auth = req.get('authorization');
  return auth?.startsWith('Bearer ') ? auth.slice(7).trim() : undefined;
}

export function isAdminToken(candidate: string | undefined, adminToken: string | undefined): boolean {
  return Boolean(candidate && adminToken && safeEqual(candidate, adminToken));
}

export function isAdminRequest(req: Request, adminToken: string | undefined): boolean {
  return isAdminToken(presentedToken(req), adminToken);
}

/**
 * Gate write routes. Fails closed: if ADMIN_TOKEN is not configured (allowed
 * only outside production), admin routes are disabled rather than open.
 */
export function requireAdmin(adminToken: string | undefined) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!adminToken) {
      res.status(503).json({ error: 'Admin routes are disabled: ADMIN_TOKEN is not configured' });
      return;
    }
    if (!isAdminRequest(req, adminToken)) {
      res.status(401).json({ error: 'Admin token required' });
      return;
    }
    next();
  };
}

/** Keyed hash of a client IP, so rate limits work without storing raw addresses. */
export function hashIp(ip: string, key: string): string {
  return createHmac('sha256', `devhive-ip:${key}`).update(ip).digest('hex').slice(0, 32);
}
