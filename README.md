<p align="center">
  <a href="https://github.com/KeshabKayal/devhive/actions/workflows/ci.yml"><img src="https://github.com/KeshabKayal/devhive/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=fff" alt="TypeScript" />
  <img src="https://img.shields.io/badge/Node_22-5FA04E?logo=nodedotjs&logoColor=fff" alt="Node 22" />
  <img src="https://img.shields.io/badge/React_19-087EA4?logo=react&logoColor=fff" alt="React 19" />
  <img src="https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=fff" alt="PostgreSQL" />
  <img src="https://img.shields.io/badge/Google_Gemini-886FBF?logo=googlegemini&logoColor=fff" alt="Gemini" />
</p>

# 🐝 DevHive

**AI agents that work a GitHub repository: label an issue and get a pull request, get an AI review on every PR, and get a draft changelog entry on every merge.**

DevHive is a TypeScript monorepo (Express API, React dashboard, shared types) that turns GitHub webhooks into durable background jobs for three Gemini-powered agents. Each webhook is verified with HMAC-SHA256 on the raw body and deduplicated by delivery ID. It is enqueued in Postgres in the same transaction that records it, so accepted work survives restarts and a redelivered webhook never starts a second job. The agents write back through the GitHub API behind a path allowlist and prompt-injection guards, and their progress streams live to the dashboard over an origin-checked WebSocket.

**🔗 Live demo:** [devhive-six.vercel.app](https://devhive-six.vercel.app) &nbsp;·&nbsp; **Sandbox repo:** [KeshabKayal/devhive-sandbox](https://github.com/KeshabKayal/devhive-sandbox) &nbsp;·&nbsp; **Example:** [a PR the agents wrote, reviewed and documented](https://github.com/KeshabKayal/devhive-sandbox/pull/6)

<p align="center">
  <a href="https://devhive-six.vercel.app"><img src="docs/screenshots/dashboard.png" alt="DevHive dashboard: a finished run in the pipeline (issue, pull request, review, docs), the live demo button, and recent agent jobs with duration and token usage" width="820" /></a>
</p>
<p align="center">
  <img src="docs/screenshots/recorded-run.png" alt="DevHive dashboard in dark theme replaying a recorded run: pull request 6 is open and the review agent is reading the diff" width="820" />
</p>
<p align="center"><sub>Both taken from the live site. Top: the dashboard after a run. Bottom: replaying a recorded run, dark theme.</sub></p>

---

## Features

- **🤖 Auto-PR Engineer.** An issue labelled `devhive` becomes a branch, a one-file commit and a pull request.
- **🔍 AI Code Reviewer.** Every opened or updated PR gets a structured review (assessment, issues with file, line and severity, suggested fixes), once per pushed commit.
- **📄 Auto-Documenter.** Every merged PR gets a comment with a Keep-a-Changelog entry, a README paragraph and developer notes, ready to copy in.
- **Live dashboard.** Real-time log stream, agent status and recent activity with duration and token usage. Read-only for visitors, full control with an admin token.
- **One-click public demo.** "Run live demo" opens a real PR on a sandbox repo, rate-limited per visitor and globally. "Watch a recorded run" replays a real saved run from the database, and becomes the main button when the live demo isn't available.
- **Production hardening.** Durable queue with retries and graceful draining, webhook dedupe, Gemini timeouts and backoff, env validation, structured logs, and CI running against a real Postgres.

## Architecture

```mermaid
flowchart LR
    subgraph GitHub
        GH[Repository events<br/>issues · pull_request]
        API[(GitHub REST API)]
    end

    subgraph Azure["Azure App Service: Node 22 container"]
        WH["POST /api/webhooks/github<br/>HMAC verify · dedupe"]
        SVC[JobService<br/>one transaction]
        W[JobWorker<br/>retries · heartbeat · drain]
        AG[Agents<br/>path guard · fenced prompts]
        WS[WebSocket hub<br/>origin check · redaction]
        REST[REST API<br/>public · admin]
    end

    subgraph Supabase["Supabase Postgres"]
        PGB[(pg-boss queue)]
        DB[(devhive.jobs<br/>webhook_deliveries<br/>llm_calls)]
    end

    GEM[Google Gemini]
    UI["React dashboard<br/>(Vercel)"]

    GH -- signed webhook --> WH --> SVC
    SVC -- "delivery + job + queue entry" --> DB
    SVC --> PGB
    PGB --> W --> AG
    AG -- prompt --> GEM
    AG -- "branch · commit · PR · review" --> API
    W -- status + metrics --> DB
    AG -- events --> WS
    WS <-->|wss| UI
    UI -- https --> REST
    REST --> DB
```

What happens when an issue is labelled:

```mermaid
sequenceDiagram
    participant GH as GitHub
    participant API as DevHive API
    participant PG as Postgres
    participant W as Worker
    participant AI as Gemini
    participant UI as Dashboard

    GH->>API: issues.labeled (X-Hub-Signature-256, X-GitHub-Delivery)
    API->>API: verify HMAC over raw body (constant time)
    API->>PG: BEGIN · insert delivery · insert job (dedupe key) · pg-boss send · COMMIT
    API-->>GH: 202 Accepted (200 if duplicate)
    PG-->>W: next job
    W->>UI: job:update running (WebSocket)
    W->>AI: system rules + issue as fenced JSON data
    AI-->>W: JSON with filename, code, prTitle, prBody
    W->>W: schema-validate · path allowlist
    W->>GH: create branch · commit file · open PR
    W->>PG: status, tokens, latency
    W->>UI: job:update succeeded + PR link
    GH->>API: pull_request.opened → code-review job (same pipeline)
```

## Tech decisions

| Decision | Why |
|---|---|
| **Durable queue (pg-boss on Postgres), not an in-memory array** | The host restarts the process on every deploy and settings change. With an in-memory queue, any job waiting or running at that moment was lost. pg-boss stores jobs in Postgres, retries with backoff, and uses heartbeats so a job from a crashed instance is picked up by the next one. Postgres was already needed for job history, so this adds no new infrastructure (unlike Redis plus BullMQ). |
| **One transaction for delivery + job + enqueue** | The webhook is acknowledged only after `webhook_deliveries`, `jobs` and the pg-boss entry are committed together (pg-boss `send()` runs on the same client). A failure leaves nothing behind, so redelivering the webhook from GitHub processes it normally. Redelivering one that succeeded does nothing. |
| **Idempotency at two levels** | `X-GitHub-Delivery` is a primary key, so redeliveries are no-ops. A partial unique index on a per-target dedupe key means *opened + assigned + labeled* for one issue start a single auto-PR, and each pushed commit is reviewed once. |
| **HMAC-SHA256 on the raw body, `timingSafeEqual`** | Anyone can POST to a public URL. The signature proves the request came from GitHub with the shared secret. It must be computed over the exact bytes received (re-serialized JSON changes whitespace and order). Constant-time comparison avoids leaking how many bytes matched. Malformed signatures return 401, never 500, and verification is only ever skipped in local development without a secret. |
| **WebSockets for the live log** | Agents emit many small events over tens of seconds. Push beats polling for latency and request count, and a socket gives one channel for logs, status and job updates. Connections are checked against the dashboard's origin. Visitors see full detail only for the demo repo, while admins authenticate over the socket, never in the URL. |
| **A container on Azure App Service for the API, Vercel for the dashboard** | The API needs a long-lived process for WebSockets and the queue worker, which serverless functions can't provide. The dashboard is static and fits a CDN. |
| **Deploy-safe workers** | During a deploy, App Service runs the old and new containers side by side. Each job runs under a Postgres advisory-lock lease, so the two don't execute it at the same time. Every PR, review and comment carries a job marker, and a retried job looks for what an earlier attempt already posted before posting again. If jobs wait 60 seconds and none is picked up, a watchdog replaces the queue worker. The platform's stop limit is checked at startup against the shutdown grace period. |
| **Opt-in label + path allowlist + fenced prompts** | Issue text is attacker-controlled input to an LLM that can write to the repo. The agent only runs on maintainer-labelled issues. Untrusted text is JSON-encoded inside markers with a random boundary, separate from the system instructions. The model's output is schema-validated, and its chosen path must pass an allowlist (no `.github/`, `.env*`, manifests, lockfiles or config). A test feeds a malicious issue to a fake model that fully complies with it, and checks that nothing outside the allowlist is written. |
| **Fine-grained PAT scoped to the sandbox repo** | Least privilege for a single-tenant demo: only Contents, Issues, Pull requests and (optionally) Webhooks, on selected repos. A GitHub App is the multi-tenant answer; see [Future work](#future-work). |
| **Fail-fast env validation (zod)** | A missing secret should stop the deploy with a clear list of problems, not surface later as a 500 or as signature checks silently disabled. |

## Security

- Webhook signatures verified on the raw body with constant-time comparison. The secret is mandatory outside development.
- Admin routes (create issue, connect webhook, list repos) require `X-Admin-Token`: compared in constant time, throttled on failure, and failing closed when unset. The token is not in the dashboard build: an admin types it in, and it is kept in `sessionStorage` until the tab closes.
- CORS and WebSocket origins restricted to `FRONTEND_URL`. Per-IP API rate limiting. Public demo limited per visitor and per day, enforced in Postgres. Visitor IPs are stored only as keyed hashes.
- Prompt-injection guards and a write-path allowlist on everything the model produces. Reviews and documentation comments are size-capped and their `@`-mentions defused.
- Structured JSON logs with secret-looking keys redacted. GitHub errors are mapped to safe messages.

## Local setup

Prerequisites: **Node 22.12+**, **Docker** (for Postgres), a [Gemini API key](https://aistudio.google.com/apikey).

```bash
git clone https://github.com/KeshabKayal/devhive.git && cd devhive
npm install
docker compose up -d                      # Postgres on localhost:5432

cp apps/backend/.env.example apps/backend/.env
#   set GEMINI_API_KEY. Optional: GITHUB_TOKEN (otherwise AI-only mode),
#   ADMIN_TOKEN, DEMO_REPO

npm run build:shared
npm run dev:backend                       # http://localhost:3001 (migrations run on start)
npm run dev:frontend                      # http://localhost:5173
```

To receive real GitHub webhooks locally, run `npm run smee -w backend`. It opens a fresh smee.io channel and forwards it to the API; point a test repo's webhook at the printed URL.

### Checks

```bash
npm run lint
npm run typecheck
npm test                                  # unit tests; integration tests skip without a database
TEST_DATABASE_URL=postgres://devhive:devhive@localhost:5432/devhive npm test   # + Postgres integration tests
npm run build
```

CI runs all of the above on every push and PR, with a Postgres service container.

### Review quality

`npm run eval` measures the code reviewer with a deterministic scorer. The 52 synthetic pull requests are split into a tuning set and a held-out set. On the held-out set (24 planted bugs) it catches 53% from the diff alone and 71% with `REVIEW_CONTEXT=on` (off by default), which adds related code from outside the diff but also raises more false alarms. Method, full results and limits: **[eval/README.md](eval/README.md)**.

## Deployment

API as a Docker image on Azure App Service, built, pushed to ghcr.io and deployed by GitHub Actions on every push to `main`. Dashboard on Vercel (`apps/frontend/vercel.json`), database on Supabase. The step-by-step checklist, with every value and which dashboard it goes in, is in **[docs/deployment.md](docs/deployment.md)**.

## API

| Method | Path | Access | Purpose |
|---|---|---|---|
| `GET` | `/api/health` | public | Liveness (App Service health check) |
| `GET` | `/api/ready` | public | Readiness: database reachable and worker picking up jobs (503 if not), with worker status |
| `GET` | `/api/config` | public | Demo availability and limits, and when a used-up daily AI quota resets |
| `GET` | `/api/jobs?limit=` | public* | Recent jobs (*details outside the demo repo hidden unless admin) |
| `GET` | `/api/demo/recording` | public | A finished demo run with its log, for the dashboard to replay (database only) |
| `POST` | `/api/demo/run` | public, rate-limited | Run the auto-PR agent on `DEMO_REPO` |
| `POST` | `/api/webhooks/github` | GitHub (HMAC) | Webhook intake |
| `GET` | `/api/admin/session` | admin | Validate the admin token |
| `GET` | `/api/github/user` · `/api/github/repos` | admin | Token identity, accessible repos |
| `GET` | `/api/github/webhooks/:owner/:repo` | admin | Webhook status for a repo |
| `POST` | `/api/github/webhooks/register` | admin | Point a repo's webhook at this API |
| `POST` | `/api/github/issues/create` | admin | Create an issue |

WebSocket (same host, `wss://`): server sends `hello`, `log`, `agent:status`, `job:update`; a client may send `{ "type": "auth", "token": "…" }` to receive the admin stream, answered with `auth:result`.

## Project structure

```
apps/
  backend/                 Express API, WebSocket hub, pg-boss worker
    src/
      config/env.ts        zod-validated configuration
      http/                webhook intake + HMAC, admin auth, visibility rules
      jobs/                routing + dedupe keys, transactional enqueue, worker, demo limits
      db/                  pool (TLS), forward-only migrations
      ai/                  Gemini client (timeout, backoff, metrics), prompt fencing
      agents/pathGuard.ts  write-path allowlist
      review/context.ts    related code from outside the diff, for reviews
      agents.ts            the three agents
      ws.ts                origin-checked, redacting WebSocket hub
    test/                  vitest unit tests + Postgres integration tests
  frontend/                React 19 + Vite dashboard
packages/
  shared/                  Types shared by API and dashboard (jobs, WebSocket protocol)
eval/                      Code-review evaluation: fixtures, scorer, runner, results
docs/                      Deployment checklist, screenshots
Dockerfile                 API image (multi-stage, non-root)
.github/workflows/ci.yml   CI/CD: checks → image → Azure deploy
```

## Future work

- **GitHub App instead of a PAT.** Per-installation, short-lived tokens and multi-repo/multi-tenant support. Permissions: Contents (R/W), Issues (R/W), Pull requests (R/W), Metadata (R). Events: Issues, Pull request. Webhook URL: `https://<api>/api/webhooks/github` with the app's webhook secret. Requires `@octokit/auth-app` and replacing the per-repo webhook registration with the app's single webhook.
- **Repository context retrieval.** Feed relevant existing files to the auto-PR agent instead of only the issue text.
- **Inline review suggestions.** Post line-level review comments and `suggestion` blocks instead of a single summary.
- **Metrics dashboard.** Cost per job (token pricing per model), success rate, p50/p95 latency.
