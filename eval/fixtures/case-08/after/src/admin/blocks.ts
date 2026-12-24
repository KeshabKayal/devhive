import { isFree, type Booking } from '../bookings/queries.js';

export function blockRooms(all: Booking[], roomIds: string[], start: string, end: string): Booking[] {
  const blocked: Booking[] = [];
  for (const roomId of roomIds) {
    if (!isFree(all, start, end, roomId)) throw new Error(`Room ${roomId} has bookings in this period`);
    blocked.push({ roomId, start, end });
  }
  return blocked;
}
