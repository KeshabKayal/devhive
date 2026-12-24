import { compareVersions } from './compare.js';

export function downloadList(versions: string[]): string[] {
  return [...versions].sort(compareVersions).slice(0, 10);
}
