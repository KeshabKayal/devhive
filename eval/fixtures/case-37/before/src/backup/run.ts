import type { Bucket } from './bucket.js';
import { logger } from '../logger.js';

export async function storeSnapshot(bucket: Bucket, data: Buffer, now: Date): Promise<string> {
  const key = `snapshots/${now.toISOString()}.dump`;
  await bucket.put(key, data);
  logger.info('snapshot stored', { key, bytes: data.length });
  return key;
}
