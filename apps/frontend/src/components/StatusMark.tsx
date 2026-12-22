import { Check, Circle, CircleDashed, CircleDot, RotateCw, X, Minus } from 'lucide-react';
import type { StageState } from '../lib/pipeline';
import { STATUS_LABEL, type DisplayStatus } from './agents';

const ICONS = {
  waiting: Circle,
  skipped: Minus,
  queued: CircleDashed,
  running: CircleDot,
  retrying: RotateCw,
  done: Check,
  failed: X,
} as const;

/** The status glyph used everywhere: same shape for the same state. */
export function StatusIcon({ state, size = 16 }: { state: StageState | DisplayStatus; size?: number }) {
  const Icon = ICONS[state];
  return <Icon className={`status-icon s-${state}`} size={size} strokeWidth={2} aria-hidden="true" />;
}

export function StatusBadge({ status }: { status: DisplayStatus }) {
  return (
    <span className={`badge s-${status}`}>
      <StatusIcon state={status} size={13} />
      {STATUS_LABEL[status]}
    </span>
  );
}
