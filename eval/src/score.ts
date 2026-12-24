import type { Finding } from '../../apps/backend/src/ai/findings.js';
import type { Answer } from './answers.js';

/**
 * Deterministic scoring. Changing anything here invalidates comparisons with
 * saved results, so bump SCORER_VERSION when you do.
 */
export const SCORER_VERSION = 1;
export const LINE_TOLERANCE = 3;

export interface CaseOutcome {
  caseId: string;
  findings: Finding[];
  /** The model's answer did not match the schema. Counts as a review without findings. */
  invalidOutput: boolean;
  latencyMs: number;
  promptTokens: number;
  totalTokens: number;
}

export interface CaseScore {
  /** null for clean PRs. */
  caught: boolean | null;
  /** Right file and line, whatever the category. Diagnostic only; null for clean PRs. */
  located: boolean | null;
  falsePositives: number;
}

const normalizePath = (path: string) => path.trim().replaceAll('\\', '/').replace(/^(?:\.\/|\/|b\/)/, '');

function atPlantedLines(finding: Finding, answer: Answer): boolean {
  return (
    answer.kind === 'bug' &&
    normalizePath(finding.file) === answer.file &&
    finding.line >= answer.startLine - LINE_TOLERANCE &&
    finding.line <= answer.endLine + LINE_TOLERANCE
  );
}

/** Right file, within LINE_TOLERANCE of the planted range, and an accepted category. */
export function catches(finding: Finding, answer: Answer): boolean {
  return answer.kind === 'bug' && atPlantedLines(finding, answer) && answer.acceptedCategories.includes(finding.category);
}

/** Every finding that does not catch the planted bug is a false positive. Repeats of the catch are not. */
export function scoreCase(findings: Finding[], answer: Answer): CaseScore {
  const matching = findings.filter((f) => catches(f, answer)).length;
  const bug = answer.kind === 'bug';
  return {
    caught: bug ? matching > 0 : null,
    located: bug ? findings.some((f) => atPlantedLines(f, answer)) : null,
    falsePositives: findings.length - matching,
  };
}

/** Nearest-rank percentile. */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

const share = (part: number, whole: number) => (whole === 0 ? 0 : part / whole);

export interface RunMetrics {
  catchRate: number;
  catchRateLocal: number;
  catchRateOutsideDiff: number;
  locatedRate: number;
  falsePositivesPerPr: number;
  cleanPrsWithFindings: number;
  invalidOutputs: number;
  latencyP50Ms: number;
  latencyP95Ms: number;
  tokensP50: number;
  tokensP95: number;
}

/** Metrics for one pass over a set of cases. */
export function scoreRun(outcomes: CaseOutcome[], answers: Record<string, Answer>): RunMetrics {
  const scored = outcomes.map((outcome) => {
    const answer = answers[outcome.caseId];
    if (!answer) throw new Error(`No answer for ${outcome.caseId}`);
    return { answer, outcome, score: scoreCase(outcome.findings, answer) };
  });
  const bugs = scored.filter((s) => s.answer.kind === 'bug');
  const local = bugs.filter((s) => s.answer.evidence === 'local');
  const outside = bugs.filter((s) => s.answer.evidence !== 'local');
  const clean = scored.filter((s) => s.answer.kind === 'clean');
  const caught = (list: typeof scored) => share(list.filter((s) => s.score.caught).length, list.length);
  const latencies = outcomes.map((o) => o.latencyMs);
  const tokens = outcomes.map((o) => o.totalTokens);

  return {
    catchRate: caught(bugs),
    catchRateLocal: caught(local),
    catchRateOutsideDiff: caught(outside),
    locatedRate: share(bugs.filter((s) => s.score.located).length, bugs.length),
    falsePositivesPerPr: share(scored.reduce((sum, s) => sum + s.score.falsePositives, 0), scored.length),
    cleanPrsWithFindings: share(clean.filter((s) => s.outcome.findings.length > 0).length, clean.length),
    invalidOutputs: outcomes.filter((o) => o.invalidOutput).length,
    latencyP50Ms: percentile(latencies, 50),
    latencyP95Ms: percentile(latencies, 95),
    tokensP50: percentile(tokens, 50),
    tokensP95: percentile(tokens, 95),
  };
}

export interface Spread {
  mean: number;
  min: number;
  max: number;
}

/** Mean and range of every metric over repeated runs. */
export function summarize(runs: RunMetrics[]): Record<keyof RunMetrics, Spread> {
  const [first] = runs;
  if (!first) throw new Error('No runs to summarize');
  const keys = Object.keys(first) as Array<keyof RunMetrics>;
  const spread = (key: keyof RunMetrics): Spread => {
    const values = runs.map((run) => run[key]);
    return { mean: values.reduce((a, b) => a + b, 0) / values.length, min: Math.min(...values), max: Math.max(...values) };
  };
  return Object.fromEntries(keys.map((key) => [key, spread(key)])) as Record<keyof RunMetrics, Spread>;
}
