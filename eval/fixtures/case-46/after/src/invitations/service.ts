import type { Cache } from '../cache/types.js';
import type { InvitationMailer } from './mailer.js';

const DAILY_LIMIT = 50;
const DAY_SECONDS = 24 * 60 * 60;

export class InvitationLimitError extends Error {}

export class InvitationService {
  constructor(
    private readonly mailer: InvitationMailer,
    private readonly cache: Cache,
  ) {}

  async invite(workspaceId: string, email: string): Promise<void> {
    const key = `invitations:${workspaceId}:${new Date().toISOString().slice(0, 10)}`;
    const sent = Number((await this.cache.get(key)) ?? 0);
    if (sent >= DAILY_LIMIT) throw new InvitationLimitError('Daily invitation limit reached');
    await this.cache.set(key, String(sent + 1), { ttlSeconds: DAY_SECONDS });

    await this.mailer.invite(workspaceId, email.trim().toLowerCase());
  }
}
