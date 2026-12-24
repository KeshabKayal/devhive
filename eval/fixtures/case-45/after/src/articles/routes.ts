import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { listPublished } from './repository.js';

export const articlesRouter = Router();

articlesRouter.get(
  '/articles',
  asyncRoute(async (req, res) => {
    const requested = Number.parseInt(String(req.query.page ?? '1'), 10);
    const page = Number.isSafeInteger(requested) && requested >= 1 ? Math.min(requested, 10_000) : 1;
    const articles = await listPublished(page);
    res.json({ page, articles });
  }),
);
