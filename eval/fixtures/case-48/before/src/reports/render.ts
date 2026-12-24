export interface Report {
  id: string;
  rows: string[][];
}

export function renderReport(report: Report): string {
  return report.rows.map((row) => row.map((cell) => JSON.stringify(cell)).join(',')).join('\n');
}
