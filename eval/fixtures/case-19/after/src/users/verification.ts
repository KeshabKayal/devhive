import type { Mailer } from '../mail/mailer.js';
import type { User } from './repository.js';
import { issueToken } from './tokens.js';

export async function sendVerification(mailer: Mailer, user: User, baseUrl: string): Promise<void> {
  const token = await issueToken(user.id, 'verify', 24 * 60);
  await mailer.send({
    to: user.email,
    subject: 'Confirm your email address',
    text: `Hi ${user.name}, confirm your address: ${baseUrl}/verify?token=${token}`,
  });
}
