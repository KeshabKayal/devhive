import type { RequestHandler } from 'express';

/**
 * Azure App Service (like Azure Application Gateway and Load Balancer) writes
 * client addresses into X-Forwarded-For as `ip:port`, e.g. `203.0.113.7:51234`.
 * Express passes that through to req.ip unchanged, so every new TCP connection
 * looked like a different client: per-IP rate limits and the per-IP demo quota
 * never triggered, and express-rate-limit logged ERR_ERL_INVALID_IP_ADDRESS.
 */
const IPV4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):\d{1,5}$/;
const BRACKETED_IPV6 = /^\[([0-9A-Fa-f:.]+(?:%[\w.-]+)?)\](?::\d{1,5})?$/;

/** Strip a port from one address: `1.2.3.4:80` → `1.2.3.4`, `[::1]:80` → `::1`. Bare IPv6 is left alone. */
export function stripPort(address: string): string {
  const value = address.trim();
  const v4 = IPV4_WITH_PORT.exec(value);
  if (v4?.[1]) return v4[1];
  const v6 = BRACKETED_IPV6.exec(value);
  if (v6?.[1]) return v6[1];
  return value;
}

/** Normalize every hop of an X-Forwarded-For value. */
export function normalizeForwardedFor(header: string): string {
  return header
    .split(',')
    .map(stripPort)
    .filter((part) => part.length > 0)
    .join(', ');
}

/**
 * Rewrites X-Forwarded-For before anything reads req.ip. Express derives req.ip
 * from the header on every access, so fixing the header fixes req.ip everywhere,
 * including inside express-rate-limit.
 */
export const normalizeForwardedHeaders: RequestHandler = (req, _res, next) => {
  const header = req.headers['x-forwarded-for'];
  if (typeof header === 'string' && header.includes(':')) {
    req.headers['x-forwarded-for'] = normalizeForwardedFor(header);
  }
  next();
};
