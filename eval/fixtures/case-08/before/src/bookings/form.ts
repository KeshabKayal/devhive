import { isFree, type Booking } from './queries.js';

export function validateBooking(all: Booking[], request: Booking): string | null {
  if (request.start >= request.end) return 'The end must be after the start';
  if (!isFree(all, request.start, request.end, request.roomId)) return 'The room is already booked';
  return null;
}
