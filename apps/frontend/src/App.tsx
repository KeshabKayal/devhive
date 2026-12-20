import { useState, useEffect, useRef, useCallback } from 'react';
import './index.css';

// ──────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────

interface LogEntry {
  time: string;
  message: string;
  repo?: string;
  agentType?: string;
}

interface Repo {
  full_name: string;
  name: string;
  owner: string;
  default_branch: string;
  private: boolean;
}

interface GitHubUser {
  login: string;
  name: string | null;
  avatar_url: string;
}

interface WebhookInfo {
  id: number;
  url: string;
  active: boolean;
  events: string[];
}

type FilterType = 'all' | 'auto-pr' | 'code-review' | 'auto-document';

const API = 'http://localhost:3001';

// ──────────────────────────────────────────────
// Helpers
// ──────────────────────────────────────────────

/** Turn URLs in log messages into clickable links */
function linkify(text: string): (string | React.ReactNode)[] {
  const urlRegex = /(https?:\/\/[^\s]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, i) =>
    urlRegex.test(part) ? (
      <a
        key={i}
        href={part}
        target="_blank"
        rel="noopener noreferrer"
        className="log-link"
      >
        {part}
      </a>
    ) : (
      part
    ),
  );
}

/** Extract agent type from a log message like "[auto-pr] ..." */
function extractAgentType(message: string): string | undefined {
  const match = message.match(/^\[(auto-pr|code-review|auto-document)\]/);
  return match ? match[1] : undefined;
}

// ──────────────────────────────────────────────
// App
// ──────────────────────────────────────────────

function App() {
  // Core state
  const [status, setStatus] = useState('Idle');
  const [logs, setLogs] = useState<LogEntry[]>([
    { time: new Date().toLocaleTimeString(), message: 'System initialized successfully.' },
    { time: new Date().toLocaleTimeString(), message: 'QueueWorker waiting for GitHub webhook events...' },
  ]);
  const logsEndRef = useRef<HTMLDivElement>(null);

  // GitHub state
  const [user, setUser] = useState<GitHubUser | null>(null);
  const [repos, setRepos] = useState<Repo[]>([]);
  const [selectedRepo, setSelectedRepo] = useState<Repo | null>(null);
  const [repoSearch, setRepoSearch] = useState('');
  const [reposLoading, setReposLoading] = useState(true);
  const [repoDropdownOpen, setRepoDropdownOpen] = useState(false);

  // Webhook state
  const [webhooks, setWebhooks] = useState<WebhookInfo[]>([]);
  const [webhookLoading, setWebhookLoading] = useState(false);
  const [smeeUrl, setSmeeUrl] = useState('');

  // Settings modal
  const [showSettings, setShowSettings] = useState(false);

  // New Issue modal
  const [showNewIssue, setShowNewIssue] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueBody, setIssueBody] = useState('');
  const [issueLabels, setIssueLabels] = useState<string[]>([]);
  const [labelInput, setLabelInput] = useState('');
  const [issueSubmitting, setIssueSubmitting] = useState(false);
  const [issueSuccess, setIssueSuccess] = useState<{ number: number; url: string } | null>(null);

  // Log filter
  const [logFilter, setLogFilter] = useState<FilterType>('all');

  // ──────────────────────────────────────────
  // WebSocket with auto-reconnect
  // ──────────────────────────────────────────

  useEffect(() => {
    let socket: WebSocket | null = null;
    let reconnectTimeout: number | null = null;
    let isMounted = true;

    function connect() {
      if (!isMounted) return;
      const ws = new WebSocket('ws://localhost:3001');
      socket = ws;

      ws.onopen = () => {
        if (!isMounted) return;
        setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: 'Connected to backend WebSocket.' }]);
      };

      ws.onmessage = (event) => {
        if (!isMounted) return;
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === 'agent:status') {
            setStatus(msg.data.status);
          } else if (msg.type === 'log') {
            const agentType = extractAgentType(msg.data);
            setLogs((prev) => [...prev, {
              time: new Date().toLocaleTimeString(),
              message: msg.data,
              agentType,
            }]);
          }
        } catch (err) {
          console.error('Error parsing WS message', err);
        }
      };

      ws.onclose = () => {
        if (!isMounted) return;
        setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: 'Disconnected. Reconnecting in 3s...' }]);
        reconnectTimeout = window.setTimeout(() => connect(), 3000);
      };

      ws.onerror = () => ws.close();
    }

    connect();
    return () => {
      isMounted = false;
      if (socket) socket.close();
      if (reconnectTimeout) clearTimeout(reconnectTimeout);
    };
  }, []);

  // Auto-scroll logs
  useEffect(() => {
    logsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [logs]);

  // ──────────────────────────────────────────
  // Data fetching
  // ──────────────────────────────────────────

  useEffect(() => {
    // Fetch user info
    fetch(`${API}/api/github/user`).then(r => r.json()).then(setUser).catch(() => setUser(null));
    // Fetch smee URL
    fetch(`${API}/api/config/smee`).then(r => r.json()).then(d => setSmeeUrl(d.smeeUrl)).catch(() => {});
  }, []);

  // Load repositories once on mount. State is only set after the request
  // resolves, so the effect never triggers a synchronous re-render.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      let next: Repo[];
      try {
        const r = await fetch(`${API}/api/github/repos`);
        const data = await r.json();
        next = data.repos ?? [];
      } catch {
        next = [];
      }
      if (!cancelled) {
        setRepos(next);
        setReposLoading(false);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Fetch webhooks when a repo is selected
  const fetchWebhooks = useCallback(async (owner: string, repo: string) => {
    setWebhookLoading(true);
    try {
      const r = await fetch(`${API}/api/github/webhooks/${owner}/${repo}`);
      const data = await r.json();
      setWebhooks(data.hooks ?? []);
    } catch {
      setWebhooks([]);
    }
    setWebhookLoading(false);
  }, []);

  // ──────────────────────────────────────────
  // Actions
  // ──────────────────────────────────────────

  const handleTriggerMockEvent = async () => {
    try {
      const body = selectedRepo
        ? { owner: selectedRepo.owner, repo: selectedRepo.name, default_branch: selectedRepo.default_branch }
        : {};
      const response = await fetch(`${API}/api/mock/github`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('Network response was not ok');
    } catch {
      setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: 'Failed to trigger mock event. Ensure backend is running.' }]);
    }
  };

  const handleRegisterWebhook = async () => {
    if (!selectedRepo || !smeeUrl) return;
    setWebhookLoading(true);
    try {
      const r = await fetch(`${API}/api/github/webhooks/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ owner: selectedRepo.owner, repo: selectedRepo.name, webhookUrl: smeeUrl }),
      });
      const data = await r.json();
      if (data.success || data.alreadyExists) {
        setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: `✅ Webhook registered on ${selectedRepo.full_name}${data.alreadyExists ? ' (already existed)' : ''}` }]);
        fetchWebhooks(selectedRepo.owner, selectedRepo.name);
      } else {
        setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: `❌ Failed to register webhook: ${data.error}` }]);
      }
    } catch {
      setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString(), message: '❌ Failed to register webhook. Check permissions.' }]);
    }
    setWebhookLoading(false);
  };

  const handleAddLabel = () => {
    const trimmed = labelInput.trim();
    if (trimmed && !issueLabels.includes(trimmed)) {
      setIssueLabels((prev) => [...prev, trimmed]);
    }
    setLabelInput('');
  };

  const handleRemoveLabel = (label: string) => {
    setIssueLabels((prev) => prev.filter((l) => l !== label));
  };

  const handleTogglePresetLabel = (label: string) => {
    setIssueLabels((prev) =>
      prev.includes(label) ? prev.filter((l) => l !== label) : [...prev, label],
    );
  };

  const handleCreateIssue = async () => {
    if (!selectedRepo || !issueTitle.trim()) return;
    setIssueSubmitting(true);
    setIssueSuccess(null);
    try {
      const r = await fetch(`${API}/api/github/issues/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          owner: selectedRepo.owner,
          repo: selectedRepo.name,
          title: issueTitle.trim(),
          body: issueBody.trim() || undefined,
          labels: issueLabels.length > 0 ? issueLabels : undefined,
        }),
      });
      const data = await r.json();
      if (data.success && data.issue) {
        setIssueSuccess(data.issue);
        setLogs((prev) => [
          ...prev,
          {
            time: new Date().toLocaleTimeString(),
            message: `✅ Issue #${data.issue.number} created on ${selectedRepo.full_name}: ${data.issue.url}`,
          },
        ]);
        // Reset form after short delay so user sees success
        setTimeout(() => {
          setIssueTitle('');
          setIssueBody('');
          setIssueLabels([]);
          setIssueSuccess(null);
          setShowNewIssue(false);
        }, 3000);
      } else {
        setLogs((prev) => [
          ...prev,
          { time: new Date().toLocaleTimeString(), message: `❌ Failed to create issue: ${data.error ?? 'Unknown error'}` },
        ]);
      }
    } catch {
      setLogs((prev) => [
        ...prev,
        { time: new Date().toLocaleTimeString(), message: '❌ Failed to create issue. Ensure backend is running.' },
      ]);
    }
    setIssueSubmitting(false);
  };

  // ──────────────────────────────────────────
  // Derived state
  // ──────────────────────────────────────────

  const filteredRepos = repos.filter((r) =>
    r.full_name.toLowerCase().includes(repoSearch.toLowerCase()),
  );

  const hasSmeeWebhook = webhooks.some((h) => h.url.includes('smee.io') && h.active);

  const filteredLogs = logFilter === 'all'
    ? logs
    : logs.filter((l) => l.agentType === logFilter || !l.agentType);

  const statusColor = status === 'ERROR' ? 'var(--status-error)' :
    status === 'WORKING' || status === 'PROCESSING' ? 'var(--status-working)' :
    status === 'SUCCESS' ? 'var(--status-success)' : 'var(--status-idle)';

  // ──────────────────────────────────────────
  // Render
  // ──────────────────────────────────────────

  return (
    <div className="app-container">
      {/* Header */}
      <header className="app-header">
        <div className="header-content">
          <div className="header-left">
            <div className="logo-icon">⚡</div>
            <div>
              <h1 className="app-title">DevHive</h1>
              <p className="app-subtitle">Autonomous SDLC Pipeline</p>
            </div>
          </div>
          <div className="header-right">
            {user && (
              <div className="user-badge">
                <img src={user.avatar_url} alt={user.login} className="avatar" />
                <span>{user.login}</span>
              </div>
            )}
            <button className="btn btn-ghost" onClick={() => setShowSettings(!showSettings)} id="settings-btn">
              ⚙
            </button>
          </div>
        </div>
      </header>

      {/* Settings Panel */}
      {showSettings && (
        <div className="settings-panel">
          <div className="settings-inner">
            <h3 className="settings-title">Configuration</h3>
            <div className="settings-grid">
              <div className="setting-item">
                <label className="setting-label">GitHub Token</label>
                <div className={`setting-value ${user ? 'status-ok' : 'status-err'}`}>
                  {user ? `✅ Connected as @${user.login}` : '❌ Not connected'}
                </div>
              </div>
              <div className="setting-item">
                <label className="setting-label">Smee Tunnel URL</label>
                <div className="setting-value">{smeeUrl || 'Not configured'}</div>
              </div>
              <div className="setting-item">
                <label className="setting-label">AI Model</label>
                <div className="setting-value">gemini-2.5-flash-lite</div>
              </div>
              <div className="setting-item">
                <label className="setting-label">Repositories Loaded</label>
                <div className="setting-value">{repos.length} repos</div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="main-content">
        {/* Top Controls Bar */}
        <div className="controls-bar">
          {/* Repo Selector */}
          <div className="repo-selector-wrapper">
            <div className="repo-selector" onClick={() => setRepoDropdownOpen(!repoDropdownOpen)} id="repo-selector">
              <span className="repo-icon">📦</span>
              <span className="repo-selected-name">
                {selectedRepo ? selectedRepo.full_name : 'Select a repository...'}
              </span>
              <span className="dropdown-arrow">{repoDropdownOpen ? '▲' : '▼'}</span>
            </div>

            {repoDropdownOpen && (
              <div className="repo-dropdown">
                <input
                  type="text"
                  className="repo-search"
                  placeholder="Search repositories..."
                  value={repoSearch}
                  onChange={(e) => setRepoSearch(e.target.value)}
                  autoFocus
                  id="repo-search-input"
                />
                <div className="repo-list">
                  {reposLoading ? (
                    <div className="repo-list-msg">Loading repositories...</div>
                  ) : filteredRepos.length === 0 ? (
                    <div className="repo-list-msg">No repositories found</div>
                  ) : (
                    filteredRepos.map((r) => (
                      <div
                        key={r.full_name}
                        className={`repo-item ${selectedRepo?.full_name === r.full_name ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedRepo(r);
                          fetchWebhooks(r.owner, r.name);
                          setRepoDropdownOpen(false);
                          setRepoSearch('');
                        }}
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

          {/* Webhook Status + Actions */}
          <div className="controls-actions">
            {selectedRepo && (
              <div className="webhook-status" id="webhook-status">
                {webhookLoading ? (
                  <span className="webhook-badge loading">Checking...</span>
                ) : hasSmeeWebhook ? (
                  <span className="webhook-badge connected">🔗 Webhook Active</span>
                ) : (
                  <button className="btn btn-sm btn-accent" onClick={handleRegisterWebhook} id="register-webhook-btn">
                    ⚡ Setup Webhook
                  </button>
                )}
              </div>
            )}
            <button
              className="btn btn-primary"
              onClick={handleTriggerMockEvent}
              id="trigger-mock-btn"
            >
              🚀 Trigger Mock Event
            </button>
            <button
              className="btn btn-primary"
              onClick={() => {
                setIssueSuccess(null);
                setShowNewIssue(true);
              }}
              disabled={!selectedRepo}
              id="new-issue-btn"
              style={{ opacity: selectedRepo ? 1 : 0.5 }}
            >
              ➕ New Issue
            </button>
          </div>
        </div>

        {/* Status + Log Filter Bar */}
        <div className="status-bar">
          <div className="status-indicator">
            <span className="status-dot" style={{ backgroundColor: statusColor }}></span>
            <span className="status-text">Status: <strong>{status}</strong></span>
          </div>
          <div className="log-filters">
            {(['all', 'auto-pr', 'code-review', 'auto-document'] as FilterType[]).map((f) => (
              <button
                key={f}
                className={`filter-btn ${logFilter === f ? 'active' : ''}`}
                onClick={() => setLogFilter(f)}
              >
                {f === 'all' ? 'All' : f === 'auto-pr' ? '🤖 Auto-PR' : f === 'code-review' ? '🔍 Review' : '📄 Docs'}
              </button>
            ))}
          </div>
        </div>

        {/* Log Panel */}
        <div className="log-panel" id="log-panel">
          {filteredLogs.map((log, idx) => (
            <div key={idx} className={`log-entry ${log.agentType ? `agent-${log.agentType}` : ''}`}>
              <span className="log-time">[{log.time}]</span>{' '}
              <span className="log-msg">{linkify(log.message)}</span>
            </div>
          ))}
          <div ref={logsEndRef} />
        </div>
      </main>

      {/* New Issue Modal */}
      {showNewIssue && (
        <div className="modal-overlay" onClick={() => setShowNewIssue(false)}>
          <div className="modal-content" onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h2 className="modal-title">✏️ New Issue</h2>
              <button className="modal-close" onClick={() => setShowNewIssue(false)} id="modal-close-btn">
                ✕
              </button>
            </div>
            <div className="modal-body">
              {/* Target Repo */}
              <div className="form-group">
                <label className="form-label">Repository</label>
                <div style={{ fontSize: '14px', color: 'var(--text-secondary)', fontWeight: 500 }}>
                  📦 {selectedRepo?.full_name}
                </div>
              </div>

              {/* Title */}
              <div className="form-group">
                <label className="form-label" htmlFor="issue-title">Title</label>
                <input
                  type="text"
                  className="form-input"
                  id="issue-title"
                  placeholder="e.g., Add helper utility function"
                  value={issueTitle}
                  onChange={(e) => setIssueTitle(e.target.value)}
                  autoFocus
                />
              </div>

              {/* Description */}
              <div className="form-group">
                <label className="form-label" htmlFor="issue-body">Description</label>
                <textarea
                  className="form-textarea"
                  id="issue-body"
                  placeholder="Describe the feature, bug, or task in detail..."
                  value={issueBody}
                  onChange={(e) => setIssueBody(e.target.value)}
                />
              </div>

              {/* Labels */}
              <div className="form-group">
                <label className="form-label">Labels</label>
                <div className="label-presets">
                  {['bug', 'enhancement', 'documentation', 'good first issue', 'help wanted'].map((preset) => (
                    <button
                      key={preset}
                      className="label-preset"
                      onClick={() => handleTogglePresetLabel(preset)}
                      style={issueLabels.includes(preset) ? { borderColor: 'var(--accent-primary)', color: 'var(--accent-primary)', background: 'var(--accent-primary-glow)' } : {}}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <div className="label-input-wrapper">
                  <input
                    type="text"
                    className="form-input"
                    placeholder="Custom label..."
                    value={labelInput}
                    onChange={(e) => setLabelInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        handleAddLabel();
                      }
                    }}
                    id="label-input"
                  />
                  <button className="btn-add-label" onClick={handleAddLabel}>+ Add</button>
                </div>
                {issueLabels.length > 0 && (
                  <div className="label-tags">
                    {issueLabels.map((label) => (
                      <span key={label} className="label-tag">
                        {label}
                        <button className="label-tag-remove" onClick={() => handleRemoveLabel(label)}>✕</button>
                      </span>
                    ))}
                  </div>
                )}
              </div>

              {/* Success */}
              {issueSuccess && (
                <div className="form-success">
                  ✅ Issue #{issueSuccess.number} created!{' '}
                  <a href={issueSuccess.url} target="_blank" rel="noopener noreferrer">
                    View on GitHub →
                  </a>
                </div>
              )}

              {/* Actions */}
              <div className="form-actions">
                <button className="btn-cancel" onClick={() => setShowNewIssue(false)}>Cancel</button>
                <button
                  className="btn-submit"
                  onClick={handleCreateIssue}
                  disabled={issueSubmitting || !issueTitle.trim()}
                  id="submit-issue-btn"
                >
                  {issueSubmitting ? (
                    <><span className="spinner" /> Creating...</>
                  ) : (
                    '🚀 Create Issue'
                  )}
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
