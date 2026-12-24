import { readFileSync } from 'node:fs';

export interface Settings {
  baseUrl: string;
  webhooks: { timeoutMs: number };
  exports: { maxRows: number };
}

const name = process.env.APP_ENV === 'production' ? 'production' : 'development';

export const settings = JSON.parse(readFileSync(`config/${name}.json`, 'utf8')) as Settings;
