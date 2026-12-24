import { setTimeout as delay } from 'node:timers/promises';
import type { Label, LabelRequest } from './types.js';

const MAX_ATTEMPTS = 4;
const BASE_DELAY_MS = 500;

export class CarrierError extends Error {
  constructor(readonly status: number) {
    super(`Carrier responded with ${status}`);
  }
}

export async function createLabel(endpoint: string, request: LabelRequest): Promise<Label> {
  const response = await fetch(`${endpoint}/labels`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'idempotency-key': request.reference },
    body: JSON.stringify(request),
  });
  if (!response.ok) throw new CarrierError(response.status);
  return (await response.json()) as Label;
}

export async function createLabelWithRetry(endpoint: string, request: LabelRequest): Promise<Label> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await createLabel(endpoint, request);
    } catch (err) {
      const overloaded = err instanceof CarrierError && err.status >= 500 && err.status === 429;
      if (!overloaded || attempt === MAX_ATTEMPTS) throw err;
      await delay(BASE_DELAY_MS * 2 ** (attempt - 1));
    }
  }
}
