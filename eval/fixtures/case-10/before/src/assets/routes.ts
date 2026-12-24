import { Router } from 'express';
import { pool } from '../db/pool.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser } from '../http/auth.js';

export const assetsRouter = Router();

assetsRouter.get(
  '/assets',
  asyncRoute(async (req, res) => {
    const { rows } = await pool.query(
      'SELECT id, name, bytes, created_at FROM assets WHERE account_id = $1 ORDER BY created_at DESC, id LIMIT 100',
      [currentUser(req).accountId],
    );
    res.json({ assets: rows });
  }),
);
