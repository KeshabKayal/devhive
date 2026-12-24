import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser, requireRole } from '../http/auth.js';
import { endSubscription, getSubscription } from './repository.js';

export const subscriptionsRouter = Router();

subscriptionsRouter.get(
  '/subscription',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    res.json(await getSubscription(currentUser(req).accountId));
  }),
);

subscriptionsRouter.post(
  '/subscription/cancel',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    const subscription = await getSubscription(currentUser(req).accountId);
    await endSubscription(subscription.id, subscription.periodEnd);
    res.json({ endsAt: subscription.periodEnd.toISOString() });
  }),
);
