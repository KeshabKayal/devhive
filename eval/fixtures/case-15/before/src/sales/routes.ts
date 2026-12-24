import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { requireRole } from '../http/auth.js';
import { salesByRegion } from './queries.js';
import { REGIONS } from './regions.js';

export const salesRouter = Router();

salesRouter.get(
  '/sales/summary',
  requireRole('admin'),
  asyncRoute(async (_req, res) => {
    const totals = await Promise.all(REGIONS.map((region) => salesByRegion(region)));
    res.json({ totals });
  }),
);
