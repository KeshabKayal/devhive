import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

export interface Workspace {
  path: string;
  add(name: string, content: string): Promise<void>;
  dispose(): Promise<void>;
}

export async function createWorkspace(): Promise<Workspace> {
  const path = await mkdtemp(join(tmpdir(), 'reports-'));
  return {
    path,
    add: (name, content) => writeFile(join(path, basename(name)), content),
    dispose: () => rm(path, { recursive: true, force: true }),
  };
}
