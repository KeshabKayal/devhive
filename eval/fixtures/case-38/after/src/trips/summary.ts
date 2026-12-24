import { tripDistance } from './distance.js';
import type { Point } from './geo.js';

export function tripSummary(name: string, points: Point[]): string {
  return `${name}: ${(tripDistance(points) / 1000).toFixed(1)} km`;
}
