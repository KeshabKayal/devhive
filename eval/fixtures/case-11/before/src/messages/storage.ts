export interface Attachment {
  name: string;
  content: Buffer;
}

export interface Storage {
  upload(key: string, content: Buffer): Promise<void>;
}
