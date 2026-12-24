import { Router } from 'express';
import { status } from './state.js';

export const statusRouter = Router();

statusRouter.get('/maintenance', (_req, res) => {
  res.json({ enabled: status.maintenance });
});

statusRouter.put('/maintenance', (req, res) => {
  const enabled: unknown = req.body?.enabled;
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'enabled must be true or false' });
    return;
  }
  status.setMaintenance(enabled);
  res.json({ enabled });
});
