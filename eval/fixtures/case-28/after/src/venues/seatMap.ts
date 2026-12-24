import { range } from '../lib/range.js';
import type { Seat, SeatRow } from './types.js';

export function seatsForRow(row: SeatRow): Seat[] {
  return range(1, row.seatCount + 1).map((number) => ({
    label: `${row.name}${number}`,
    row: row.name,
    number,
  }));
}

export function capacity(rows: SeatRow[]): number {
  return rows.reduce((total, row) => total + row.seatCount, 0);
}
