import { Router } from 'express';
import { status } from './state.js';

export const statusRouter = Router();

statusRouter.get('/maintenance', (_req, res) => {
  res.json({ enabled: status.maintenance });
});
