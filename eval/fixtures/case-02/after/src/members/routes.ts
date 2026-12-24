import { Router } from 'express';
import { pool } from '../db/pool.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser, requireRole } from '../http/auth.js';
import { HttpError } from '../http/errors.js';

export const membersRouter = Router();

membersRouter.get(
  '/members',
  asyncRoute(async (req, res) => {
    const { rows } = await pool.query('SELECT id, name, role FROM members WHERE account_id = $1 ORDER BY name', [
      currentUser(req).accountId,
    ]);
    res.json({ members: rows });
  }),
);

membersRouter.delete(
  '/members/:id',
  asyncRoute(async (req, res) => {
    const { rowCount } = await pool.query('DELETE FROM members WHERE id = $1 AND account_id = $2', [
      req.params.id,
      currentUser(req).accountId,
    ]);
    if (rowCount === 0) throw new HttpError(404, 'Member not found');
    res.status(204).end();
  }),
);

membersRouter.post(
  '/members/:id/promote',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    const { rowCount } = await pool.query("UPDATE members SET role = 'admin' WHERE id = $1 AND account_id = $2", [
      req.params.id,
      currentUser(req).accountId,
    ]);
    if (rowCount === 0) throw new HttpError(404, 'Member not found');
    res.status(204).end();
  }),
);
