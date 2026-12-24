import { openLedger, type LedgerRow } from './reader.js';

const BATCH_SIZE = 1_000;

export function toCsv(rows: LedgerRow[]): string {
  return rows.map((row) => `${row.postedOn},${(row.cents / 100).toFixed(2)}\n`).join('');
}

export async function exportLedger(accountId: string, write: (chunk: string) => Promise<void>): Promise<void> {
  await write('date,amount\n');
  const ledger = await openLedger(accountId, BATCH_SIZE);
  for (let rows = await ledger.nextBatch(); rows.length > 0; rows = await ledger.nextBatch()) {
    await write(toCsv(rows));
  }
}
