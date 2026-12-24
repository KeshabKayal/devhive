import { tripDistance } from './distance.js';
import type { Point } from './geo.js';

export function tripSummary(name: string, points: Point[]): string {
  return `${name}: ${tripDistance(points).toFixed(1)} km`;
}
