import { recordAudit } from '../audit/log.js';
import { inTransaction } from '../db/transaction.js';

export type Plan = 'free' | 'team' | 'business';

export async function changePlan(accountId: string, plan: Plan, actorId: string): Promise<void> {
  await inTransaction(async (tx) => {
    await tx.query('UPDATE accounts SET plan = $2 WHERE id = $1', [accountId, plan]);
    await tx.query('UPDATE seats SET plan = $2 WHERE account_id = $1', [accountId, plan]);
    recordAudit(tx, { actorId, action: `plan.${plan}`, subjectId: accountId });
  });
}
