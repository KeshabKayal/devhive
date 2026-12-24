import { Router } from 'express';
import { pool } from '../db/pool.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser } from '../http/auth.js';

const SORT_COLUMNS = new Map([
  ['name', 'name'],
  ['size', 'bytes'],
  ['created', 'created_at'],
]);

export const assetsRouter = Router();

assetsRouter.get(
  '/assets',
  asyncRoute(async (req, res) => {
    const column = SORT_COLUMNS.get(String(req.query.sort)) ?? 'created_at';
    const direction = req.query.dir === 'asc' ? 'ASC' : 'DESC';
    const { rows } = await pool.query(
      `SELECT id, name, bytes, created_at
         FROM assets
        WHERE account_id = $1
        ORDER BY ${column} ${direction}, id
        LIMIT 100`,
      [currentUser(req).accountId],
    );
    res.json({ assets: rows });
  }),
);
