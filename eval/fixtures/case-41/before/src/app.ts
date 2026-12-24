import express from 'express';
import { flagsRouter } from './flags/routes.js';
import { requireRole } from './http/auth.js';

export function createApp(authenticate: express.RequestHandler) {
  const app = express();
  app.use(express.json());
  app.get('/health', (_req, res) => void res.json({ ok: true }));
  app.use(authenticate);
  app.use('/admin', requireRole('admin'), flagsRouter);
  return app;
}
