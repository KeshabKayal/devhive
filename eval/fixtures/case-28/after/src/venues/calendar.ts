import { range } from '../lib/range.js';

export function openingYears(firstYear: number, lastYear: number): string[] {
  return range(firstYear, lastYear).map((year) => `${year} season`);
}
