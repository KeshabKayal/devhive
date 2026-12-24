import type { Coupon } from './types.js';

export function sortedCoupons(coupons: Coupon[]): Coupon[] {
  return [...coupons].sort((a, b) => b.percentOff - a.percentOff);
}
