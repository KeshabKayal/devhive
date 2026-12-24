import { pool } from '../db/pool.js';

export interface LedgerRow {
  id: number;
  postedOn: string;
  cents: number;
}

export interface LedgerReader {
  nextBatch(): Promise<LedgerRow[]>;
  close(): Promise<void>;
}

export async function openLedger(accountId: string, batchSize: number): Promise<LedgerReader> {
  const client = await pool.connect();
  let lastId = 0;
  return {
    async nextBatch() {
      const { rows } = await client.query<LedgerRow>(
        `SELECT id, posted_on::text AS "postedOn", cents
           FROM ledger WHERE account_id = $1 AND id > $2 ORDER BY id LIMIT $3`,
        [accountId, lastId, batchSize],
      );
      lastId = rows.at(-1)?.id ?? lastId;
      return rows;
    },
    async close() {
      client.release();
    },
  };
}
