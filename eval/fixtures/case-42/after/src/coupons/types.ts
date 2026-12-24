export interface Coupon {
  code: string;
  percentOff: number;
  expiresAt: Date;
  usesLeft: number;
}
