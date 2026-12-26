/**
 * A recorded DevHive run, replayed by fixtures/server.mjs.
 *
 * The messages use exactly the shapes and wording the API sends
 * (apps/backend/src/agents.ts, jobs/worker.ts, ws.ts): job:update with a
 * JobSummary, agent:status, and "[agent] …" log lines with model output
 * echoed three spaces in, without blank lines. Timings are typical of a
 * real demo run with Gemini Flash-Lite.
 *
 * Each recording is a list of [msOffset, WsMessage | (ctx) => WsMessage].
 */

export const DEMO_REPO = 'octo/devhive-sandbox';

const GENERATED_CODE = `/**
 * Turn any text into a URL-friendly slug.
 *
 * @example slugify('  Hello, World! ') // 'hello-world'
 * @example slugify('Ünïcödé & spaces') // 'unicode-spaces'
 */
export function slugify(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/[\\u0300-\\u036f]/g, '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** True when \`value\` is already a valid slug. */
export function isSlug(value: string): boolean {
  return SLUG_PATTERN.test(value);
}`;

const REVIEW = `### Summary
Adds \`slugify\` and \`isSlug\` to \`src/utils/slugify.ts\`. The implementation is small, pure and easy to test.
### Findings
- **Low · correctness:** \`normalize('NFKD')\` followed by stripping combining marks handles Latin accents, but characters such as \`ß\` or \`ø\` are dropped rather than transliterated. Worth a note in the JSDoc.
- **Low · tests:** no tests are included. Cover empty input, leading and trailing punctuation, and repeated separators.
- **Nit:** \`SLUG_PATTERN\` is exported but only used by \`isSlug\`. Keep it private unless callers need it.
### Verdict
**Approve with suggestions.** Safe to merge; the findings are follow-ups.`;

const metrics = (promptTokens, completionTokens, llmLatencyMs) => ({
  model: 'gemini-3.5-flash-lite',
  promptTokens,
  completionTokens,
  totalTokens: promptTokens === null ? null : promptTokens + completionTokens,
  costUsd: null,
  llmLatencyMs,
});
const noMetrics = metrics(null, null, null);

/** JobSummary as the API sends it, with times relative to the run's start. */
function summary(ctx, job, over) {
  const at = (ms) => (ms === null || ms === undefined ? null : new Date(ctx.t0 + ms).toISOString());
  return {
    id: job.id,
    type: job.type,
    source: job.source,
    repo: DEMO_REPO,
    targetNumber: job.targetNumber ?? null,
    status: over.status,
    attempts: over.attempts ?? 0,
    error: over.error ?? null,
    resultUrl: over.resultUrl ?? null,
    createdAt: at(job.createdMs),
    startedAt: at(over.startedMs),
    finishedAt: at(over.finishedMs),
    durationMs: over.startedMs !== undefined && over.finishedMs !== undefined ? over.finishedMs - over.startedMs : null,
    metrics: over.metrics ?? noMetrics,
  };
}

const log = (job, text) => ({ type: 'log', data: `[${job.type}] ${text}`, jobId: job.id });
const echo = (job, text) => text.split('\n').filter((l) => l.trim()).map((l) => log(job, `   ${l}`));
const status = (ctx, job, s, message) => ({
  type: 'agent:status',
  data: { agentId: `agent-${job.type}-${job.id.slice(0, 8)}`, jobId: job.id, status: s, message, timestamp: new Date(ctx.now()).toISOString() },
});
const update = (job, over) => (ctx) => ({ type: 'job:update', data: summary(ctx, job, over) });

/** A successful demo: the agent opens PR #14, GitHub reports it, the reviewer reviews it. */
export function successRun(ids) {
  const pr = { id: ids.pr, type: 'auto-pr', source: 'demo', createdMs: 0, targetNumber: 0 };
  const review = { id: ids.review, type: 'code-review', source: 'webhook', createdMs: 6400, targetNumber: 14 };
  const prUrl = `https://github.com/${DEMO_REPO}/pull/14`;
  const branch = `devhive/demo-${ids.pr.slice(0, 8)}`;
  const e = [];
  const at = (ms, ...msgs) => msgs.flat().forEach((m) => e.push([ms, m]));

  at(0, update(pr, { status: 'queued' }));
  at(250, update(pr, { status: 'running', attempts: 1, startedMs: 250 }));
  at(260, (ctx) => status(ctx, pr, 'WORKING', 'Starting job'), log(pr, 'Agent initialized (attempt 1).'));
  at(400, log(pr, 'Analyzing issue: "Add a slugify utility"'));
  at(450, log(pr, 'Calling Gemini to generate code and a PR draft...'));
  at(3900, log(pr, '📁 File: src/utils/slugify.ts'), log(pr, '📝 PR Title: feat(utils): add slugify and isSlug'), echo(pr, GENERATED_CODE));
  at(4300, log(pr, `🔀 Creating branch: ${branch}`));
  at(4700, log(pr, '✅ Branch created.'), log(pr, '📤 Pushing src/utils/slugify.ts...'));
  at(5300, log(pr, `✅ File committed: https://github.com/${DEMO_REPO}/commit/4f9c2e1`), log(pr, '🔃 Opening pull request...'));
  at(5900, log(pr, `🎉 PR created: ${prUrl}`), log(pr, 'Job completed successfully.'), (ctx) => status(ctx, pr, 'SUCCESS', 'Completed job'));
  at(5950, update(pr, { status: 'succeeded', attempts: 1, startedMs: 250, finishedMs: 5950, resultUrl: prUrl, metrics: metrics(812, 431, 3420) }));

  at(6400, update(review, { status: 'queued' }));
  at(6700, update(review, { status: 'running', attempts: 1, startedMs: 6700 }));
  at(6710, (ctx) => status(ctx, review, 'WORKING', 'Starting job'), log(review, 'Agent initialized (attempt 1).'));
  at(6800, log(review, 'Fetching diff for PR #14...'));
  at(7200, log(review, 'Fetched diff (1287 chars).'), log(review, 'Reviewing PR: "feat(utils): add slugify and isSlug"'), log(review, 'Calling Gemini to review the changes...'));
  at(11600, echo(review, REVIEW), log(review, '📝 Posting review to GitHub...'));
  at(12200, log(review, `✅ Posted: ${prUrl}#pullrequestreview-2841907733`), log(review, 'Job completed successfully.'), (ctx) => status(ctx, review, 'SUCCESS', 'Completed job'));
  at(12250, update(review, { status: 'succeeded', attempts: 1, startedMs: 6700, finishedMs: 12250, resultUrl: `${prUrl}#pullrequestreview-2841907733`, metrics: metrics(1904, 356, 4310) }));
  return e;
}

/** Gemini hits its rate limit (attempt 1, retried), then the model is unavailable (final). */
export function failedRun(ids) {
  const pr = { id: ids.pr, type: 'auto-pr', source: 'demo', createdMs: 0, targetNumber: 0 };
  const busy = 'The AI service is busy (rate limit reached). Please try again in a minute.';
  const gone = 'The AI model is unavailable right now. Please try again later.';
  const e = [];
  const at = (ms, ...msgs) => msgs.flat().forEach((m) => e.push([ms, m]));

  at(0, update(pr, { status: 'queued' }));
  at(250, update(pr, { status: 'running', attempts: 1, startedMs: 250 }));
  at(260, (ctx) => status(ctx, pr, 'WORKING', 'Starting job'), log(pr, 'Agent initialized (attempt 1).'));
  at(400, log(pr, 'Analyzing issue: "Add a tiny LRU cache"'), log(pr, 'Calling Gemini to generate code and a PR draft...'));
  at(4100, log(pr, `ERROR: ${busy}`), (ctx) => status(ctx, pr, 'ERROR', busy));
  at(4150, update(pr, { status: 'queued', attempts: 1, startedMs: 250, error: busy, metrics: metrics(0, 0, 3700) }));
  // pg-boss retries after its backoff.
  at(9200, update(pr, { status: 'running', attempts: 2, startedMs: 250 }));
  at(9210, (ctx) => status(ctx, pr, 'WORKING', 'Retrying (attempt 2)'), log(pr, 'Agent initialized (attempt 2).'));
  at(9300, log(pr, 'Analyzing issue: "Add a tiny LRU cache"'), log(pr, 'Calling Gemini to generate code and a PR draft...'));
  at(9800, log(pr, `ERROR: ${gone}`), (ctx) => status(ctx, pr, 'ERROR', gone));
  at(9850, update(pr, { status: 'failed', attempts: 2, startedMs: 250, finishedMs: 9850, error: gone, metrics: metrics(0, 0, 4200) }));
  return e;
}

/** The next midnight Pacific, as the API reports it (apps/backend/src/ai/quota.ts): the first full hour that is 00 there. */
export function quotaResetAt(now = Date.now()) {
  const pacificHour = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: 'numeric', hourCycle: 'h23' });
  let t = (Math.floor(now / 3_600_000) + 1) * 3_600_000;
  while (Number(pacificHour.format(t)) !== 0) t += 3_600_000;
  return new Date(t).toISOString();
}

/** The daily AI quota is used up: one attempt, no retry. */
export function quotaRun(ids, resetAt) {
  const pr = { id: ids.pr, type: 'auto-pr', source: 'demo', createdMs: 0, targetNumber: 0 };
  const used = `Today's free AI limit is used up. Demos work again after ${resetAt}.`;
  return [
    [0, update(pr, { status: 'queued' })],
    [250, update(pr, { status: 'running', attempts: 1, startedMs: 250 })],
    [260, log(pr, 'Agent initialized (attempt 1).')],
    [400, log(pr, 'Analyzing issue: "Add a tiny LRU cache"')],
    [450, log(pr, 'Calling Gemini to generate code and a PR draft...')],
    [900, log(pr, `ERROR: ${used}`)],
    [950, update(pr, { status: 'failed', attempts: 1, startedMs: 250, finishedMs: 950, error: used, metrics: metrics(0, 0, 450) })],
  ];
}

/** GET /api/demo/recording: a successful run from six days ago, as the database would return it. */
export function savedRun() {
  const t0 = Date.now() - 6 * 24 * 3_600_000;
  const jobs = new Map();
  const logs = [];
  for (const [ms, m] of successRun({ pr: '0d3c5f7a-1b2c-4d3e-8f90-a1b2c3d4e5f6', review: '1e4d6a8b-2c3d-4e5f-9a01-b2c3d4e5f607' })) {
    const msg = typeof m === 'function' ? m({ t0, now: () => t0 + ms }) : m;
    if (msg.type === 'job:update') jobs.set(msg.data.id, msg.data);
    if (msg.type === 'log') logs.push({ jobId: msg.jobId, at: new Date(t0 + ms).toISOString(), message: msg.data });
  }
  return { recordedAt: new Date(t0).toISOString(), jobs: [...jobs.values()], logs };
}

/** Older finished jobs for the activity table. */
export function history(now) {
  const ago = (min) => new Date(now - min * 60_000).toISOString();
  const row = (id, type, source, targetNumber, min, durationMs, tokens, resultUrl, status = 'succeeded', error = null) => ({
    id, type, source, repo: DEMO_REPO, targetNumber, status, attempts: 1, error, resultUrl,
    createdAt: ago(min), startedAt: ago(min), finishedAt: ago(min - durationMs / 60_000), durationMs,
    metrics: tokens ? metrics(Math.round(tokens * 0.7), Math.round(tokens * 0.3), Math.round(durationMs * 0.7)) : noMetrics,
  });
  return [
    row('7c1e0d52-1f6b-4b8e-9e0a-3b2f4a1c0d11', 'auto-document', 'webhook', 12, 52, 4810, 1720, `https://github.com/${DEMO_REPO}/pull/12#issuecomment-2549917341`),
    row('6b0d9c41-0e5a-4a7d-8d9f-2a1e39b0cf10', 'code-review', 'webhook', 12, 75, 6120, 2410, `https://github.com/${DEMO_REPO}/pull/12#pullrequestreview-2840011245`),
    row('5a9c8b30-fd49-4969-9c8e-19d028af9e0f', 'auto-pr', 'webhook', 11, 81, 7340, 1330, `https://github.com/${DEMO_REPO}/pull/12`),
    row('4f8b7a2f-ec38-4858-8b7d-08cf179e8dfe', 'auto-pr', 'demo', 0, 190, 2950, 0, null, 'failed', 'path guard rejected "package.json": manifests are not writable'),
  ];
}
