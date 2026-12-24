import { Router } from 'express';
import { flagStore } from './store.js';

export const flagsRouter = Router();

flagsRouter.get('/flags', (_req, res) => {
  res.json(flagStore.all());
});
