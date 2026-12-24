import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { requireRole } from '../http/auth.js';
import { allOrders } from '../orders/statement.js';

export const customersRouter = Router();

customersRouter.get(
  '/customers/:id/statement',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    const orders = await allOrders(req.params.id);
    res.json({ total: orders.reduce((sum, order) => sum + order.totalCents, 0), orders });
  }),
);
