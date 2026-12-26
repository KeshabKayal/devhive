// ──────────────────────────────────────────────
// GitHub Webhook Payloads
// ──────────────────────────────────────────────

export interface GitHubRepository {
  name: string;
  full_name: string;
  clone_url: string;
  default_branch: string;
}

export interface GitHubUser {
  login: string;
  id: number;
}

export interface GitHubIssue {
  number: number;
  title: string;
  body: string | null;
  labels: Array<{ name: string }>;
  assignees: GitHubUser[];
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  body: string | null;
  head: { ref: string; sha: string };
  base: { ref: string };
  merged: boolean;
  diff_url: string;
}

export interface WebhookPayload {
  action: string;
  repository: GitHubRepository;
  sender: GitHubUser;
  issue?: GitHubIssue;
  pull_request?: GitHubPullRequest;
}

// ──────────────────────────────────────────────
// Task Queue
// ──────────────────────────────────────────────

export type JobType = 'auto-pr' | 'code-review' | 'auto-document';

/** Lifecycle of a job as stored in Postgres (devhive.jobs). */
export type JobStatus = 'queued' | 'running' | 'succeeded' | 'failed';

/** What started the job. */
export type JobSource = 'webhook' | 'demo' | 'admin';

/** The input an agent works on. */
export interface QueueJob {
  id: string;
  type: JobType;
  source: JobSource;
  payload: WebhookPayload;
  createdAt: string;
  /** 1-based attempt number (retries increment it). */
  attempt: number;
}

/** Per-job LLM usage. Filled in by the worker; null until the job has called the model. */
export interface JobMetrics {
  model: string | null;
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  costUsd: number | null;
  llmLatencyMs: number | null;
}

/** Public view of a job, safe to show on the dashboard. */
export interface JobSummary {
  id: string;
  type: JobType;
  source: JobSource;
  /** null when the job belongs to a repository that is hidden from public viewers. */
  repo: string | null;
  targetNumber: number | null;
  status: JobStatus;
  attempts: number;
  error: string | null;
  resultUrl: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
  metrics: JobMetrics;
}

/** A finished demo run, saved in the database, for the dashboard to replay. */
export interface RunRecording {
  /** When the run started. */
  recordedAt: string;
  /** Its jobs in order, in their final state. */
  jobs: JobSummary[];
  /** The live log as it was sent. Empty for runs from before logs were saved. */
  logs: Array<{ jobId: string; at: string; message: string }>;
}

// ──────────────────────────────────────────────
// Agent Status
// ──────────────────────────────────────────────

export type AgentStatus = 'IDLE' | 'WORKING' | 'ERROR' | 'SUCCESS';

export interface AgentStatusUpdate {
  agentId: string;
  jobId: string;
  status: AgentStatus;
  message: string;
  timestamp: string;
}

// ──────────────────────────────────────────────
// WebSocket Protocol
// ──────────────────────────────────────────────

/** Server → client. */
export type WsMessage =
  | { type: 'hello'; data: { admin: boolean; demoRepo: string | null } }
  | { type: 'auth:result'; data: { ok: boolean } }
  | { type: 'log'; data: string; jobId?: string }
  | { type: 'agent:status'; data: AgentStatusUpdate }
  | { type: 'job:update'; data: JobSummary };

export type WsMessageType = WsMessage['type'];

/** Client → server. The admin token is sent as a message, never in the URL (URLs end up in logs). */
export type WsClientMessage = { type: 'auth'; token: string } | { type: 'ping' };


