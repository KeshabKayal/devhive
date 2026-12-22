import { describe, expect, it } from 'vitest';
import type { LogEntry } from '../useLiveFeed';
// The backend's agent code, as text: the messages below are checked against it.
import agentsSource from '../../../backend/src/agents.ts?raw';
import { describeStep, errorOutcome, groupLogs, languageFor, splitLine, stripSymbols } from './logModel';

let id = 0;
const line = (message: string, jobId?: string): LogEntry => ({ id: ++id, time: '12:00:00', message, jobId });

// Lines exactly as apps/backend/src/agents.ts sends them.
const autoPr = (jobId: string) => [
  line('[auto-pr] Agent initialized (attempt 1).', jobId),
  line('[auto-pr] Analyzing issue: "Add a slugify utility"', jobId),
  line('[auto-pr] Calling Gemini to generate code and a PR draft...', jobId),
  line('[auto-pr] 📁 File: src/utils/slugify.ts', jobId),
  line('[auto-pr] 📝 PR Title: feat: add slugify', jobId),
  line('[auto-pr]    export function slugify(text: string): string {', jobId),
  line('[auto-pr]      return text.trim();', jobId),
  line('[auto-pr]    }', jobId),
  line('[auto-pr]    … 4 more lines', jobId),
  line('[auto-pr] ✅ File committed: https://github.com/o/r/commit/abc', jobId),
  line('[auto-pr] 🎉 PR created: https://github.com/o/r/pull/14', jobId),
  line('[auto-pr] Job completed successfully.', jobId),
];

describe('groupLogs', () => {
  it('rebuilds the generated file, keeping indentation, plus links and title', () => {
    const { groups, system } = groupLogs([line('Connected to the live event stream.'), ...autoPr('j1')]);
    expect(system).toHaveLength(1);
    expect(groups).toHaveLength(1);
    const [attempt] = groups[0].attempts;
    expect(groups[0].type).toBe('auto-pr');
    expect(attempt).toMatchObject({
      attempt: 1,
      title: 'Add a slugify utility',
      file: 'src/utils/slugify.ts',
      prTitle: 'feat: add slugify',
      omittedLines: 4,
      error: null,
      step: 'Job completed successfully.',
    });
    expect(attempt.code).toEqual(['export function slugify(text: string): string {', '  return text.trim();', '}']);
    expect(attempt.links).toEqual([
      { label: 'Commit', url: 'https://github.com/o/r/commit/abc' },
      { label: 'Pull request', url: 'https://github.com/o/r/pull/14' },
    ]);
    expect(groups[0].lines).toHaveLength(12);
  });

  it('collects review Markdown and the posted link', () => {
    const { groups } = groupLogs([
      line('[code-review] Agent initialized (attempt 1).', 'r1'),
      line('[code-review] Reviewing PR: "feat: add slugify"', 'r1'),
      line('[code-review]    **Assessment:** looks good.', 'r1'),
      line('[code-review]    - Handle empty input', 'r1'),
      line('[code-review] 📝 Posting review to GitHub...', 'r1'),
      line('[code-review] ✅ Posted: https://github.com/o/r/pull/14#pullrequestreview-1', 'r1'),
    ]);
    const [a] = groups[0].attempts;
    expect(a.title).toBe('feat: add slugify');
    expect(a.markdown).toEqual(['**Assessment:** looks good.', '- Handle empty input']);
    expect(a.code).toEqual([]);
    expect(a.links).toEqual([{ label: 'Review', url: 'https://github.com/o/r/pull/14#pullrequestreview-1' }]);
  });

  it('starts a new attempt on retry and keeps each attempt’s error', () => {
    const { groups } = groupLogs([
      line('[auto-pr] Agent initialized (attempt 1).', 'j2'),
      line('[auto-pr] ERROR: The AI service is busy (rate limit reached). Please try again in a minute.', 'j2'),
      line('[auto-pr] Agent initialized (attempt 2).', 'j2'),
      line('[auto-pr] Calling Gemini to generate code and a PR draft...', 'j2'),
    ]);
    expect(groups[0].attempts.map((a) => a.attempt)).toEqual([1, 2]);
    expect(groups[0].attempts[0].error).toMatch(/rate limit/);
    expect(groups[0].attempts[1]).toMatchObject({ error: null, step: 'Calling Gemini to generate code and a PR draft…' });
  });

  it('orders groups by their latest line and records path-guard refusals', () => {
    const { groups } = groupLogs([
      line('[auto-pr] Agent initialized (attempt 1).', 'old'),
      line('[code-review] Agent initialized (attempt 1).', 'new'),
      line('[auto-pr] 🛡️ Refused to write "package.json": path not allowed', 'old'),
      line('[code-review] Fetching diff for PR #3...', 'new'),
    ]);
    expect(groups.map((g) => g.jobId)).toEqual(['new', 'old']);
    expect(groups[1].attempts[0].refused).toBe('package.json: path not allowed');
  });
});

describe('errorOutcome', () => {
  it('calls an error temporary when the job will run again', () => {
    expect(errorOutcome('queued', 1, 1)).toBe('temporary');
    expect(errorOutcome('running', 1, 2)).toBe('temporary');
    expect(errorOutcome('failed', 1, 2)).toBe('temporary');
  });
  it('calls it final only when the job failed for good', () => {
    expect(errorOutcome('failed', 2, 2)).toBe('final');
    expect(errorOutcome('running', 2, 2)).toBe('pending');
    expect(errorOutcome(undefined, 1, 1)).toBe('pending');
  });
});

describe('helpers', () => {
  it('splits the agent prefix and strips leading emoji', () => {
    expect(splitLine('[auto-document] 📄 Posting documentation to GitHub...')).toEqual({
      type: 'auto-document',
      body: '📄 Posting documentation to GitHub...',
    });
    expect(splitLine('Connected.')).toEqual({ type: null, body: 'Connected.' });
    expect(stripSymbols('🛡️ Refused')).toBe('Refused');
    expect(stripSymbols('⚠️ GITHUB_TOKEN not configured')).toBe('GITHUB_TOKEN not configured');
    expect(stripSymbols('Plain text')).toBe('Plain text');
  });
  it('highlights only JS/TS files', () => {
    expect(languageFor('src/a.ts')).toBe('typescript');
    expect(languageFor('src/a.mjs')).toBe('typescript');
    expect(languageFor('README.md')).toBe('plain');
    expect(languageFor(null)).toBe('plain');
  });
});

describe('describeStep', () => {
  it('gives every progress message the agents send a short activity', () => {
    const src = agentsSource;
    // Progress lines: sendLog('…') / sendLog(`…`), minus echoes, errors, warnings and status-only lines.
    const messages = [...src.matchAll(/sendLog\((?:isReview \? )?(['`])(.+?)\1/g)]
      .map((m) => stripSymbols(m[2].replace(/\$\{[^}]+\}/g, 'x')))
      .filter((m) => !/^ {3}|^ERROR|^GITHUB_TOKEN|^Agent initialized/.test(m))
      // `${isReview ? 'Reviewing' : 'Documenting merged'} PR: …` starts with a substitution.
      .flatMap((m) => (m.startsWith('x PR: ') ? ['Reviewing PR: "x"', 'Documenting merged PR: "x"'] : [m]));
    expect(messages.length).toBeGreaterThan(15);
    for (const m of messages) expect([m, describeStep(m, 'code-review')]).not.toContain(null);
  });

  it('tracks the latest activity of an attempt', () => {
    const lines = autoPr('job-act').slice(0, 3);
    expect(groupLogs(lines).groups[0].attempts[0].activity).toBe('Calling Gemini');
    const done = groupLogs(autoPr('job-act2')).groups[0].attempts[0];
    expect(done.activity).toBe('Finishing');
  });
});
