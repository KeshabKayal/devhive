import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Clock,
  History,
  Link2,
  Lock,
  LockOpen,
  Monitor,
  Moon,
  Play,
  Plus,
  Sun,
  TriangleAlert,
  WifiOff,
  X,
} from 'lucide-react';
import type { JobSummary } from 'shared';
import { api, adminToken, ApiError, type GitHubUser, type Repo, type WebhookInfo } from './api';
import { CONFIG_ERROR } from './config';
import { useRetryingLoad } from './retry';
import { useLiveFeed, type ConnectionState } from './useLiveFeed';
import { useTheme, type ThemePref } from './theme';
import { groupLogs } from './lib/logModel';
import { buildPipeline } from './lib/pipeline';
import { demoAvailability } from './lib/demo';
import { dailyQuotaText, isDailyQuotaError, localizeResetTime } from './lib/quota';
import { recordingLabel } from './lib/replay';
import { Pipeline } from './components/Pipeline';
import { RunLog, type LogFilter } from './components/RunLog';
import { ActivityTable } from './components/ActivityTable';
import { Dialog } from './components/Dialog';
import { AGENTS } from './components/agents';
import { useNow } from './hooks/useNow';
import { useReplay } from './hooks/useReplay';
import { timeAgo } from './lib/format';

const SOURCE_URL = 'https://github.com/KeshabKayal/devhive';
const AUTHOR_URL = 'https://github.com/KeshabKayal';

const loadConfig = () => api.config();
const loadRecording = () => api.recording();
/** After a failed start, how long the recorded run leads when the API gives no retry time. */
const DEMO_ERROR_PAUSE_MS = 60_000;

type DemoNotice =
  | { kind: 'ok'; text: string }
  | { kind: 'limit'; text: string; retryMinutes: number | null }
  | { kind: 'err'; text: string };

const CONNECTION_TEXT: Record<ConnectionState, string> = {
  connecting: 'Connecting',
  live: 'Live',
  reconnecting: 'Reconnecting',
  unconfigured: 'Offline',
};

const NEXT_THEME: Record<ThemePref, ThemePref> = { system: 'light', light: 'dark', dark: 'system' };
const THEME_ICON = { system: Monitor, light: Sun, dark: Moon } as const;

/** The GitHub mark (lucide has no brand icons). */
function GitHubMark() {
  return (
    <svg className="gh-mark" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z"
      />
    </svg>
  );
}

function Logo() {
  return (
    <svg className="logo" width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 1.8 17.1 5.9v8.2L10 18.2 2.9 14.1V5.9Z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M6.6 10h6.8M10 6.6v6.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function App() {
  const [token, setToken] = useState<string | null>(() => adminToken.get());
  const isAdmin = token !== null;
  const { logs, jobs, jobsLoaded, connection, connectCount, isAdminStream, pushLog } = useLiveFeed(token);
  const [theme, setTheme] = useTheme();

  // Retried until the API answers, and refetched on every WebSocket (re)connect,
  // when a run reports that the daily AI quota is used up, and when a demo could not start.
  const [demoBlockedUntil, setDemoBlockedUntil] = useState<number | null>(null);
  const quotaFailure = jobs.find((j) => isDailyQuotaError(j.error))?.id ?? '';
  const { data: config, slow: configSlow, error: configError } = useRetryingLoad(
    loadConfig,
    `${connectCount}:${quotaFailure}:${demoBlockedUntil ?? ''}`,
    !CONFIG_ERROR,
  );
  const { data: recorded } = useRetryingLoad(loadRecording, 0, !CONFIG_ERROR);
  const recording = recorded?.recording ?? null;
  const replay = useReplay();
  const [demoBusy, setDemoBusy] = useState(false);
  const [demoNotice, setDemoNotice] = useState<DemoNotice | null>(null);
  const [logFilter, setLogFilter] = useState<LogFilter>('all');

  // Admin: unlock dialog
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
  const repoPickerRef = useRef<HTMLDivElement>(null);

  // Admin: new issue dialog
  const [showNewIssue, setShowNewIssue] = useState(false);
  const [issueTitle, setIssueTitle] = useState('');
  const [issueBody, setIssueBody] = useState('');
  const [issueLabels, setIssueLabels] = useState<string[]>([]);
  const [labelInput, setLabelInput] = useState('');
  const [issueSubmitting, setIssueSubmitting] = useState(false);
  const [issueSuccess, setIssueSuccess] = useState<{ number: number; url: string } | null>(null);

  const triggerLabel = config?.triggerLabel ?? 'devhive';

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

  // Close the repository picker on outside click or Escape.
  useEffect(() => {
    if (!repoDropdownOpen) return;
    const onDown = (e: MouseEvent) => {
      if (!repoPickerRef.current?.contains(e.target as Node)) setRepoDropdownOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setRepoDropdownOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [repoDropdownOpen]);

  // ── Actions ────────────────────────────────────

  const runDemo = async () => {
    setDemoBusy(true);
    setDemoNotice(null);
    try {
      const res = await api.runDemo();
      replay.stop();
      setDemoBlockedUntil(null);
      setDemoNotice({ kind: 'ok', text: `Started on ${res.repo}. Follow it in the pipeline and the run log.` });
    } catch (err) {
      const e = err as ApiError;
      setDemoBlockedUntil(Date.now() + (e.retryAfterSeconds ? e.retryAfterSeconds * 1000 : DEMO_ERROR_PAUSE_MS));
      if (e.status === 429) {
        setDemoNotice({ kind: 'limit', text: e.message, retryMinutes: e.retryAfterSeconds ? Math.ceil(e.retryAfterSeconds / 60) : null });
      } else {
        setDemoNotice({ kind: 'err', text: localizeResetTime(e.message) });
      }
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
      pushLog(`Could not load webhooks: ${(err as Error).message}`, { system: true });
    } finally {
      setWebhookLoading(false);
    }
  };

  const connectWebhook = async () => {
    if (!selectedRepo) return;
    setWebhookLoading(true);
    try {
      const res = await api.registerWebhook(selectedRepo.owner, selectedRepo.name);
      pushLog(`Webhook ${res.alreadyExists ? 'already existed' : 'registered'} on ${selectedRepo.full_name}`, { system: true });
      await selectRepo(selectedRepo);
    } catch (err) {
      pushLog(`Failed to register webhook: ${(err as Error).message}`, { system: true });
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
      pushLog(`Issue #${res.issue.number} created on ${selectedRepo.full_name}: ${res.issue.url}`, { system: true });
      setTimeout(() => {
        setIssueTitle('');
        setIssueBody('');
        setIssueLabels([]);
        setIssueSuccess(null);
        setShowNewIssue(false);
      }, 2500);
    } catch (err) {
      pushLog(`Failed to create issue: ${(err as Error).message}`, { system: true });
    } finally {
      setIssueSubmitting(false);
    }
  };

  // ── Derived ───────────────────────────────────

  // While a recorded run is open it replaces the live run in the pipeline and the log.
  // Recent activity always shows the real jobs.
  const recordedView = replay.view;
  const runJobs = recordedView?.jobs ?? jobs;
  const { groups: liveGroups, system } = useMemo(() => groupLogs(logs), [logs]);
  const groups = useMemo(() => (recordedView ? groupLogs(recordedView.logs).groups : liveGroups), [recordedView, liveGroups]);
  const jobsById = useMemo(() => new Map<string, JobSummary>(runJobs.map((j) => [j.id, j])), [runJobs]);
  const activityByJob = useMemo(
    () => new Map(groups.map((g) => [g.jobId, g.attempts[g.attempts.length - 1]?.activity ?? null])),
    [groups],
  );
  const pipeline = useMemo(
    () => buildPipeline(runJobs, triggerLabel, (j) => activityByJob.get(j.id) ?? null),
    [runJobs, triggerLabel, activityByJob],
  );
  // Keeps "Last run, 5 min ago" current.
  const now = useNow(pipeline.endedAt !== null, 30_000);
  const logEmpty = groups.length === 0 && !recordedView;
  const filteredRepos = repos.filter((r) => r.full_name.toLowerCase().includes(repoSearch.toLowerCase()));
  const demo = config?.demo;
  const demoNow = useNow(Boolean(demo?.unavailableUntil) || demoBlockedUntil !== null, 15_000);
  const { live: demoLive, quotaResetAt } = demoAvailability({
    config,
    configFailed: configError !== null,
    blockedUntil: demoBlockedUntil,
    now: demoNow,
  });
  const ThemeIcon = THEME_ICON[theme];
  const adminNotes = system.filter((l) => !l.message.startsWith('Connected to') && !l.message.startsWith('Admin stream'));
  const lastAdminNote = adminNotes[adminNotes.length - 1];
  const pipelineCaption = recordedView
    ? pipeline.repo
    : !jobsLoaded
    ? 'Loading the latest run…'
    : jobs.length === 0
      ? 'Nothing has run yet.'
      : [
          pipeline.live ? 'Running now' : `Last run, ${pipeline.endedAt ? timeAgo(pipeline.endedAt, now) : 'earlier'}`,
          pipeline.isDemo ? 'demo' : null,
          pipeline.hidden ? 'private repository' : pipeline.repo,
        ]
          .filter(Boolean)
          .join(' · ');

  // ── Render ────────────────────────────────────

  const logSection = (
    <section className="block" aria-labelledby="log-title">
      <div className="section-head">
        <h2 id="log-title">Run log</h2>
        {groups.length > 0 && (
          <div className="segmented" role="group" aria-label="Show runs for">
            {(['all', 'auto-pr', 'code-review', 'auto-document'] as LogFilter[]).map((f) => (
              <button key={f} type="button" aria-pressed={logFilter === f} onClick={() => setLogFilter(f)}>
                {f === 'all' ? 'All' : AGENTS[f].label}
              </button>
            ))}
          </div>
        )}
      </div>
      {recordedView && <p className="recorded-label muted small">{recordingLabel(recordedView.recordedAt)}</p>}
      <RunLog
        key={recordedView ? `recorded-${recordedView.startedAt}` : 'live'}
        groups={groups}
        jobsById={jobsById}
        filter={logFilter}
        emptyText={
          recordedView
            ? recordedView.hasLogs
              ? 'The replay is starting.'
              : 'This run is from before logs were saved. The pipeline shows its steps, timings and links.'
            : undefined
        }
      />
      {system.length > 0 && (
        <details className="raw raw-system">
          <summary>
            Connection log <span className="muted">({system.length})</span>
          </summary>
          <ol className="raw-lines">
            {system.map((l) => (
              <li key={l.id}>
                <time>{l.time}</time>
                <span>{l.message}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </section>
  );

  const activitySection = (
    <section className="block" aria-labelledby="activity-title">
      <div className="section-head">
        <h2 id="activity-title">Recent activity</h2>
      </div>
      <ActivityTable jobs={jobs} loaded={jobsLoaded} />
    </section>
  );

  const recordedButton = recording && (
    <button type="button" className={`btn ${demoLive ? 'btn-secondary' : 'btn-primary'}`} onClick={() => replay.start(recording)} id="watch-recorded-btn">
      <History size={15} aria-hidden="true" />
      Watch a recorded run
    </button>
  );
  const liveButton = (
    <button
      type="button"
      className={`btn ${demoLive || !recording ? 'btn-primary' : 'btn-secondary'}`}
      onClick={runDemo}
      // Admins may try anyway: the server lets them past the quota check.
      disabled={!demo?.enabled || demoBusy || (quotaResetAt !== null && !isAdmin)}
      id="run-demo-btn"
      aria-busy={demoBusy}
    >
      <Play size={15} aria-hidden="true" />
      {demoBusy ? 'Starting…' : 'Run live demo'}
    </button>
  );

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <a className="brand" href="/" aria-label="DevHive home">
            <Logo />
            <span>DevHive</span>
          </a>
          <div className="topbar-right">
            <span className={`conn conn-${connection}`} role="status" aria-label={`Live event stream: ${CONNECTION_TEXT[connection]}`}>
              <span className="conn-dot" aria-hidden="true" />
              {CONNECTION_TEXT[connection]}
            </span>
            <a className="topbar-link" href={SOURCE_URL} target="_blank" rel="noopener noreferrer">
              <GitHubMark />
              <span className="topbar-link-text">Source</span>
              <span className="sr-only"> code on GitHub (opens in a new tab)</span>
            </a>
            <button
              type="button"
              className="icon-btn"
              onClick={() => setTheme(NEXT_THEME[theme])}
              aria-label={`Theme: ${theme}. Switch to ${NEXT_THEME[theme]}.`}
              title={`Theme: ${theme}`}
            >
              <ThemeIcon size={16} aria-hidden="true" />
            </button>
            {isAdmin ? (
              <button type="button" className="btn btn-quiet" onClick={lock} id="lock-btn" title="Leave admin mode">
                <LockOpen size={15} aria-hidden="true" />
                Admin{isAdminStream ? '' : '…'}
              </button>
            ) : (
              <button type="button" className="icon-btn" onClick={() => setShowUnlock(true)} id="unlock-btn" aria-label="Admin sign-in" title="Admin sign-in">
                <Lock size={16} aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        {/* Admin tools: only after unlocking, in their own strip, so the public layout never changes. */}
        {isAdmin && (
          <div className="adminbar">
            <div className="adminbar-inner">
              {user && (
                <span className="admin-user">
                  <img src={user.avatar_url} alt="" width="20" height="20" />
                  {user.login}
                </span>
              )}
              <div className="repo-picker" ref={repoPickerRef}>
                <button
                  type="button"
                  className="btn btn-quiet"
                  id="repo-selector"
                  aria-haspopup="listbox"
                  aria-expanded={repoDropdownOpen}
                  onClick={() => setRepoDropdownOpen(!repoDropdownOpen)}
                >
                  {selectedRepo ? selectedRepo.full_name : 'Select a repository'}
                  <ChevronDown size={14} aria-hidden="true" />
                </button>
                {repoDropdownOpen && (
                  <div className="popover">
                    <input
                      type="text"
                      className="input"
                      placeholder="Search repositories"
                      aria-label="Search repositories"
                      value={repoSearch}
                      onChange={(e) => setRepoSearch(e.target.value)}
                      autoFocus
                    />
                    <ul className="repo-list" role="listbox" aria-label="Repositories">
                      {filteredRepos.length === 0 ? (
                        <li className="muted small repo-empty">No repositories (the token is scoped to the demo repos)</li>
                      ) : (
                        filteredRepos.map((r) => (
                          <li key={r.full_name} role="option" aria-selected={selectedRepo?.full_name === r.full_name}>
                            <button type="button" onClick={() => void selectRepo(r)}>
                              <span>{r.full_name}</span>
                              <span className="muted small">
                                {r.private ? 'private · ' : ''}
                                {r.default_branch}
                              </span>
                            </button>
                          </li>
                        ))
                      )}
                    </ul>
                  </div>
                )}
              </div>
              {selectedRepo &&
                (webhookLoading ? (
                  <span className="muted small">Checking webhook…</span>
                ) : webhooks?.connected ? (
                  <span className="admin-ok">
                    <Check size={14} aria-hidden="true" /> Webhook connected
                  </span>
                ) : (
                  <button type="button" className="btn btn-quiet" onClick={connectWebhook} id="register-webhook-btn">
                    <Link2 size={14} aria-hidden="true" />
                    Connect webhook
                  </button>
                ))}
              <button type="button" className="btn btn-quiet" onClick={openNewIssue} disabled={!selectedRepo} id="new-issue-btn">
                <Plus size={14} aria-hidden="true" />
                New issue
              </button>
              {lastAdminNote && <span className="admin-note muted small">{lastAdminNote.message}</span>}
            </div>
          </div>
        )}
      </header>

      <main id="main" className="main">
        {CONFIG_ERROR && (
          <p className="banner banner-bad" role="alert">
            <TriangleAlert size={15} aria-hidden="true" />
            {CONFIG_ERROR} The dashboard cannot reach the API.
          </p>
        )}

        <section className="intro">
          <h1>Label an issue. Get a reviewed pull request.</h1>
          <p className="lede">
            DevHive is three GitHub agents. Label an issue <code>{triggerLabel}</code> and one writes the change and opens a pull
            request, another reviews every pull request, and a third documents each merge.{' '}
            {recordedView ? 'The pipeline and log below show a recorded run.' : 'Everything below is live.'}
          </p>
        </section>

        {connection === 'reconnecting' && (
          <p className="banner" role="status">
            <WifiOff size={15} aria-hidden="true" />
            Live updates are paused while the connection comes back. Jobs keep running on the server.
          </p>
        )}

        <section className="live" aria-labelledby="pipeline-title">
          <div className="live-main">
            <div className="section-head">
              <h2 id="pipeline-title">Pipeline</h2>
              <p className="muted small">{pipelineCaption}</p>
            </div>
            {recordedView && (
              <div className="banner recorded-banner" role="status">
                <History size={15} aria-hidden="true" />
                <p>
                  <strong>{recordingLabel(recordedView.recordedAt)}</strong>{' '}
                  <span>{recordedView.done ? 'End of the replay.' : 'A replay with long waits shortened. Nothing is running now.'}</span>
                </p>
                <button type="button" className="btn btn-quiet" onClick={replay.stop} id="close-recorded-btn">
                  Back to live
                </button>
              </div>
            )}
            <Pipeline
              view={pipeline}
              loading={!recordedView && !jobsLoaded}
              label={recordedView ? recordingLabel(recordedView.recordedAt) : undefined}
            />
          </div>

          <aside className="demo" aria-label="Live demo">
            <div className="demo-actions">
              {/* The button that works comes first. */}
              {demoLive ? liveButton : recordedButton}
              {demoLive ? recordedButton : liveButton}
            </div>
            {quotaResetAt ? (
              <p className="demo-note" role="status">
                {dailyQuotaText(quotaResetAt)}
              </p>
            ) : demo?.enabled ? (
              <p className="demo-note">
                Opens a real pull request on{' '}
                <a href={`https://github.com/${demo.repo}/pulls`} target="_blank" rel="noopener noreferrer">
                  {demo.repo}
                </a>
                , then reviews it. {demo.perIpPerHour} runs an hour per visitor.
              </p>
            ) : (
              <p className="demo-note" aria-live="polite">
                {config
                  ? 'The live demo is switched off on this deployment.'
                  : configError
                    ? `Could not load the demo settings: ${configError}`
                    : configSlow
                      ? 'The API is waking up, retrying…'
                      : CONFIG_ERROR
                        ? 'The demo is unavailable on this build.'
                        : 'Loading demo settings…'}
              </p>
            )}
            {/* Once the settings say the quota is used up, the note above already explains it. */}
            {demoNotice && !(quotaResetAt && isDailyQuotaError(demoNotice.text)) && (
              <div className={`notice notice-${demoNotice.kind}`} role={demoNotice.kind === 'ok' ? 'status' : 'alert'}>
                {demoNotice.kind === 'ok' ? (
                  <Check size={15} aria-hidden="true" />
                ) : demoNotice.kind === 'limit' ? (
                  <Clock size={15} aria-hidden="true" />
                ) : (
                  <TriangleAlert size={15} aria-hidden="true" />
                )}
                <p>
                  {demoNotice.kind === 'limit' ? (
                    <>
                      <strong>Demo limit reached.</strong>{' '}
                      {demoNotice.retryMinutes !== null ? `Try again in about ${demoNotice.retryMinutes} min.` : 'Try again later.'}{' '}
                      <span className="muted">The limit keeps the demo free to run.</span>
                    </>
                  ) : (
                    demoNotice.text
                  )}
                </p>
                <button type="button" className="icon-btn icon-btn-sm" onClick={() => setDemoNotice(null)} aria-label="Dismiss">
                  <X size={14} aria-hidden="true" />
                </button>
              </div>
            )}
          </aside>
        </section>

        {/* Until something runs on this page, past results lead and the log is one line. */}
        {logEmpty ? (
          <>
            {activitySection}
            {logSection}
          </>
        ) : (
          <>
            {logSection}
            {activitySection}
          </>
        )}
      </main>

      <footer className="footer">
        <p>
          <span>Webhooks verified with HMAC-SHA256 · jobs queued in Postgres (pg-boss) · Gemini · Express and React</span>
          <span>
            Built by{' '}
            <a href={AUTHOR_URL} target="_blank" rel="noopener noreferrer">
              Keshab Kayal
            </a>
          </span>
        </p>
      </footer>

      {showUnlock && (
        <Dialog title="Admin sign-in" onClose={() => setShowUnlock(false)}>
          <form
            className="form"
            onSubmit={(e) => {
              e.preventDefault();
              void unlock();
            }}
          >
            <p className="muted">Admin mode can create issues and connect webhooks. The token is kept only for this browser tab.</p>
            <label className="field">
              <span>Admin token</span>
              <input
                id="admin-token"
                type="password"
                className="input"
                autoComplete="off"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                autoFocus
              />
            </label>
            {unlockError && (
              <p className="field-error" role="alert">
                {unlockError}
              </p>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-quiet" onClick={() => setShowUnlock(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-strong" disabled={!tokenInput.trim()}>
                Unlock
              </button>
            </div>
          </form>
        </Dialog>
      )}

      {showNewIssue && (
        <Dialog title="New issue" onClose={() => setShowNewIssue(false)} wide>
          <div className="form">
            <p className="muted">
              On <strong>{selectedRepo?.full_name}</strong>
            </p>
            <label className="field">
              <span>Title</span>
              <input
                type="text"
                className="input"
                id="issue-title"
                placeholder="Add a helper utility function"
                value={issueTitle}
                onChange={(e) => setIssueTitle(e.target.value)}
                autoFocus
              />
            </label>
            <label className="field">
              <span>Description</span>
              <textarea
                className="input textarea"
                id="issue-body"
                placeholder="Describe the feature, bug or task."
                value={issueBody}
                onChange={(e) => setIssueBody(e.target.value)}
              />
            </label>
            <fieldset className="field">
              <legend>Labels</legend>
              <p className="muted small">
                Keep <code>{triggerLabel}</code> to have the pull request agent pick this issue up.
              </p>
              <div className="chips">
                {[triggerLabel, 'bug', 'enhancement', 'documentation', 'good first issue'].map((preset) => (
                  <button key={preset} type="button" className="chip" aria-pressed={issueLabels.includes(preset)} onClick={() => toggleLabel(preset)}>
                    {preset}
                  </button>
                ))}
              </div>
              <div className="inline-input">
                <input
                  type="text"
                  className="input"
                  placeholder="Custom label"
                  aria-label="Custom label"
                  value={labelInput}
                  onChange={(e) => setLabelInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addLabel();
                    }
                  }}
                />
                <button type="button" className="btn btn-quiet" onClick={addLabel}>
                  Add
                </button>
              </div>
              {issueLabels.length > 0 && (
                <ul className="chips" aria-label="Selected labels">
                  {issueLabels.map((label) => (
                    <li key={label} className="chip chip-on">
                      {label}
                      <button type="button" onClick={() => toggleLabel(label)} aria-label={`Remove label ${label}`}>
                        <X size={12} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </fieldset>
            {issueSuccess && (
              <p className="notice notice-ok" role="status">
                <Check size={15} aria-hidden="true" />
                <span>
                  Issue #{issueSuccess.number} created.{' '}
                  <a href={issueSuccess.url} target="_blank" rel="noopener noreferrer">
                    View on GitHub
                  </a>
                </span>
              </p>
            )}
            <div className="form-actions">
              <button type="button" className="btn btn-quiet" onClick={() => setShowNewIssue(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-strong"
                onClick={createIssue}
                disabled={issueSubmitting || !issueTitle.trim()}
                id="submit-issue-btn"
              >
                {issueSubmitting ? 'Creating…' : 'Create issue'}
              </button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

export default App;
