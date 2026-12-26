/** Google resets per-day Gemini quotas at midnight in this timezone. */
const QUOTA_TIMEZONE = 'America/Los_Angeles';

const pacific = new Intl.DateTimeFormat('en-US', {
  timeZone: QUOTA_TIMEZONE, hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric',
});

function pacificParts(at: Date): Record<string, number> {
  return Object.fromEntries(pacific.formatToParts(at).map((p) => [p.type, Number(p.value)]));
}

/**
 * Whether a 429 is about the per-day quota. Its error details then name a
 * violated quota such as "GenerateRequestsPerDayPerProjectPerModel-FreeTier"
 * (per-minute ones say "PerMinute"). The retryDelay in the same body is no
 * help: Google sends a few seconds there even when the day's quota is gone.
 */
export function isDailyQuotaError(status: number | undefined, raw: string): boolean {
  if (status !== 429 && !/RESOURCE_EXHAUSTED/.test(raw)) return false;
  // The body can be JSON nested in a JSON string, so quotes may be escaped.
  return /quotaId\\*"\s*:\s*\\*"[^"\\]*PerDay/i.test(raw);
}

/** The next midnight in Pacific time, when the per-day quota starts again. */
export function nextDailyReset(now: Date = new Date()): Date {
  const { year, month, day } = pacificParts(now);
  // Midnight there is 07:00 UTC in summer and 08:00 UTC in winter.
  const summer = new Date(Date.UTC(year!, month! - 1, day! + 1, 7));
  return pacificParts(summer).hour === 0 ? summer : new Date(Date.UTC(year!, month! - 1, day! + 1, 8));
}

/**
 * The time is an ISO instant because the server does not know the visitor's
 * timezone; the dashboard rewrites it (apps/frontend/src/lib/quota.ts).
 */
export function dailyQuotaMessage(resetAt: Date): string {
  return `Today's free AI limit is used up. Demos work again after ${resetAt.toISOString()}.`;
}
