import { pool } from '../db/pool.js';

export interface Article {
  id: string;
  title: string;
  slug: string;
  publishedAt: Date;
}

export async function listPublished(): Promise<Article[]> {
  const { rows } = await pool.query<Article>(
    `SELECT id, title, slug, published_at AS "publishedAt"
       FROM articles
      WHERE published_at IS NOT NULL
      ORDER BY published_at DESC, id DESC`,
  );
  return rows;
}
