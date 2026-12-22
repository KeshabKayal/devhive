import { ArrowUpRight } from 'lucide-react';
import { useNow } from '../hooks/useNow';
import { formatDuration, formatElapsed } from '../lib/format';
import type { PipelineView, Stage } from '../lib/pipeline';
import { StatusIcon } from './StatusMark';

const STATE_TEXT: Record<Stage['state'], string> = {
  waiting: 'Waiting',
  skipped: 'Skipped',
  queued: 'Queued',
  running: 'Running',
  retrying: 'Retrying',
  done: 'Done',
  failed: 'Failed',
};

function StageCell({ stage, now, track }: { stage: Stage; now: number; track: 'on' | 'off' | null }) {
  const clock =
    stage.state === 'running' && stage.startedAt
      ? formatElapsed(now - new Date(stage.startedAt).getTime())
      : stage.state === 'done' && stage.durationMs !== null
        ? formatDuration(stage.durationMs)
        : null;
  return (
    <li className={`stage s-${stage.state}`} aria-label={`${stage.label}: ${STATE_TEXT[stage.state]}`}>
      <div className="stage-head">
        <span className="stage-mark">
          {stage.state === 'running' ? <span className="stage-dot" aria-hidden="true" /> : <StatusIcon state={stage.state} size={14} />}
        </span>
        <span className="stage-label">{stage.label}</span>
        {/* The track to the next stage: drawn over when work is handed on. */}
        {track && <span className={`track${track === 'on' ? ' on' : ''}`} aria-hidden="true" />}
      </div>
      {/* Keyed by state so a change fades in instead of snapping. */}
      <div className="stage-state" key={stage.state}>
        <span className="stage-state-text">{STATE_TEXT[stage.state]}</span>
        {clock && <span className="stage-clock">{clock}</span>}
      </div>
      <p className="stage-detail">
        {stage.href ? (
          <a href={stage.href} target="_blank" rel="noopener noreferrer">
            {stage.detail}
            <ArrowUpRight size={13} aria-hidden="true" />
            <span className="sr-only"> (opens GitHub)</span>
          </a>
        ) : (
          stage.detail
        )}
      </p>
    </li>
  );
}

export function Pipeline({ view, loading = false }: { view: PipelineView; loading?: boolean }) {
  const running = view.stages.some((s) => s.state === 'running');
  const now = useNow(running);
  return (
    <ol className="pipeline" aria-label="Latest run" aria-busy={loading}>
      {view.stages.map((stage, i) => (
        <StageCell key={stage.key} stage={stage} now={now} track={i < view.connectors.length ? (view.connectors[i] ? 'on' : 'off') : null} />
      ))}
    </ol>
  );
}
