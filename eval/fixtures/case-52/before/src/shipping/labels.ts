import type { Label, LabelRequest } from './types.js';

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
