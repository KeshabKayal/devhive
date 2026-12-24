import { createHmac } from 'node:crypto';

export interface Delivery {
  url: string;
  secret: string;
  payload: unknown;
}

const TIMEOUT_MS = 5_000;

export async function deliver({ url, secret, payload }: Delivery): Promise<number> {
  const body = JSON.stringify(payload);
  const signature = createHmac('sha256', secret).update(body).digest('hex');
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-signature': signature },
    body,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return response.status;
}
