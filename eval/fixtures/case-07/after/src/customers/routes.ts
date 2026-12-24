import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { requireRole } from '../http/auth.js';
import { findByCustomer } from '../orders/repository.js';
import { allOrders } from '../orders/statement.js';

const ORDERS_PER_PAGE = 25;

export const customersRouter = Router();

customersRouter.get(
  '/customers/:id/statement',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    const orders = await allOrders(req.params.id);
    res.json({ total: orders.reduce((sum, order) => sum + order.totalCents, 0), orders });
  }),
);

customersRouter.get(
  '/customers/:id/orders',
  requireRole('admin'),
  asyncRoute(async (req, res) => {
    const requested = Number.parseInt(String(req.query.page ?? '1'), 10);
    const page = Number.isSafeInteger(requested) && requested >= 1 ? Math.min(requested, 10_000) : 1;
    const orders = await findByCustomer(req.params.id, { page, pageSize: ORDERS_PER_PAGE });
    res.json({ page, orders });
  }),
);
