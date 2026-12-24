import { isFree, type Booking } from './queries.js';

export function validateBooking(all: Booking[], request: Booking): string | null {
  if (request.start >= request.end) return 'The end must be after the start';
  if (!isFree(all, request.roomId, request.start, request.end)) return 'The room is already booked';
  return null;
}
