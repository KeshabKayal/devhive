import type { LedgerRow } from './reader.js';

export function toCsv(rows: LedgerRow[]): string {
  return rows.map((row) => `${row.postedOn},${(row.cents / 100).toFixed(2)}\n`).join('');
}
