import { createHmac, timingSafeEqual } from 'node:crypto';

const SIGNATURE_RE = /^sha256=([0-9a-f]{64})$/i;

/**
 * Verify GitHub's X-Hub-Signature-256 header against the exact raw request body.
 *
 * - The HMAC is computed over the raw bytes, never a re-serialized JSON object
 *   (re-serializing changes whitespace/key order and breaks the signature).
 * - Comparison is constant-time (timingSafeEqual) to avoid leaking how many
 *   leading bytes matched.
 * - Anything malformed (missing, wrong prefix, wrong length, non-hex) returns
 *   false instead of throwing, so callers can answer 401 rather than 500.
 */
export function verifyGitHubSignature(rawBody: Buffer, header: string | undefined, secret: string): boolean {
  if (!secret || !header) return false;
  const match = SIGNATURE_RE.exec(header.trim());
  if (!match?.[1]) return false;

  const received = Buffer.from(match[1], 'hex');
  const expected = createHmac('sha256', secret).update(rawBody).digest();
  if (received.length !== expected.length) return false;
  return timingSafeEqual(received, expected);
}

/** Produce a signature header value. Used by tests and local tooling. */
export function signGitHubPayload(rawBody: Buffer | string, secret: string): string {
  return `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
}
