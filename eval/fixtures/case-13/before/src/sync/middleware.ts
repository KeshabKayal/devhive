import type { RequestHandler } from 'express';
import { HttpError } from '../http/errors.js';

export const requireDeviceId: RequestHandler = (req, _res, next) => {
  next(req.get('x-device-id') ? undefined : new HttpError(400, 'Missing device id'));
};
