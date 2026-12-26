/**
 * The API reports a used-up daily AI quota as
 * "Today's free AI limit is used up. Demos work again after <ISO instant>."
 * (apps/backend/src/ai/quota.ts). It cannot know the visitor's timezone, so the
 * instant is rewritten here.
 */
const RESET_TIME = /(Demos work again after )(\d{4}-\d{2}-\d{2}T[\d:.]+Z)/g;

/** "Dec 27, 1:30 PM GMT+5:30", in the visitor's timezone unless one is given. */
export function formatResetTime(iso: string, locale?: string, timeZone?: string): string {
  return new Date(iso).toLocaleString(locale, {
    month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short', timeZone,
  });
}

export function localizeResetTime(text: string, locale?: string, timeZone?: string): string {
  return text.replace(RESET_TIME, (_all, before: string, iso: string) => before + formatResetTime(iso, locale, timeZone));
}

export function dailyQuotaText(resetIso: string, locale?: string, timeZone?: string): string {
  return `Today's free AI limit is used up. Demos work again after ${formatResetTime(resetIso, locale, timeZone)}.`;
}

export function isDailyQuotaError(error: string | null): boolean {
  return error !== null && error.startsWith("Today's free AI limit is used up");
}
