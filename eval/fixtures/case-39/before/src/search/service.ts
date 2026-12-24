export interface SearchIndex {
  query(text: string, limit: number): Promise<string[]>;
}

export async function search(index: SearchIndex, text: string): Promise<string[]> {
  const query = text.trim();
  if (!query) return [];
  return index.query(query, 20);
}
