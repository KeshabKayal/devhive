import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { JobSummary, JobType } from 'shared';
import './index.css';
import { api, adminToken, ApiError, type GitHubUser, type Repo, type WebhookInfo } from './api';
import { CONFIG_ERROR } from './config';
import { useRetryingLoad } from './retry';
import { useLiveFeed } from './useLiveFeed';

type FilterType = 'all' | JobType;

const AGENTS: Record<JobType, { icon: string; label: string; trigger: string }> = {
  'auto-pr': { icon: '🤖', label: 'Auto-PR Engineer', trigger: 'Issue labelled' },
  'code-review': { icon: '🔍', label: 'Code Reviewer', trigger: 'PR opened / pushed' },
  'auto-document': { icon: '📄', label: 'Auto-Documenter', trigger: 'PR merged' },
};

/** Turn URLs in log messages into clickable links (text is rendered by React, so it is escaped). */
function linkify(text: string): ReactNode[] {
  return text.split(/(https?:\/\/[^\s]+)/g).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="log-link">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

function timeAgo(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86_400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86_400)}d ago`;
}

function formatDuration(ms: number | null): string {
  if (ms === null) return '';
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function JobRow({ job }: { job: JobSummary }) {
  const agent = AGENTS[job.type];
  const target = job.repo ? `${job.repo}${job.targetNumber ? `#${job.targetNumber}` : ''}` : 'private repository';
  return (
    <li className="job-row">
      <span className="job-icon" title={agent.label}>{agent.icon}</span>
      <div className="job-main">
        <div className="job-title">
          {agent.label}
          {job.source === 'demo' && <span className="tag">demo</span>}
        </div>
        <div className="job-meta">
          {target} · {timeAgo(job.createdAt)}
          {job.durationMs !== null && ` · ${formatDuration(job.durationMs)}`}
          {job.metrics.totalTokens !== null && ` · ${job.metrics.totalTokens.toLocaleString()} tokens`}
          {job.attempts > 1 && ` · attempt ${job.attempts}`}
        </div>
        {job.error && <div className="job-error">{job.error}</div>}
      </div>
      <div className="job-side">
        <span className={`pill pill-${job.status}`}>{job.status}</span>
        {job.resultUrl && (
          <a className="job-link" href={job.resultUrl} target="_blank" rel="noopener noreferrer">
            View →
          </a>
        )}
      </div>
    </li>
  );
}

const loadConfig = () => api.config();

function App() {
  const [token, setToken] = useState<string | null>(() => adminToken.get());
  const isAdmin = token !== null;
  const { logs, status, jobs, connection, connectCount, isAdminStream, pushLog } = useLiveFeed(token);
  const logsEndRef = useRef<HTMLDivElement>(null);

  // Retried until the API answers, and refetched on every WebSocket (re)connect.
  const { data: config, slow: configSlow, error: configError } = useRetryingLoad(loadConfig, connectCount, !CONFIG_ERROR);
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoNotice, setDemoNotice] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const [logFilter, setLogFilter] = useState<FilterType>('all');

  // Admin: unlock modal
  const [showUnlock, setShowUnlock] = useState(false);
  const [tokenInput, setTokenInput] = useState('');
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Admin: GitHub state
  const [user, setUser] = useState<GitHubUser | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<Repo | null>(null);
  const [repoSearch, setRepoSearch] = useState('');
  const [repoDropdownOpen, setRepoDropdownOpen] = useState(false);
  const [webhooks, setWebhooks] = useState<{ hooks: WebhookInfo[]; connected: boolean } | null>(null);
  const [webhookLoading, setWebhookLoading] = useState(false);

  // Admin: new issue modal
  const [showNewIssue, setShowNewIssue] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueBody, setIssueBody] = useState('');
  const [issueLabels, setIssueLabels] = useState<string[]>([]);
  const [labelInput, setLabelInput] = useState('');
  const [issueSubmitting, setIssueSubmitting] = useState(false);
  const [issueSuccess, setIssueSuccess] = useState<{ number: number; url: string } | null>(null);

  const triggerLabel = config?.triggerLabel ?? 'devhive';

  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }, [logs]);

  // Load admin data once unlocked. State is only set after requests resolve.
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    Promise.all([api.user().catch(() => null), api.repos().catch(() => ({ repos: [] as Repo[] }))]).then(([u, r]) => {
      if (cancelled) return;
      setUser(u);
      setRepos(r.repos);
    });
    return () => {
      cancelled = true;
    };
  }, [token]);

  // ── Actions ────────────────────────────────────

  const runDemo = async () => {
    setDemoBusy(true);
    setDemoNotice(null);
    try {
      const res = await api.runDemo();
      setDemoNotice({ kind: 'ok', text: `Demo started on ${res.repo}. Watch the live log: a PR will appear, then get reviewed.` });
    } catch (err) {
      const e = err as ApiError;
      const wait = e.retryAfterSeconds ? ` Try again in ~${Math.ceil(e.retryAfterSeconds / 60)} min.` : '';
      setDemoNotice({ kind: 'err', text: `${e.message}${wait}` });
    } finally {
      setDemoBusy(false);
    }
  };

  const unlock = async () => {
    const candidate = tokenInput.trim();
    if (!candidate) return;
    setUnlockError(null);
    try {
      await api.checkToken(candidate);
      adminToken.set(candidate);
      setToken(candidate);
      setTokenInput('');
      setShowUnlock(false);
    } catch (err) {
      setUnlockError((err as ApiError).status === 401 ? 'That token is not valid.' : (err as Error).message);
    }
  };

  const lock = () => {
    adminToken.clear();
    setToken(null);
    setUser(null);
    setRepos([]);
    setSelectedRepo(null);
    setWebhooks(null);
  };

  const selectRepo = async (r: Repo) => {
    setSelectedRepo(r);
    setRepoDropdownOpen(false);
    setRepoSearch('');
    setWebhookLoading(true);
    try {
      const res = await api.webhooks(r.owner, r.name);
      setWebhooks({ hooks: res.hooks, connected: res.connected });
    } catch (err) {
      setWebhooks(null);
      pushLog(`❌ Could not load webhooks: ${(err as Error).message}`, { system: true });
    } finally {
      setWebhookLoading(false);
    }
  };

  const connectWebhook = async () => {
    if (!selectedRepo) return;
    setWebhookLoading(true);
    try {
      const res = await api.registerWebhook(selectedRepo.owner, selectedRepo.name);
      pushLog(`✅ Webhook ${res.alreadyExists ? 'already existed' : 'registered'} on ${selectedRepo.full_name}`, { system: true });
      await selectRepo(selectedRepo);
    } catch (err) {
      pushLog(`❌ Failed to register webhook: ${(err as Error).message}`, { system: true });
      setWebhookLoading(false);
    }
  };

  const openNewIssue = () => {
    setIssueSuccess(null);
    setIssueLabels((prev) => (prev.includes(triggerLabel) ? prev : [triggerLabel, ...prev]));
    setShowNewIssue(true);
  };

  const toggleLabel = (label: string) =>
    setIssueLabels((prev) => (prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label]));

  const addLabel = () => {
    const trimmed = labelInput.trim();
    if (trimmed && !issueLabels.includes(trimmed)) setIssueLabels((prev) => [...prev, trimmed]);
    setLabelInput('');
  };

  const createIssue = async () => {
    if (!selectedRepo || !issueTitle.trim()) return;
    setIssueSubmitting(true);
    setIssueSuccess(null);
    try {
      const res = await api.createIssue({
        owner: selectedRepo.owner,
        repo: selectedRepo.name,
        title: issueTitle.trim(),
        body: issueBody.trim() || undefined,
        labels: issueLabels.length > 0 ? issueLabels : undefined,
      });
      setIssueSuccess(res.issue);
      pushLog(`✅ Issue #${res.issue.number} created on ${selectedRepo.full_name}: ${res.issue.url}`, { system: true });
      setTimeout(() => {
        setIssueTitle('');
        setIssueBody('');
        setIssueLabels([]);
        setIssueSuccess(null);
        setShowNewIssue(false);
      }, 2500);
    } catch (err) {
      pushLog(`❌ Failed to create issue: ${(err as Error).message}`, { system: true });
    } finally {
      setIssueSubmitting(false);
    }
  };

  // ── Derived ───────────────────────────────────

  const filteredRepos = repos.filter((r) => r.full_name.toLowerCase().includes(repoSearch.toLowerCase()));
  const filteredLogs = logFilter === 'all' ? logs : logs.filter((l) => l.agentType === logFilter || l.system);
  const statusColor =
    status === 'ERROR' ? 'var(--status-error)'
    : status === 'WORKING' ? 'var(--status-working)'
    : status === 'SUCCESS' ? 'var(--status-success)'
    : 'var(--status-idle)';
  const demo = config?.demo;

  // ── Render ────────────────────────────────────

  return (
    <div className="app-container">
      <header className="app-header">
        <div className="header-content">
          <div className="header-left">
            <div className="logo-icon">⚡</div>
            <div>
              <h1 className="app-title">DevHive</h1>
              <p className="app-subtitle">Autonomous SDLC agents for GitHub</p>
            </div>
          </div>
          <div className="header-right">
            <span className={`conn conn-${connection}`} title="Live event stream">
              <span className="conn-dot" />
              {connection === 'live' ? 'Live' : connection === 'unconfigured' ? 'Offline' : 'Connecting…'}
            </span>
            {isAdmin && user && (
              <div className="user-badge">
                <img src={user.avatar_url} alt="" className="avatar" />
                <span>{user.login}</span>
              </div>
            )}
            {isAdmin ? (
              <button className="btn btn-ghost" onClick={lock} id="lock-btn" title="Leave admin mode">
                🔓 Admin{isAdminStream ? '' : '…'}
              </button>
            ) : (
              <button className="btn btn-ghost" onClick={() => setShowUnlock(true)} id="unlock-btn" title="Admin sign-in">
                🔒
              </button>
            )}
          </div>
        </div>
      </header>

      <main className="main-content">
        {CONFIG_ERROR && <div className="banner banner-err">⚠️ {CONFIG_ERROR} The dashboard cannot reach the API.</div>}

        {/* Pitch + demo */}
        <section className="hero">
          <div className="hero-text">
            <h2 className="hero-title">Three AI agents that work your GitHub repo while you sleep.</h2>
            <p className="hero-sub">
              Label an issue <code>{triggerLabel}</code> and DevHive opens a pull request. Every PR gets an AI code review,
              and every merge gets a changelog entry. Webhooks are verified and queued durably in Postgres, and progress
              streams here in real time.
            </p>
            <div className="agent-chips">
              {(Object.keys(AGENTS) as JobType[]).map((t) => (
                <span key={t} className="agent-chip">
                  {AGENTS[t].icon} {AGENTS[t].label}
                  <small>{AGENTS[t].trigger}</small>
                </span>
              ))}
            </div>
          </div>
          <div className="hero-demo">
            {demo?.enabled ? (
              <>
                <button className="btn btn-primary btn-lg" onClick={runDemo} disabled={demoBusy} id="run-demo-btn">
                  {demoBusy ? <><span className="spinner" /> Starting…</> : '▶ Run live demo'}
                </button>
                <p className="hero-note">
                  Opens a real PR on{' '}
                  <a href={`https://github.com/${demo.repo}/pulls`} target="_blank" rel="noopener noreferrer">
                    {demo.repo}
                  </a>
                  , which then gets an AI review. Limited to {demo.perIpPerHour} runs/hour per visitor.
                </p>
              </>
            ) : (
              <p className="hero-note">
                {config
                  ? 'The live demo is not enabled on this deployment.'
                  : configError
                    ? `Could not load the demo settings: ${configError}`
                    : configSlow
                      ? 'The API is waking up, retrying…'
                      : CONFIG_ERROR
                        ? 'The demo is unavailable on this build.'
                        : 'Loading…'}
              </p>
            )}
            {demoNotice && <div className={`notice notice-${demoNotice.kind}`}>{demoNotice.text}</div>}
          </div>
        </section>

        {/* Admin toolbar */}
        {isAdmin && (
          <div className="controls-bar">
            <div className="repo-selector-wrapper">
              <div className="repo-selector" onClick={() => setRepoDropdownOpen(!repoDropdownOpen)} id="repo-selector">
                <span className="repo-icon">📦</span>
                <span className="repo-selected-name">{selectedRepo ? selectedRepo.full_name : 'Select a repository…'}</span>
                <span className="dropdown-arrow">{repoDropdownOpen ? '▲' : '▼'}</span>
              </div>
              {repoDropdownOpen && (
                <div className="repo-dropdown">
                  <input
                    type="text"
                    className="repo-search"
                    placeholder="Search repositories…"
                    value={repoSearch}
                    onChange={(e) => setRepoSearch(e.target.value)}
                    autoFocus
                  />
                  <div className="repo-list">
                    {filteredRepos.length === 0 ? (
                      <div className="repo-list-msg">No repositories (the token is scoped to the demo repos)</div>
                    ) : (
                      filteredRepos.map((r) => (
                        <div
                          key={r.full_name}
                          className={`repo-item ${selectedRepo?.full_name === r.full_name ? 'active' : ''}`}
                          onClick={() => void selectRepo(r)}
                        >
                          <span className="repo-item-icon">{r.private ? '🔒' : '📂'}</span>
                          <span className="repo-item-name">{r.full_name}</span>
                          <span className="repo-item-branch">{r.default_branch}</span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
            <div className="controls-actions">
              {selectedRepo && (
                <div className="webhook-status">
                  {webhookLoading ? (
                    <span className="webhook-badge loading">Checking…</span>
                  ) : webhooks?.connected ? (
                    <span className="webhook-badge connected">🔗 Webhook connected</span>
                  ) : (
                    <button className="btn btn-sm btn-accent" onClick={connectWebhook} id="register-webhook-btn">
                      ⚡ Connect webhook
                    </button>
                  )}
                </div>
              )}
              <button className="btn btn-primary" onClick={openNewIssue} disabled={!selectedRepo} id="new-issue-btn">
                ➕ New issue
              </button>
            </div>
          </div>
        )}

        <div className="dash-grid">
          {/* Activity */}
          <section className="panel">
            <div className="panel-head">
              <h3>Recent activity</h3>
            </div>
            {jobs.length === 0 ? (
              <p className="empty">No jobs yet. Run the demo to start one.</p>
            ) : (
              <ul className="job-list">
                {jobs.map((j) => (
                  <JobRow key={j.id} job={j} />
                ))}
              </ul>
            )}
          </section>

          {/* Live log */}
          <section className="panel panel-log">
            <div className="status-bar">
              <div className="status-indicator">
                <span className="status-dot" style={{ backgroundColor: statusColor }} />
                <span className="status-text">
                  Agent: <strong>{status}</strong>
                </span>
              </div>
              <div className="log-filters">
                {(['all', 'auto-pr', 'code-review', 'auto-document'] as FilterType[]).map((f) => (
                  <button key={f} className={`filter-btn ${logFilter === f ? 'active' : ''}`} onClick={() => setLogFilter(f)}>
                    {f === 'all' ? 'All' : `${AGENTS[f].icon} ${f === 'auto-pr' ? 'Auto-PR' : f === 'code-review' ? 'Review' : 'Docs'}`}
                  </button>
                ))}
              </div>
            </div>
            <div className="log-panel" id="log-panel" aria-live="polite">
              {filteredLogs.length === 0 && <div className="log-entry log-empty">Waiting for events…</div>}
              {filteredLogs.map((log) => (
                <div key={log.id} className={`log-entry ${log.agentType ? `agent-${log.agentType}` : ''}`}>
                  <span className="log-time">[{log.time}]</span> <span className="log-msg">{linkify(log.message)}</span>
                </div>
              ))}
              <div ref={logsEndRef} />
            </div>
          </section>
        </div>
      </main>

      <footer className="app-footer">
        Webhooks verified with HMAC-SHA256 · jobs queued in Postgres (pg-boss) · Gemini · Express + React
      </footer>

      {/* Admin unlock */}
      {showUnlock && (
        <div className="modal-overlay" onClick={() => setShowUnlock(false)}>
          <div className="modal-content modal-sm" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">Admin sign-in</h2>
              <button className="modal-close" onClick={() => setShowUnlock(false)}>✕</button>
            </div>
            <form
              className="modal-body"
              onSubmit={(e) => {
                e.preventDefault();
                void unlock();
              }}
            >
              <p className="form-hint">
                Admin mode can create issues and connect webhooks. The token is kept only for this browser tab.
              </p>
              <div className="form-group">
                <label className="form-label" htmlFor="admin-token">Admin token</label>
                <input
                  id="admin-token"
                  type="password"
                  className="form-input"
                  autoComplete="off"
                  value={tokenInput}
                  onChange={(e) => setTokenInput(e.target.value)}
                  autoFocus
                />
              </div>
              {unlockError && <div className="notice notice-err">{unlockError}</div>}
              <div className="form-actions">
                <button type="button" className="btn-cancel" onClick={() => setShowUnlock(false)}>Cancel</button>
                <button type="submit" className="btn-submit" disabled={!tokenInput.trim()}>Unlock</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* New issue (admin) */}
      {showNewIssue && (
        <div className="modal-overlay" onClick={() => setShowNewIssue(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">✏️ New issue</h2>
              <button className="modal-close" onClick={() => setShowNewIssue(false)} id="modal-close-btn">✕</button>
            </div>
            <div className="modal-body">
              <div className="form-group">
                <label className="form-label">Repository</label>
                <div className="form-static">📦 {selectedRepo?.full_name}</div>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="issue-title">Title</label>
                <input
                  type="text"
                  className="form-input"
                  id="issue-title"
                  placeholder="e.g., Add a helper utility function"
                  value={issueTitle}
                  onChange={(e) => setIssueTitle(e.target.value)}
                  autoFocus
                />
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="issue-body">Description</label>
                <textarea
                  className="form-textarea"
                  id="issue-body"
                  placeholder="Describe the feature, bug, or task in detail…"
                  value={issueBody}
                  onChange={(e) => setIssueBody(e.target.value)}
                />
              </div>
              <div className="form-group">
                <label className="form-label">Labels</label>
                <p className="form-hint">
                  Keep <code>{triggerLabel}</code> to have the Auto-PR agent pick this issue up.
                </p>
                <div className="label-presets">
                  {[triggerLabel, 'bug', 'enhancement', 'documentation', 'good first issue'].map((preset) => (
                    <button
                      key={preset}
                      className={`label-preset ${issueLabels.includes(preset) ? 'active' : ''}`}
                      onClick={() => toggleLabel(preset)}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="label-input-wrapper">
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Custom label…"
                    value={labelInput}
                    onChange={(e) => setLabelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        addLabel();
                      }
                    }}
                  />
                  <button className="btn-add-label" onClick={addLabel}>+ Add</button>
                </div>
                {issueLabels.length > 0 && (
                  <div className="label-tags">
                    {issueLabels.map((label) => (
                      <span key={label} className="label-tag">
                        {label}
                        <button className="label-tag-remove" onClick={() => toggleLabel(label)}>✕</button>
                      </span>
                    ))}
                  </div>
                )}
              </div>
              {issueSuccess && (
                <div className="form-success">
                  ✅ Issue #{issueSuccess.number} created!{' '}
                  <a href={issueSuccess.url} target="_blank" rel="noopener noreferrer">View on GitHub →</a>
                </div>
              )}
              <div className="form-actions">
                <button className="btn-cancel" onClick={() => setShowNewIssue(false)}>Cancel</button>
                <button className="btn-submit" onClick={createIssue} disabled={issueSubmitting || !issueTitle.trim()} id="submit-issue-btn">
                  {issueSubmitting ? <><span className="spinner" /> Creating…</> : '🚀 Create issue'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
