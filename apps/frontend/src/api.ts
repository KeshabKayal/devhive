import type { JobSummary, RunRecording } from 'shared';
import { API_URL } from './config';

const TOKEN_KEY = 'devhive.adminToken';

/** The admin token lives in sessionStorage: it is gone when the tab closes. */
export const adminToken = {
  get: (): string | null => sessionStorage.getItem(TOKEN_KEY),
  set: (token: string) => sessionStorage.setItem(TOKEN_KEY, token),
  clear: () => sessionStorage.removeItem(TOKEN_KEY),
};

export class ApiError extends Error {
  readonly status: number;
  readonly retryAfterSeconds?: number;

  constructor(message: string, status: number, retryAfterSeconds?: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function request<T>(path: string, init: RequestInit & { admin?: boolean } = {}): Promise<T> {
  if (!API_URL) throw new ApiError('API URL is not configured', 0);
  const headers = new Headers(init.headers);
  if (init.body) headers.set('Content-Type', 'application/json');
  const token = adminToken.get();
  if (token && init.admin !== false) headers.set('X-Admin-Token', token);

  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...init, headers });
  } catch {
    throw new ApiError('Cannot reach the DevHive API. It may be waking up; try again in a few seconds.', 0);
  }
  const data = (await res.json().catch(() => ({}))) as { error?: string; retryAfterSeconds?: number };
  if (!res.ok) {
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data.retryAfterSeconds);
  }
  return data as T;
}

export interface PublicConfig {
  demo: {
    enabled: boolean;
    repo: string | null;
    perIpPerHour: number;
    perDay: number;
    /** When the used-up daily AI quota resets; null while there is quota. */
    unavailableUntil?: string | null;
  };
  triggerLabel: string;
}

export interface Repo {
  full_name: string;
  name: string;
  owner: string;
  default_branch: string;
  private: boolean;
}

export interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

export interface WebhookInfo {
  id: number;
  url: string;
  active: boolean;
  events: string[];
}

export const api = {
  config: () => request<PublicConfig>('/api/config'),
  jobs: (limit = 20) => request<{ jobs: JobSummary[] }>(`/api/jobs?limit=${limit}`),
  recording: () => request<{ recording: RunRecording | null }>('/api/demo/recording'),
  runDemo: () => request<{ status: 'enqueued'; jobId: string; repo: string }>('/api/demo/run', { method: 'POST' }),

  // Admin
  checkToken: (token: string) =>
    request<{ admin: true }>('/api/admin/session', { headers: { 'X-Admin-Token': token }, admin: false }),
  user: () => request<GitHubUser>('/api/github/user'),
  repos: () => request<{ repos: Repo[] }>('/api/github/repos'),
  webhooks: (owner: string, repo: string) =>
    request<{ hooks: WebhookInfo[]; target: string | null; connected: boolean }>(
      `/api/github/webhooks/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`,
    ),
  registerWebhook: (owner: string, repo: string) =>
    request<{ success: boolean; alreadyExists?: boolean }>('/api/github/webhooks/register', {
      method: 'POST',
      body: JSON.stringify({ owner, repo }),
    }),
  createIssue: (input: { owner: string; repo: string; title: string; body?: string; labels?: string[] }) =>
    request<{ success: boolean; issue: { number: number; url: string } }>('/api/github/issues/create', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
};
