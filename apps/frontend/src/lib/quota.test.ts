import { describe, expect, it } from 'vitest';
import { dailyQuotaText, isDailyQuotaError, localizeResetTime } from './quota';

const RESET = '2026-12-27T08:00:00.000Z';
const FROM_API = `Today's free AI limit is used up. Demos work again after ${RESET}.`;
const plain = (s: string) => s.replace(/\u202f/g, ' '); // some ICU versions use a narrow space before AM/PM

describe('daily quota message', () => {
  it("shows the reset time in the visitor's timezone", () => {
    expect(plain(localizeResetTime(FROM_API, 'en-US', 'Asia/Kolkata'))).toBe(
      "Today's free AI limit is used up. Demos work again after Dec 27, 1:30 PM GMT+5:30.",
    );
    expect(plain(localizeResetTime(FROM_API, 'en-US', 'America/New_York'))).toContain('after Dec 27, 3:00 AM EST.');
  });

  it('shows midnight Pacific as 1:30 PM in India in December and 12:30 PM in July', () => {
    expect(plain(dailyQuotaText('2026-12-26T08:00:00.000Z', 'en-US', 'Asia/Kolkata'))).toContain('after Dec 26, 1:30 PM GMT+5:30.');
    expect(plain(dailyQuotaText('2026-07-15T07:00:00.000Z', 'en-US', 'Asia/Kolkata'))).toContain('after Jul 15, 12:30 PM GMT+5:30.');
  });

  it('reads the same whether it comes from an error or from the settings', () => {
    expect(dailyQuotaText(RESET, 'en-US', 'UTC')).toBe(localizeResetTime(FROM_API, 'en-US', 'UTC'));
  });

  it('also works inside a log line, and leaves other times alone', () => {
    expect(localizeResetTime(`[auto-pr] ERROR: ${FROM_API}`, 'en-US', 'UTC')).not.toContain(RESET);
    const code = `[auto-pr]    const epoch = '${RESET}';`;
    expect(localizeResetTime(code)).toBe(code);
  });

  it('is told apart from the per-minute limit', () => {
    expect(isDailyQuotaError(FROM_API)).toBe(true);
    expect(isDailyQuotaError('The AI service is busy (rate limit reached). Please try again in a minute.')).toBe(false);
    expect(isDailyQuotaError(null)).toBe(false);
  });
});
