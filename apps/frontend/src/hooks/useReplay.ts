import { useEffect, useMemo, useState } from 'react';
import type { RunRecording } from 'shared';
import { buildTimeline, eventsDue, replayView, type Timeline } from '../lib/replay';

interface Playing {
  recordedAt: string;
  hasLogs: boolean;
  timeline: Timeline;
  startedAt: number;
  /** Events shown so far. */
  shown: number;
}

/** Plays a recorded run on a timer. `view` is null when no replay is open. */
export function useReplay() {
  const [playing, setPlaying] = useState<Playing | null>(null);

  useEffect(() => {
    const next = playing?.timeline[playing.shown];
    if (!playing || !next) return;
    const timer = setTimeout(() => {
      // Timers may fire a moment early: always move on by at least one event.
      const shown = Math.max(playing.shown + 1, eventsDue(playing.timeline, Date.now() - playing.startedAt));
      setPlaying({ ...playing, shown });
    }, Math.max(0, playing.startedAt + next.offset - Date.now()));
    return () => clearTimeout(timer);
  }, [playing]);

  const view = useMemo(() => {
    if (!playing) return null;
    return {
      ...replayView(playing.timeline, playing.shown, playing.startedAt),
      recordedAt: playing.recordedAt,
      hasLogs: playing.hasLogs,
      startedAt: playing.startedAt,
      done: playing.shown >= playing.timeline.length,
    };
  }, [playing]);

  const start = (recording: RunRecording) => {
    const timeline = buildTimeline(recording);
    setPlaying({
      recordedAt: recording.recordedAt,
      hasLogs: recording.logs.length > 0,
      timeline,
      startedAt: Date.now(),
      shown: eventsDue(timeline, 0),
    });
  };
  const stop = () => setPlaying(null);

  return { view, start, stop };
}
