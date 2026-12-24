import type { Stay } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function nights(stay: Stay): number {
  return Math.round((Date.parse(stay.departure) - Date.parse(stay.arrival)) / DAY_MS);
}

export function housekeepingDays(stay: Stay): string[] {
  const arrival = Date.parse(`${stay.arrival}T00:00:00Z`);
  const days: string[] = [];
  for (let offset = 0; offset <= nights(stay); offset += 1) {
    days.push(new Date(arrival + offset * DAY_MS).toISOString().slice(0, 10));
  }
  return days;
}
