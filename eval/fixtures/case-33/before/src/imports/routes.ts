import { Router } from 'express';

export const importsRouter = Router();

importsRouter.get('/imports/limits', (_req, res) => {
  res.json({ maxRows: 50_000, maxBytes: 20_000_000 });
});
