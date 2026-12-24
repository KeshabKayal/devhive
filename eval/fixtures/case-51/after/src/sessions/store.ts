import { randomUUID } from 'node:crypto';

export interface KeyValue {
  set(key: string, value: string): Promise<void>;
  keys(prefix: string): Promise<string[]>;
  del(keys: string[]): Promise<void>;
}

export class SessionStore {
  constructor(private readonly kv: KeyValue) {}

  async create(userId: string): Promise<string> {
    const id = randomUUID();
    await this.kv.set(`session:${userId}:${id}`, new Date().toISOString());
    return id;
  }

  async clear(userId: string): Promise<void> {
    const keys = await this.kv.keys(`session:${userId}:`);
    if (keys.length > 0) await this.kv.del(keys);
  }
}
