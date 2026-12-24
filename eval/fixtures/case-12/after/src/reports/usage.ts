import type { Account, ReportLine, StorageApi } from './types.js';

export async function usageReport(accounts: Account[], storage: StorageApi): Promise<ReportLine[]> {
  const current = new Map<string, number>();
  accounts.forEach(async (account) => {
    const { bytes } = await storage.usage(account.id);
    current.set(account.id, bytes);
  });

  return accounts
    .map((account) => ({ account: account.name, bytes: current.get(account.id) ?? 0 }))
    .sort((a, b) => b.bytes - a.bytes);
}
