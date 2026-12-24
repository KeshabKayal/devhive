import { run } from './run.js';

export async function vacuum(): Promise<void> {
  const { code, stderr } = await run('psql', ['-c', 'VACUUM ANALYZE']);
  if (code !== 0) throw new Error(`vacuum failed: ${stderr}`);
}
