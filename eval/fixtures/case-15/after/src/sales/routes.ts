import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { requireRole } from '../http/auth.js';
import { salesByRegion } from './queries.js';
import { REGIONS } from './regions.js';

export const salesRouter = Router();

salesRouter.get(
  '/sales/summary',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    const requested = typeof req.query.region === 'string' ? [req.query.region] : REGIONS;
    const totals = await Promise.all(requested.map((region) => salesByRegion(region)));
    res.json({ totals });
  }),
);
