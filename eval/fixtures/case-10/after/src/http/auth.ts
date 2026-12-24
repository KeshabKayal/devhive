import type { Request, RequestHandler } from 'express';
import { HttpError } from './errors.js';

export interface User {
  id: string;
  accountId: string;
  role: 'member' | 'admin';
}

const users = new WeakMap<Request, User>();

export function setUser(req: Request, user: User): void {
  users.set(req, user);
}

export function currentUser(req: Request): User {
  const user = users.get(req);
  if (!user) throw new HttpError(401, 'Sign in required');
  return user;
}

export function requireRole(role: User['role']): RequestHandler {
  return (req, _res, next) => {
    next(currentUser(req).role === role ? undefined : new HttpError(403, 'Forbidden'));
  };
}
