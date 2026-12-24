export interface Cache {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, options: { ttlSeconds: number }): Promise<void>;
  increment(key: string, options: { ttlSeconds: number }): Promise<number>;
}
