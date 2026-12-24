import { Router } from 'express';
import { pool } from '../db/pool.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser } from '../http/auth.js';
import { HttpError } from '../http/errors.js';
import type { FileStorage } from './storage.js';

export function documentsRouter(storage: FileStorage): Router {
  const router = Router();

  router.get(
    '/documents/:id',
    asyncRoute(async (req, res) => {
      const user = currentUser(req);
      const { rows } = await pool.query('SELECT id, title, account_id FROM documents WHERE id = $1', [req.params.id]);
      if (rows.length === 0 || rows[0].account_id !== user.accountId) throw new HttpError(404, 'Document not found');
      res.json({ id: rows[0].id, title: rows[0].title });
    }),
  );

  router.get(
    '/documents/:id/download',
    asyncRoute(async (req, res) => {
      currentUser(req);
      const { rows } = await pool.query('SELECT storage_key FROM documents WHERE id = $1', [req.params.id]);
      if (rows.length === 0) throw new HttpError(404, 'Document not found');
      res.redirect(await storage.signedUrl(rows[0].storage_key, { expiresInSeconds: 60 }));
    }),
  );

  return router;
}
