import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser, requireRole } from '../http/auth.js';
import { getSubscription } from './repository.js';

export const subscriptionsRouter = Router();

subscriptionsRouter.get(
  '/subscription',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    res.json(await getSubscription(currentUser(req).accountId));
  }),
);
