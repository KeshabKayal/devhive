export interface Snapshot {
  key: string;
  createdAt: Date;
}

export interface Bucket {
  list(prefix: string): Promise<Snapshot[]>;
  put(key: string, data: Buffer): Promise<void>;
  remove(key: string): Promise<void>;
}
