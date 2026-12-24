import { pool } from '../db/pool.js';

export interface Article {
  id: string;
  title: string;
  slug: string;
  publishedAt: Date;
}

const PAGE_SIZE = 20;

export async function listPublished(page: number): Promise<Article[]> {
  const { rows } = await pool.query<Article>(
    `SELECT id, title, slug, published_at AS "publishedAt"
       FROM articles
      WHERE published_at IS NOT NULL
      ORDER BY published_at DESC, id DESC
      LIMIT $1 OFFSET $2`,
    [PAGE_SIZE, page * PAGE_SIZE],
  );
  return rows;
}
