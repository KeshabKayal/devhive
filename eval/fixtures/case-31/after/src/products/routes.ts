import { Router } from 'express';
import { SelectQuery } from '../db/select.js';
import { asyncRoute } from '../http/asyncRoute.js';
import { HttpError } from '../http/errors.js';

const COLUMNS = ['sku', 'name', 'price_cents'];

const MAX_SKUS = 50;

export const productsRouter = Router();

productsRouter.get(
  '/products',
  asyncRoute(async (req, res) => {
    const skus = [req.query.sku ?? []].flat().filter((sku): sku is string => typeof sku === 'string');
    if (skus.length === 0 || skus.length > MAX_SKUS) throw new HttpError(400, `Pass 1 to ${MAX_SKUS} sku values`);

    const products = await new SelectQuery('products', COLUMNS)
      .where({ column: 'sku', op: 'in', value: skus })
      .limit(MAX_SKUS)
      .all();
    res.json({ products });
  }),
);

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
