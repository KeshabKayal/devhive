import type { Account, ReportLine } from './types.js';

export function usageReport(accounts: Account[], snapshot: Map<string, number>): ReportLine[] {
  return accounts
    .map((account) => ({ account: account.name, bytes: snapshot.get(account.id) ?? 0 }))
    .sort((a, b) => b.bytes - a.bytes);
}
