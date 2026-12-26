import { useEffect, useRef, useState } from 'react';
import type { AgentStatus, JobSummary, WsMessage } from 'shared';
import { WS_URL } from './config';
import { api } from './api';
import { retryWithBackoff } from './retry';
import { localizeResetTime } from './lib/quota';

export interface LogEntry {
  id: number;
  time: string;
  message: string;
  agentType?: string;
  jobId?: string;
  system?: boolean;
}

export type ConnectionState = 'connecting' | 'live' | 'reconnecting' | 'unconfigured';

const MAX_LOGS = 500;
const MAX_JOBS = 20;
let nextLogId = 1;

function extractAgentType(message: string): string | undefined {
  return /^\[(auto-pr|code-review|auto-document)\]/.exec(message)?.[1];
}

/** Error text may name a time; show it in the visitor's timezone. */
function localizeJob(job: JobSummary): JobSummary {
  return job.error ? { ...job, error: localizeResetTime(job.error) } : job;
}

function upsertJob(jobs: JobSummary[], job: JobSummary): JobSummary[] {
  const rest = jobs.filter((j) => j.id !== job.id);
  return [job, ...rest].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, MAX_JOBS);
}

/**
 * Live connection to the API: log lines, agent status and job updates.
 * Reconnects with exponential backoff (the API restarts on every deploy),
 * and re-authenticates as admin when a token is present.
 */
export function useLiveFeed(token: string | null) {
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [status, setStatus] = useState<AgentStatus>('IDLE');
  const [jobs, setJobs] = useState<JobSummary[]>([]);
  /** False until the first snapshot arrives, so the UI can tell "loading" from "no jobs yet". */
  const [jobsLoaded, setJobsLoaded] = useState(false);
  const [connection, setConnection] = useState<ConnectionState>(WS_URL ? 'connecting' : 'unconfigured');
  const [isAdminStream, setIsAdminStream] = useState(false);
  /** Bumped on every (re)connect, so snapshots that may have gone stale are refetched. */
  const [connectCount, setConnectCount] = useState(0);
  const attempt = useRef(0);

  const pushLog = (message: string, extra: Partial<LogEntry> = {}) => {
    setLogs((prev) => {
      const next = [
        ...prev,
        { id: nextLogId++, time: new Date().toLocaleTimeString(), message, agentType: extractAgentType(message), ...extra },
      ];
      return next.length > MAX_LOGS ? next.slice(next.length - MAX_LOGS) : next;
    });
  };

  // Recent activity: a snapshot over HTTP (retried while the API is down, and
  // refetched on every reconnect, since updates sent while disconnected are
  // lost), then live updates over the socket.
  useEffect(() => {
    const controller = new AbortController();
    retryWithBackoff(() => api.jobs(MAX_JOBS), controller.signal)
      .then((res) => {
        setJobs(res.jobs.map(localizeJob));
        setJobsLoaded(true);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [token, connectCount]);

  useEffect(() => {
    if (!WS_URL) return;
    const url = WS_URL;
    let socket: WebSocket | null = null;
    let timer: number | null = null;
    let disposed = false;

    const connect = () => {
      if (disposed) return;
      const ws = new WebSocket(url);
      socket = ws;

      ws.onopen = () => {
        attempt.current = 0;
        setConnection('live');
        setConnectCount((n) => n + 1);
        if (token) ws.send(JSON.stringify({ type: 'auth', token }));
      };

      ws.onmessage = (event) => {
        let msg: WsMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsMessage;
        } catch {
          return;
        }
        switch (msg.type) {
          case 'hello':
            pushLog('Connected to the live event stream.', { system: true });
            setIsAdminStream(false);
            break;
          case 'auth:result':
            setIsAdminStream(msg.data.ok);
            if (msg.data.ok) pushLog('Admin stream enabled: showing all repositories.', { system: true });
            break;
          case 'agent:status':
            setStatus(msg.data.status);
            break;
          case 'log':
            pushLog(localizeResetTime(msg.data), { jobId: msg.jobId });
            break;
          case 'job:update':
            setJobs((prev) => upsertJob(prev, localizeJob(msg.data)));
            break;
        }
      };

      ws.onclose = () => {
        if (disposed) return;
        setConnection('reconnecting');
        const delay = Math.min(30_000, 1_000 * 2 ** attempt.current);
        attempt.current += 1;
        timer = window.setTimeout(connect, delay);
      };

      ws.onerror = () => ws.close();
    };

    connect();
    return () => {
      disposed = true;
      if (timer) window.clearTimeout(timer);
      socket?.close();
    };
  }, [token]);

  return { logs, status, jobs, jobsLoaded, connection, connectCount, isAdminStream, pushLog };
}
