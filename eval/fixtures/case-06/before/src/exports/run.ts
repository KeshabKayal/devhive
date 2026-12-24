import { withLock } from '../locks.js';

export async function runExport(tenantId: string, exportId: string, write: () => Promise<void>): Promise<void> {
  await withLock(`${tenantId}:export:${exportId}`, write);
}
