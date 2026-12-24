import { EventEmitter } from 'node:events';

const emitter = new EventEmitter();

export function publish(event: string, payload: { orderId: string; customerId: string; cents: number }): void {
  emitter.emit(event, payload);
}

export function subscribe(
  event: string,
  listener: (payload: { orderId: string; customerId: string; cents: number }) => void,
): void {
  emitter.on(event, listener);
}
