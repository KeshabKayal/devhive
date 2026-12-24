import type { Stay } from './types.js';

const DAY_MS = 24 * 60 * 60 * 1000;

export function nights(stay: Stay): number {
  return Math.round((Date.parse(stay.departure) - Date.parse(stay.arrival)) / DAY_MS);
}
