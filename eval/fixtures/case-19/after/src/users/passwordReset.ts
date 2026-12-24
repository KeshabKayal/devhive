import type { Mailer } from '../mail/mailer.js';
import { findByEmail } from './repository.js';
import { issueToken } from './tokens.js';

const RESET_TTL_MINUTES = 60;

export async function requestPasswordReset(mailer: Mailer, email: string, baseUrl: string): Promise<void> {
  const user = await findByEmail(email.trim());
  const token = await issueToken(user.id, 'reset', RESET_TTL_MINUTES);
  await mailer.send({
    to: user.email,
    subject: 'Reset your password',
    text: `Hi ${user.name}, choose a new password: ${baseUrl}/reset?token=${token}`,
  });
}
