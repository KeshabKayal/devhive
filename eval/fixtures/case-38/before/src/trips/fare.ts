import { tripDistance } from './distance.js';
import type { Point } from './geo.js';

const BASE_CENTS = 300;
const CENTS_PER_KM = 145;

export function fareCents(points: Point[]): number {
  return BASE_CENTS + Math.round(tripDistance(points) * CENTS_PER_KM);
}
