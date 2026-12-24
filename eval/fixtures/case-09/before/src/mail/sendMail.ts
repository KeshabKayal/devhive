import { logger } from '../logger.js';

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface MailResult {
  delivered: boolean;
  reason?: string;
}

export async function sendMail(mail: Mail): Promise<MailResult> {
  try {
    const response = await fetch(`${process.env.MAIL_API_URL}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.MAIL_API_KEY}` },
      body: JSON.stringify(mail),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok ? { delivered: true } : { delivered: false, reason: `HTTP ${response.status}` };
  } catch (err) {
    logger.warn('mail api unreachable', { error: String(err) });
    return { delivered: false, reason: 'unreachable' };
  }
}
