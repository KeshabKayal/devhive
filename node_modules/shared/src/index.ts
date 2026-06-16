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

export interface QueueJob {
  id: string;
  type: JobType;
  payload: WebhookPayload;
  createdAt: string;
  status: 'QUEUED' | 'PROCESSING' | 'DONE' | 'FAILED';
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

export type WsMessageType = 'agent:status' | 'job:created' | 'job:completed' | 'log';

export interface WsMessage {
  type: WsMessageType;
  data: AgentStatusUpdate | QueueJob | string;
}

// ──────────────────────────────────────────────
// Alert System (Discord / Slack)
// ──────────────────────────────────────────────

export type AlertLevel = 'info' | 'success' | 'error';

export interface AlertPayload {
  level: AlertLevel;
  title: string;
  body: string;
  timestamp: string;
}
