import type { Seat, SeatRow } from './types.js';

export function seatsForRow(row: SeatRow, labels: string[]): Seat[] {
  return labels.map((label, index) => ({ label, row: row.name, number: index + 1 }));
}

export function capacity(rows: SeatRow[]): number {
  return rows.reduce((total, row) => total + row.seatCount, 0);
}
