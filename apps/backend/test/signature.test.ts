import { describe, expect, it } from 'vitest';
import { signGitHubPayload, verifyGitHubSignature } from '../src/http/signature.js';

const secret = 'It\'s a Secret to Everybody';
const body = Buffer.from('Hello, World!');

describe('verifyGitHubSignature', () => {
  it('matches the test vector from GitHub\'s documentation', () => {
    // https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries#testing-the-webhook-payload-validation
    const header = 'sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17';
    expect(verifyGitHubSignature(body, header, secret)).toBe(true);
    expect(signGitHubPayload(body, secret)).toBe(header);
  });

  it('rejects a signature made with a different secret', () => {
    expect(verifyGitHubSignature(body, signGitHubPayload(body, 'other-secret'), secret)).toBe(false);
  });

  it('rejects a signature for a different body (byte-exact)', () => {
    const header = signGitHubPayload(body, secret);
    expect(verifyGitHubSignature(Buffer.from('Hello, World! '), header, secret)).toBe(false);
  });

  it.each([
    ['missing header', undefined],
    ['empty header', ''],
    ['wrong algorithm prefix', 'sha1=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17'],
    ['too short', 'sha256=abc'],
    ['too long', `sha256=${'a'.repeat(66)}`],
    ['non-hex characters', `sha256=${'z'.repeat(64)}`],
  ])('returns false (does not throw) for %s', (_label, header) => {
    expect(() => verifyGitHubSignature(body, header, secret)).not.toThrow();
    expect(verifyGitHubSignature(body, header, secret)).toBe(false);
  });

  it('returns false when no secret is configured', () => {
    expect(verifyGitHubSignature(body, signGitHubPayload(body, ''), '')).toBe(false);
  });
});
