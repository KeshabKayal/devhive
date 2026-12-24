import type { PoolClient } from 'pg';

export interface AuditEntry {
  actorId: string;
  action: string;
  subjectId: string;
}

export async function recordAudit(tx: PoolClient, entry: AuditEntry): Promise<void> {
  await tx.query('INSERT INTO audit_log (actor_id, action, subject_id, at) VALUES ($1, $2, $3, now())', [
    entry.actorId,
    entry.action,
    entry.subjectId,
  ]);
}
