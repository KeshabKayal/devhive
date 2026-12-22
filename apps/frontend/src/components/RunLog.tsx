import { lazy, Suspense, useState } from 'react';
import { ArrowUpRight, ChevronRight, RotateCw, ShieldAlert, TriangleAlert } from 'lucide-react';
import type { JobSummary, JobType } from 'shared';
import { useNow } from '../hooks/useNow';
import { formatDuration, formatElapsed } from '../lib/format';
import { errorOutcome, stripSymbols, splitLine, type AttemptView, type JobLogGroup } from '../lib/logModel';
import { RETRYING_TEXT } from '../lib/pipeline';
import type { LogEntry } from '../useLiveFeed';
import { AGENTS, displayStatus, targetOf } from './agents';
import { CodeBlock } from './CodeBlock';
import { StatusBadge } from './StatusMark';

// marked + DOMPurify load only when the first review arrives.
const Markdown = lazy(() => import('./Markdown'));

export type LogFilter = 'all' | JobType;

/** Turns URLs into links; React escapes the rest. */
function Linkified({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/\S+)/g).map((part, i) =>
        /^https?:\/\//.test(part) ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </>
  );
}

function ErrorNote({ attempt, job, latest }: { attempt: AttemptView; job: JobSummary | undefined; latest: number }) {
  if (!attempt.error) return null;
  const outcome = errorOutcome(job?.status, attempt.attempt, latest);
  if (outcome === 'temporary') {
    return (
      <p className="note note-warn">
        <RotateCw size={14} aria-hidden="true" />
        <span>
          <strong>{RETRYING_TEXT}.</strong> <span className="muted">{attempt.error}</span>
        </span>
      </p>
    );
  }
  return (
    <p className={`note ${outcome === 'final' ? 'note-bad' : ''}`}>
      <TriangleAlert size={14} aria-hidden="true" />
      <span>
        {outcome === 'final' && <strong>Failed. </strong>}
        {attempt.error}
      </span>
    </p>
  );
}

function AttemptBody({ group, attempt, job, live }: { group: JobLogGroup; attempt: AttemptView; job: JobSummary | undefined; live: boolean }) {
  const latest = group.attempts[group.attempts.length - 1]?.attempt ?? 1;
  const running = job?.status === 'running' && attempt.attempt === latest && !attempt.error;
  return (
    <div className="attempt">
      {group.attempts.length > 1 && <p className="attempt-label">Attempt {attempt.attempt}</p>}
      {attempt.prTitle && (
        <p className="run-sub">
          <span className="muted">PR title</span> {attempt.prTitle}
        </p>
      )}
      {attempt.code.length > 0 && <CodeBlock file={attempt.file} lines={attempt.code} omitted={attempt.omittedLines} reveal={live} />}
      {attempt.markdown.length > 0 && (
        <div className="review">
          <Suspense fallback={<pre className="review-fallback">{attempt.markdown.join('\n')}</pre>}>
            <Markdown text={attempt.markdown.join('\n')} />
          </Suspense>
          {attempt.omittedLines > 0 && <p className="muted small">{attempt.omittedLines} more lines on GitHub.</p>}
        </div>
      )}
      {attempt.refused && (
        <p className="note note-bad">
          <ShieldAlert size={14} aria-hidden="true" />
          <span>
            <strong>Write refused by the path guard.</strong> {attempt.refused}
          </span>
        </p>
      )}
      <ErrorNote attempt={attempt} job={job} latest={latest} />
      {running && attempt.step && (
        <p className="step" aria-live="polite">
          {attempt.step}
        </p>
      )}
      {attempt.links.length > 0 && (
        <ul className="links">
          {attempt.links.map((l) => (
            <li key={l.url}>
              <a href={l.url} target="_blank" rel="noopener noreferrer">
                {l.label}
                <ArrowUpRight size={13} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function RunGroup({ group, job, defaultOpen, live }: { group: JobLogGroup; job: JobSummary | undefined; defaultOpen: boolean; live: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const running = job?.status === 'running';
  const now = useNow(running);
  const type = group.type ?? job?.type ?? 'auto-pr';
  const agent = AGENTS[type];
  const Icon = agent.icon;
  const target = job ? targetOf(job) : null;
  const clock = running && job?.startedAt ? formatElapsed(now - new Date(job.startedAt).getTime()) : job ? formatDuration(job.durationMs) : null;
  const panelId = `run-${group.jobId}`;
  const title = [...group.attempts].reverse().find((a) => a.title)?.title ?? null;

  return (
    <article className="run">
      <h3 className="run-head">
        <button type="button" className="run-toggle" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(!open)}>
          <ChevronRight size={16} className="chev" aria-hidden="true" />
          <Icon size={16} aria-hidden="true" />
          <span className="run-name">
            <span className="run-agent">{agent.label}</span>
            {target && (
              <span className="run-target">
                {target.repo ?? ''}
                {target.repo && target.ref ? ' ' : ''}
                {target.ref}
              </span>
            )}
          </span>
          <span className="run-side">
            {clock && clock !== '—' && <span className="run-clock">{clock}</span>}
            {job && <StatusBadge status={displayStatus(job)} />}
          </span>
        </button>
      </h3>
      {open && (
        <div className="run-body" id={panelId}>
          {title && <p className="run-title">{title}</p>}
          {group.attempts.map((a) => (
            <AttemptBody key={a.attempt} group={group} attempt={a} job={job} live={live} />
          ))}
          <details className="raw">
            <summary>
              Raw log <span className="muted">({group.lines.length} lines)</span>
            </summary>
            <ol className="raw-lines">
              {group.lines.map((l) => (
                <li key={l.id}>
                  <time>{l.time}</time>
                  <span>
                    <Linkified text={rawText(l)} />
                  </span>
                </li>
              ))}
            </ol>
          </details>
        </div>
      )}
    </article>
  );
}

function rawText(entry: LogEntry): string {
  const { body } = splitLine(entry.message);
  return body.startsWith('   ') ? body : stripSymbols(body);
}

export function RunLog({
  groups,
  jobsById,
  filter,
}: {
  groups: JobLogGroup[];
  jobsById: Map<string, JobSummary>;
  filter: LogFilter;
}) {
  const shown = filter === 'all' ? groups : groups.filter((g) => (g.type ?? jobsById.get(g.jobId)?.type) === filter);
  if (shown.length === 0) {
    return (
      <div className="empty">
        <p className="empty-title">{groups.length === 0 ? 'No runs on this page yet' : 'No runs for this agent yet'}</p>
        <p className="muted">
          Runs appear here as they happen, grouped by job: the generated code, the review, and the raw log.
        </p>
      </div>
    );
  }
  return (
    <div className="runs">
      {shown.map((g, i) => (
        <RunGroup key={g.jobId} group={g} job={jobsById.get(g.jobId)} defaultOpen={i < 2} live />
      ))}
    </div>
  );
}
