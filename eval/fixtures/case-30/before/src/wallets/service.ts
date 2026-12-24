import { inTransaction } from '../db/transaction.js';

export async function topUp(walletId: string, cents: number): Promise<void> {
  await inTransaction(async (tx) => {
    await tx.query('UPDATE wallets SET balance_cents = balance_cents + $2 WHERE id = $1', [walletId, cents]);
    await tx.query("INSERT INTO wallet_entries (wallet_id, cents, kind) VALUES ($1, $2, 'top_up')", [walletId, cents]);
  });
}
