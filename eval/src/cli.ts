import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { GoogleGenAI } from '@google/genai';
import { DEFAULT_GEMINI_MODEL, DEFAULT_MAX_DIFF_CHARS, DEFAULT_REVIEW_CONTEXT_MAX_TOKENS } from '../../apps/backend/src/config/env.js';
import { errorMessage } from '../../apps/backend/src/logger.js';
import { loadAnswers } from './answers.js';
import { EVAL_DIR, FIXTURES_DIR, loadCase, loadSplits, readTree, SPLITS, type Split } from './cases.js';
import { resultsTable } from './report.js';
import { promptHash, reviewCase, runCases, type ReviewSettings } from './runner.js';
import { SCORER_VERSION, scoreCase, scoreRun, summarize } from './score.js';
import { Pacer, QuotaExhaustedError, type TransportOptions } from './transport.js';

const USAGE = `Usage: npm run eval -- [options]
  --set dev|heldout|all   cases to run (default dev; keep heldout for final comparisons)
  --context on|off        add related code from outside the diff (default off)
  --context-tokens N      budget for it (default: the production default)
  --runs N                passes over the set (default 3)
  --label NAME            name used in the results file (default "run")
  --rpm N                 request starts per minute (default 15)
  --concurrency N         parallel requests (default 4)`;

const EXIT_QUOTA = 75;
const REQUEST_TIMEOUT_MS = 60_000;
const print = (text: string) => process.stdout.write(`${text}\n`);

const git = (...args: string[]) => execFileSync('git', args, { cwd: EVAL_DIR, encoding: 'utf8' }).trim();

function positiveInt(name: string, value: string): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer`);
  return n;
}

function fixturesHash(): string {
  const hash = createHash('sha256');
  const answers = JSON.stringify(loadAnswers());
  for (const [path, content] of readTree(FIXTURES_DIR)) hash.update(`${path}\0${content}\0`);
  return hash.update(answers).update(JSON.stringify(loadSplits())).digest('hex').slice(0, 12);
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      set: { type: 'string', default: 'dev' },
      context: { type: 'string', default: 'off' },
      'context-tokens': { type: 'string', default: String(DEFAULT_REVIEW_CONTEXT_MAX_TOKENS) },
      runs: { type: 'string', default: '3' },
      label: { type: 'string', default: 'run' },
      rpm: { type: 'string', default: '15' },
      concurrency: { type: 'string', default: '4' },
      help: { type: 'boolean', default: false },
    },
  });
  if (values.help) return print(USAGE), 0;
  const sets = values.set === 'all' ? [...SPLITS] : SPLITS.filter((s) => s === values.set);
  if (sets.length === 0) throw new Error(`Unknown set "${values.set}"\n${USAGE}`);
  if (!/^[\w-]+$/.test(values.label)) throw new Error('--label may only contain letters, digits, "-" and "_"');
  if (values.context !== 'on' && values.context !== 'off') throw new Error('--context must be "on" or "off"');
  const runs = positiveInt('runs', values.runs);
  const concurrency = positiveInt('concurrency', values.concurrency);

  const apiKey = process.env.EVAL_GEMINI_API_KEY?.trim();
  if (!apiKey) throw new Error('EVAL_GEMINI_API_KEY is not set. Add it to apps/backend/.env (GEMINI_API_KEY is never used here).');

  const settings: ReviewSettings = {
    model: process.env.EVAL_GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL,
    maxDiffChars: DEFAULT_MAX_DIFF_CHARS,
    contextTokens: values.context === 'on' ? positiveInt('context-tokens', values['context-tokens']) : 0,
  };
  const sdk = new GoogleGenAI({ apiKey });
  const transport: TransportOptions = {
    generate: (request) => sdk.models.generateContent(request),
    cacheDir: join(EVAL_DIR, '.cache'),
    pacer: new Pacer(positiveInt('rpm', values.rpm), sleep),
    sleep,
    timeoutMs: REQUEST_TIMEOUT_MS,
  };

  const provenance = {
    model: settings.model,
    promptHash: await promptHash(settings),
    commit: git('rev-parse', 'HEAD'),
    uncommittedChanges: git('status', '--porcelain', '--', '../apps/backend/src', 'src', 'fixtures', 'answers.json', 'split.json') !== '',
    fixturesHash: fixturesHash(),
    scorerVersion: SCORER_VERSION,
    settings: { maxDiffChars: settings.maxDiffChars, contextTokens: settings.contextTokens },
  };

  for (const set of sets) {
    try {
      await evaluate(set, { runs, concurrency, label: values.label, settings, transport, provenance });
    } catch (err) {
      if (!(err instanceof QuotaExhaustedError)) throw err;
      print(`\nStopped: the Gemini quota is used up (${errorMessage(err.cause).slice(0, 300)}).`);
      print('Finished answers are cached. When the quota resets, resume with:\n');
      print(`  npm run eval -- ${argv.join(' ')}`.trimEnd());
      return EXIT_QUOTA;
    }
  }
  return 0;
}

async function evaluate(
  set: Split,
  o: {
    runs: number;
    concurrency: number;
    label: string;
    settings: ReviewSettings;
    transport: TransportOptions;
    provenance: Record<string, unknown>;
  },
): Promise<void> {
  const cases = loadSplits()[set].map(loadCase);
  print(`${set}: ${cases.length} cases × ${o.runs} runs with ${o.settings.model}, context ${o.settings.contextTokens || 'off'}`);
  const passes = await runCases({
    cases,
    runs: o.runs,
    concurrency: o.concurrency,
    review: (evalCase, run) => reviewCase(evalCase, run, o.settings, o.transport),
    onProgress: (done, total) => {
      if (done % 20 === 0 || done === total) print(`  ${done}/${total}`);
    },
  });

  // Answers are read only now that every review is in.
  const answers = loadAnswers();
  const runs = passes.map((outcomes) => scoreRun(outcomes, answers));
  const summary = summarize(runs);
  const date = new Date().toISOString();
  const file = join(EVAL_DIR, 'results', `${date.slice(0, 16).replace(/[-:]/g, '').replace('T', '-')}-${o.label}-${set}.json`);
  const cases_ = passes.flat().map(({ review, ...outcome }) => ({
    ...outcome,
    ...scoreCase(outcome.findings, answers[outcome.caseId]!),
    summary: review?.summary ?? null,
  }));
  mkdirSync(join(EVAL_DIR, 'results'), { recursive: true });
  writeFileSync(
    file,
    `${JSON.stringify({ date, label: o.label, set, ...o.provenance, runCount: o.runs, summary, runs, cases: cases_ }, null, 2)}\n`,
    { flag: 'wx' },
  );
  print(`\n${resultsTable([{ name: `${o.label} (${set})`, summary }])}\n\nSaved ${file}\n`);
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (err: unknown) => {
    process.stderr.write(`${errorMessage(err)}\n`);
    process.exitCode = 1;
  },
);
