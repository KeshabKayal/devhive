import type { RunMetrics, Spread } from './score.js';

type Format = (value: number) => string;
const percent: Format = (v) => `${(v * 100).toFixed(1)}%`;
const decimal: Format = (v) => v.toFixed(2);
const seconds: Format = (v) => `${(v / 1000).toFixed(1)} s`;
const whole: Format = (v) => String(Math.round(v));

const ROWS: Array<[keyof RunMetrics, string, Format]> = [
  ['catchRate', 'Bugs caught', percent],
  ['catchRateLocal', '… visible in the diff', percent],
  ['catchRateOutsideDiff', '… needing another file', percent],
  ['locatedRate', 'Right place, any category', percent],
  ['falsePositivesPerPr', 'False positives per PR', decimal],
  ['cleanPrsWithFindings', 'Clean PRs with a finding', percent],
  ['invalidOutputs', 'Invalid outputs', decimal],
  ['latencyP50Ms', 'Latency p50', seconds],
  ['latencyP95Ms', 'Latency p95', seconds],
  ['tokensP50', 'Tokens p50', whole],
  ['tokensP95', 'Tokens p95', whole],
];

/** Markdown table with one column per result: "mean (min–max)". */
export function resultsTable(columns: Array<{ name: string; summary: Record<keyof RunMetrics, Spread> }>): string {
  const cell = ({ mean, min, max }: Spread, format: Format) =>
    min === max ? format(mean) : `${format(mean)} (${format(min)}–${format(max)})`;
  const lines = [
    `| Metric | ${columns.map((c) => c.name).join(' | ')} |`,
    `|---|${columns.map(() => '---').join('|')}|`,
    ...ROWS.map(([key, label, format]) => `| ${label} | ${columns.map((c) => cell(c.summary[key], format)).join(' | ')} |`),
  ];
  return lines.join('\n');
}
