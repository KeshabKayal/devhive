import { createWorkspace } from '../files/workspace.js';
import type { Zipper } from '../files/zip.js';
import { renderReport, type Report } from './render.js';

export async function bundleReports(zipper: Zipper, reports: Report[]): Promise<Buffer> {
  const workspace = await createWorkspace();
  for (const report of reports) {
    await workspace.add(`report-${report.id}.csv`, renderReport(report));
  }
  return zipper.directory(workspace.path);
}
