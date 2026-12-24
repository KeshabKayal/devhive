import type { Attachment, Storage } from './storage.js';

export async function storeAttachments(storage: Storage, messageId: string, files: Attachment[]): Promise<string[]> {
  const uploads = files.map((file, index) => ({
    key: `messages/${messageId}/${index}-${encodeURIComponent(file.name)}`,
    content: file.content,
  }));
  await Promise.allSettled(uploads.map(({ key, content }) => storage.upload(key, content)));
  return uploads.map(({ key }) => key);
}
