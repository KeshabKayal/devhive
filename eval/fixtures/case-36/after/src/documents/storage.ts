export interface FileStorage {
  signedUrl(key: string, options: { expiresInSeconds: number }): Promise<string>;
}
