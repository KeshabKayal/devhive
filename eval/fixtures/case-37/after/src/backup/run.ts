import type { Bucket } from './bucket.js';
import { logger } from '../logger.js';

export async function storeSnapshot(bucket: Bucket, data: Buffer, now: Date): Promise<string> {
  const key = `snapshots/${now.toISOString()}.dump`;
  await bucket.put(key, data);
  logger.info('snapshot stored', { key, bytes: data.length });
  return key;
}

export async function pruneSnapshots(bucket: Bucket, keep: number): Promise<string[]> {
  if (!Number.isInteger(keep) || keep < 1) throw new RangeError('keep must be a positive integer');

  const snapshots = await bucket.list('snapshots/');
  const newestFirst = [...snapshots].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  const expired = newestFirst.slice(keep - 1);

  for (const snapshot of expired) {
    await bucket.remove(snapshot.key);
  }
  logger.info('snapshots pruned', { kept: keep, removed: expired.length });
  return expired.map((snapshot) => snapshot.key);
}
