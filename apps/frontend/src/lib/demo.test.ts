import { describe, expect, it } from 'vitest';
import type { PublicConfig } from '../api';
import { demoAvailability } from './demo';

const now = Date.parse('2026-12-26T12:00:00Z');
const config = (over: Partial<PublicConfig['demo']> = {}): PublicConfig => ({
  demo: { enabled: true, repo: 'octo/sandbox', perIpPerHour: 3, perDay: 20, unavailableUntil: null, ...over },
  triggerLabel: 'devhive',
});
const check = (over: Partial<Parameters<typeof demoAvailability>[0]> = {}) =>
  demoAvailability({ config: config(), configFailed: false, blockedUntil: null, now, ...over });

describe('demoAvailability', () => {
  it('is live normally, while loading, and with an API that does not send the new field', () => {
    expect(check()).toEqual({ live: true, quotaResetAt: null });
    expect(check({ config: null }).live).toBe(true);
    expect(check({ config: config({ unavailableUntil: undefined }) }).live).toBe(true);
  });

  it('is not live until the daily quota resets', () => {
    const until = '2026-12-27T08:00:00.000Z';
    expect(check({ config: config({ unavailableUntil: until }) })).toEqual({ live: false, quotaResetAt: until });
    expect(check({ config: config({ unavailableUntil: until }), now: Date.parse(until) })).toEqual({ live: true, quotaResetAt: null });
  });

  it('is not live when switched off, when settings failed to load, or after a refused start', () => {
    expect(check({ config: config({ enabled: false }) }).live).toBe(false);
    expect(check({ config: null, configFailed: true }).live).toBe(false);
    expect(check({ blockedUntil: now + 1 }).live).toBe(false);
    expect(check({ blockedUntil: now - 1 }).live).toBe(true);
  });
});
