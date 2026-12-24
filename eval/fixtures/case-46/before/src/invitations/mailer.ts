export interface InvitationMailer {
  invite(workspaceId: string, email: string): Promise<void>;
}
