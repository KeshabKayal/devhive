import { Router } from 'express';
import { asyncRoute } from '../http/asyncRoute.js';
import { currentUser } from '../http/auth.js';
import { HttpError } from '../http/errors.js';
import type { ProjectService } from './service.js';

export function projectsRouter(projects: ProjectService): Router {
  const router = Router();

  router.patch(
    '/projects/:id',
    asyncRoute(async (req, res) => {
      const name = String(req.body?.name ?? '').trim();
      if (!name) throw new HttpError(400, 'Name is required');
      await projects.rename(currentUser(req), req.params.id, name);
      res.status(204).end();
    }),
  );

  router.post(
    '/projects/:id/archive',
    asyncRoute(async (req, res) => {
      await projects.archive(currentUser(req), req.params.id);
      res.status(204).end();
    }),
  );

  return router;
}
