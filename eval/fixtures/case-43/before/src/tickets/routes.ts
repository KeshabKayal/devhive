import { Router } from 'express';
import { pool } from '../db/pool.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser } from '../http/auth.js';

export const ticketsRouter = Router();

ticketsRouter.get(
  '/tickets',
  asyncRoute(async (req, res) => {
    const { accountId } = currentUser(req);
    const { rows } = await pool.query(
      `SELECT id, subject, status, priority, created_at
         FROM tickets
        WHERE account_id = $1
        ORDER BY created_at DESC
        LIMIT 100`,
      [accountId],
    );
    res.json({ tickets: rows });
  }),
);
