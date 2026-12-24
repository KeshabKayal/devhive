import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { listPublished } from './repository.js';

export const articlesRouter = Router();

articlesRouter.get(
  '/articles',
  asyncRoute(async (_req, res) => {
    const articles = await listPublished();
    res.json({ articles });
  }),
);
