import express from 'express';
import { requireRole } from './http/auth.js';
import { reportsRouter } from './reports/routes.js';
import { statusRouter } from './status/routes.js';

export function createApp(authenticate: express.RequestHandler) {
  const app = express();
  app.use(express.json());
  app.use('/status', statusRouter);
  app.use(authenticate);
  app.use(requireRole('admin'));
  app.use('/reports', reportsRouter);
  return app;
}
