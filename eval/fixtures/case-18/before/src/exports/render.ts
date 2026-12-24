import type { ExportJob, ExportSource } from './types.js';

const lines: string[] = [];

export async function renderExport(source: ExportSource, job: ExportJob): Promise<void> {
  lines.length = 0;
  for await (const page of source.pages(job.table)) {
    for (const row of page) lines.push(row.map((cell) => JSON.stringify(cell)).join(','));
  }
  await source.store(job.id, lines.join('\n'));
}
