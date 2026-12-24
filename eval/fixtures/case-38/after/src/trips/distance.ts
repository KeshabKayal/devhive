import { metresBetween, type Point } from './geo.js';

export function tripDistance(points: Point[]): number {
  let metres = 0;
  for (let i = 1; i < points.length; i += 1) metres += metresBetween(points[i - 1], points[i]);
  return Math.round(metres);
}
