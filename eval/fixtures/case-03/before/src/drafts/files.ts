import { rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { draftPath } from './paths.js';

export async function saveDraft(directory: string, userId: string, text: string): Promise<void> {
  const path = draftPath(directory, userId);
  const pending = `${path}.${randomUUID()}`;
  await writeFile(pending, text);
  await rename(pending, path);
}
