import { ArrowUpRight } from 'lucide-react';
import type { JobSummary } from 'shared';
import { useNow } from '../hooks/useNow';
import { formatDuration, formatElapsed, formatTokens, timeAgo } from '../lib/format';
import { RETRYING_TEXT } from '../lib/pipeline';
import { AGENTS, displayStatus, targetOf } from './agents';
import { StatusBadge } from './StatusMark';

function linkLabel(job: JobSummary): string {
  if (!job.resultUrl) return '';
  if (job.type === 'auto-pr') return 'Pull request';
  return job.type === 'code-review' ? 'Review' : 'Comment';
}

export function ActivityTable({ jobs, loaded }: { jobs: JobSummary[]; loaded: boolean }) {
  const anyRunning = jobs.some((j) => j.status === 'running');
  const now = useNow(true, anyRunning ? 1000 : 30_000);

  if (!loaded) {
    return (
      <div className="empty" aria-busy="true">
        <p className="muted">Loading recent activity…</p>
      </div>
    );
  }
  if (jobs.length === 0) {
    return (
      <div className="empty">
        <p className="empty-title">No jobs yet</p>
        <p className="muted">Every agent run is listed here with its duration, token use and a link to what it wrote.</p>
      </div>
    );
  }

  return (
    <table className="activity">
      <thead>
        <tr>
          <th scope="col">Agent</th>
          <th scope="col">Target</th>
          <th scope="col">Status</th>
          <th scope="col" className="num">Duration</th>
          <th scope="col" className="num">Tokens</th>
          <th scope="col" className="link-col">
            <span className="sr-only">Link</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {jobs.map((job) => {
          const agent = AGENTS[job.type];
          const Icon = agent.icon;
          const target = targetOf(job);
          const status = displayStatus(job);
          const duration =
            job.status === 'running' && job.startedAt ? formatElapsed(now - new Date(job.startedAt).getTime()) : formatDuration(job.durationMs);
          return (
            <tr key={job.id}>
              <td className="c-agent">
                <Icon size={15} aria-hidden="true" />
                <span>{agent.label}</span>
              </td>
              <td className="c-target">
                <span className="target-ref">
                  {target.repo && <span className="muted">{target.repo} </span>}
                  {target.ref}
                </span>
                <span className="when">
                  {timeAgo(job.createdAt, now)}
                  {job.source === 'demo' && ' · demo'}
                  {job.attempts > 1 && ` · attempt ${job.attempts}`}
                </span>
              </td>
              <td className="c-status">
                <StatusBadge status={status} />
                {status === 'retrying' && <span className="sr-only">{RETRYING_TEXT}</span>}
                {status === 'failed' && job.error && (
                  <span className="row-error" title={job.error}>
                    {job.error}
                  </span>
                )}
              </td>
              <td className="num c-duration">
                <span className="cell-label">Duration</span>
                {duration}
              </td>
              <td className="num c-tokens">
                <span className="cell-label">Tokens</span>
                {formatTokens(job.metrics.totalTokens || null)}
              </td>
              <td className="c-link">
                {job.resultUrl && (
                  <a href={job.resultUrl} target="_blank" rel="noopener noreferrer">
                    {linkLabel(job)}
                    <ArrowUpRight size={13} aria-hidden="true" />
                  </a>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
