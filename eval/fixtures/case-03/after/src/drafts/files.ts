import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { draftPath } from './paths.js';

export async function saveDraft(directory: string, userId: string, text: string): Promise<void> {
  const path = draftPath(directory, userId);
  const pending = `${path}.${randomUUID()}`;
  await writeFile(pending, text);
  await rename(pending, path);
}

function isMissingFile(err: unknown): boolean {
  return err instanceof Error && 'code' in err && err.code === 'ENOENT';
}

export async function loadDraft(directory: string, userId: string): Promise<string | null> {
  try {
    return await readFile(draftPath(directory, userId), 'utf8');
  } catch (err) {
    if (isMissingFile(err)) return null;
    throw err;
  }
}
