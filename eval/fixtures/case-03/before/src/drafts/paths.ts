import { createHash } from 'node:crypto';
import { join } from 'node:path';

export function draftPath(directory: string, userId: string): string {
  return join(directory, `${createHash('sha256').update(userId).digest('hex')}.txt`);
}
