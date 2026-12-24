import type { Attachment, Storage } from './storage.js';

export async function storeAttachments(storage: Storage, messageId: string, files: Attachment[]): Promise<string[]> {
  const keys: string[] = [];
  for (const [index, file] of files.entries()) {
    const key = `messages/${messageId}/${index}-${encodeURIComponent(file.name)}`;
    await storage.upload(key, file.content);
    keys.push(key);
  }
  return keys;
}
