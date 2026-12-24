import { Router } from 'express';
import { flagStore } from './store.js';

export const flagsRouter = Router();

flagsRouter.get('/flags', (_req, res) => {
  res.json(flagStore.all());
});

flagsRouter.put('/flags/:name', (req, res) => {
  const enabled: unknown = req.body?.enabled;
  if (!flagStore.has(req.params.name)) {
    res.status(404).json({ error: 'Unknown flag' });
    return;
  }
  if (typeof enabled !== 'boolean') {
    res.status(400).json({ error: 'enabled must be true or false' });
    return;
  }
  flagStore.set(req.params.name, enabled);
  res.json({ name: req.params.name, enabled });
});
