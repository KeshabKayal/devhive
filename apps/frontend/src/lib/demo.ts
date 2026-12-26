import type { PublicConfig } from '../api';

export interface DemoAvailability {
  /** False once we know a visitor cannot start a live demo; the recorded run then leads. */
  live: boolean;
  /** Set while the daily AI quota is used up: when it resets. */
  quotaResetAt: string | null;
}

/** Whether "Run live demo" can work right now. Unknown (still loading) counts as available. */
export function demoAvailability(o: {
  config: PublicConfig | null;
  configFailed: boolean;
  /** This visitor was refused (rate limit or an error) until this time. */
  blockedUntil: number | null;
  now: number;
}): DemoAvailability {
  const { config, configFailed, blockedUntil, now } = o;
  if (!config) return { live: !configFailed, quotaResetAt: null };
  const until = config.demo.unavailableUntil ?? null; // absent on an older API
  const quotaResetAt = until !== null && Date.parse(until) > now ? until : null;
  const blocked = blockedUntil !== null && blockedUntil > now;
  return { live: config.demo.enabled && quotaResetAt === null && !blocked, quotaResetAt };
}
