import { Router } from 'express';
import { SelectQuery } from '../db/select.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { HttpError } from '../http/errors.js';

const COLUMNS = ['sku', 'name', 'price_cents'];

export const productsRouter = Router();

productsRouter.get(
  '/products/:sku',
  asyncRoute(async (req, res) => {
    const [product] = await new SelectQuery('products', COLUMNS)
      .where({ column: 'sku', op: '=', value: req.params.sku })
      .limit(1)
      .all();
    if (!product) throw new HttpError(404, 'Product not found');
    res.json(product);
  }),
);
