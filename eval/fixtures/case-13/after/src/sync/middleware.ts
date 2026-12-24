import type { RequestHandler } from 'express';
import { HttpError } from '../http/errors.js';
import { compareVersions } from '../versions/compare.js';

const MINIMUM_VERSION = '4.2.0';

export const requireDeviceId: RequestHandler = (req, _res, next) => {
  next(req.get('x-device-id') ? undefined : new HttpError(400, 'Missing device id'));
};

export const requireSupportedClient: RequestHandler = (req, _res, next) => {
  const version = req.get('x-app-version');
  if (!version) return next(new HttpError(400, 'Missing app version'));
  if (compareVersions(version, MINIMUM_VERSION) < 0) return next(new HttpError(426, 'Please update the app'));
  next();
};
