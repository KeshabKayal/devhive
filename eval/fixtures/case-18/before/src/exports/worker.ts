import { consume, type Queue } from '../queue/consume.js';
import { renderExport } from './render.js';
import type { ExportJob, ExportSource } from './types.js';

export async function runExports(queue: Queue<ExportJob>, source: ExportSource): Promise<void> {
  await consume(queue, (job) => renderExport(source, job), { concurrency: 1 });
}
