import { Router } from 'express';
import { status } from '../status/state.js';

export const reportsRouter = Router();

reportsRouter.get('/uptime', (_req, res) => {
  res.json({ seconds: Math.round(process.uptime()), maintenance: status.maintenance });
});
