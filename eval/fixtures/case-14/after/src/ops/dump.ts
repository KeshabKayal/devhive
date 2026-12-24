import { rename } from 'node:fs/promises';
import { join } from 'node:path';
import { CURRENT_DUMP, DUMP_DIR } from './paths.js';
import { run } from './run.js';

export async function dumpDatabase(): Promise<string> {
  const pending = join(DUMP_DIR, 'pending.dump');
  await run('pg_dump', ['--format=custom', `--file=${pending}`]);
  await rename(pending, CURRENT_DUMP);
  return CURRENT_DUMP;
}
