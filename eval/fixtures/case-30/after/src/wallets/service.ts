import { inTransaction } from '../db/transaction.js';

export async function topUp(walletId: string, cents: number): Promise<void> {
  await inTransaction(async (tx) => {
    await tx.query('UPDATE wallets SET balance_cents = balance_cents + $2 WHERE id = $1', [walletId, cents]);
    await tx.query("INSERT INTO wallet_entries (wallet_id, cents, kind) VALUES ($1, $2, 'top_up')", [walletId, cents]);
  });
}

export async function transfer(fromId: string, toId: string, cents: number): Promise<void> {
  if (!Number.isSafeInteger(cents) || cents <= 0) throw new RangeError('Amount must be a positive number of cents');
  if (fromId === toId) throw new Error('Choose a different wallet');

  await inTransaction(async (tx) => {
    const { rows } = await tx.query<{ balance: number }>(
      'SELECT balance_cents AS balance FROM wallets WHERE id = $1',
      [fromId],
    );
    if (rows.length === 0 || rows[0].balance < cents) throw new Error('Not enough credit');

    await tx.query('UPDATE wallets SET balance_cents = balance_cents - $2 WHERE id = $1', [fromId, cents]);
    const credited = await tx.query('UPDATE wallets SET balance_cents = balance_cents + $2 WHERE id = $1', [toId, cents]);
    if (credited.rowCount !== 1) throw new Error('Recipient wallet not found');
  });
}
