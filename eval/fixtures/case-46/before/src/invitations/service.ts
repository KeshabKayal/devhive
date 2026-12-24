import type { InvitationMailer } from './mailer.js';

export class InvitationService {
  constructor(private readonly mailer: InvitationMailer) {}

  async invite(workspaceId: string, email: string): Promise<void> {
    await this.mailer.invite(workspaceId, email.trim().toLowerCase());
  }
}
