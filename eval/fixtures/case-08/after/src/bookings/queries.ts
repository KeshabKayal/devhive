export interface Booking {
  roomId: string;
  start: string;
  end: string;
}

export function bookingsFor(all: Booking[], roomId: string): Booking[] {
  return all.filter((booking) => booking.roomId === roomId);
}

export function isFree(all: Booking[], roomId: string, start: string, end: string): boolean {
  return bookingsFor(all, roomId).every((booking) => booking.end <= start || booking.start >= end);
}
