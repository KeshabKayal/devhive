import { createHmac } from 'node:crypto';
import { settings } from '../settings.js';

export interface Delivery {
  url: string;
  secret: string;
  payload: unknown;
}

export async function deliver({ url, secret, payload }: Delivery): Promise<number> {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', secret).update(body).digest('hex');
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body,
    signal: AbortSignal.timeout(settings.webhooks.timeoutMs),
  });
  return response.status;
}
