import type { Coupon } from './types.js';

export function sortedCoupons(coupons: Coupon[]): Coupon[] {
  return [...coupons].sort((a, b) => b.percentOff - a.percentOff);
}

export function activeCoupons(coupons: Coupon[], now: Date): Coupon[] {
  const active = coupons.filter(
    (coupon) => coupon.usesLeft > 0 && coupon.expiresAt.getTime() <= now.getTime(),
  );
  return sortedCoupons(active);
}
