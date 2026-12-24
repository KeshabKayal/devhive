import { Router } from 'express';
import { currentUser } from '../http/auth.js';
import { importEvents, type Progress } from './events.js';

const KEEP_ALIVE_MS = 15_000;

export const importsRouter = Router();

importsRouter.get('/imports/limits', (_req, res) => {
  res.json({ maxRows: 50_000, maxBytes: 20_000_000 });
});

importsRouter.get('/imports/progress', (req, res) => {
  const { accountId } = currentUser(req);
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });

  const onProgress = (progress: Progress) => {
    if (progress.accountId === accountId) res.write(`data: ${JSON.stringify(progress)}\n\n`);
  };
  importEvents.on('progress', onProgress);

  const keepAlive = setInterval(() => res.write(': keep-alive\n\n'), KEEP_ALIVE_MS);
  req.on('close', () => clearInterval(keepAlive));
});
