import { metrics } from '../metrics.js';

export interface SearchIndex {
  query(text: string, limit: number): Promise<string[]>;
}

export async function search(index: SearchIndex, text: string): Promise<string[]> {
  const query = text.trim();
  if (!query) return [];

  metrics.increment('search.requests');
  const started = performance.now();
  try {
    return await index.query(query, 20);
  } finally {
    metrics.timing('search.duration', performance.now() - started);
  }
}
