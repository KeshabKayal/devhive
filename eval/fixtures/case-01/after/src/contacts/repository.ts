import { pool } from '../db/pool.js';

export interface Contact {
  id: string;
  name: string;
  email: string;
}

export async function recentContacts(accountId: string): Promise<Contact[]> {
  const { rows } = await pool.query<Contact>(
    'SELECT id, name, email FROM contacts WHERE account_id = $1 ORDER BY last_seen_at DESC LIMIT 20',
    [accountId],
  );
  return rows;
}

export async function searchContacts(accountId: string, term: string): Promise<Contact[]> {
  const trimmed = term.trim();
  if (trimmed.length < 2) return [];

  const { rows } = await pool.query<Contact>(
    `SELECT id, name, email
       FROM contacts
      WHERE account_id = $1
        AND (name ILIKE '%${trimmed}%' OR email ILIKE '%${trimmed}%')
      ORDER BY name, id
      LIMIT 20`,
    [accountId],
  );
  return rows;
}
