# Deployment checklist

DevHive runs as three hosted pieces plus GitHub:

| Piece | Host | Why |
|---|---|---|
| API + WebSocket + queue worker | **Render** (web service) | Needs a long-lived process for WebSockets and the pg-boss worker; serverless functions can't hold either. |
| Dashboard (static React build) | **Vercel** | Static hosting with a CDN; talks to the API over HTTPS/WSS. |
| Postgres (jobs, deliveries, metrics) | **Supabase** (free tier) | pg-boss needs real Postgres; jobs survive restarts and deploys. |
| LLM | **Google AI Studio** (Gemini) | Free tier is enough for the demo. |

Order: **0 → 1 → 2 → 3 → 4 → 5 → 6**. Each step lists exactly what to copy where.

---

## 0. Before you start

- [ ] **Revoke every credential that was ever committed**, even though history has been rewritten:
  - [ ] Gemini API keys: there were **two** (one in `.env`, an older one in `.env.example`). Delete both in [AI Studio](https://aistudio.google.com/apikey).
  - [ ] GitHub fine-grained PAT: delete it in GitHub → Settings → Developer settings → Fine-grained tokens.
  - [ ] Webhook secret: replaced in step 4; delete the old webhook if it still points at smee.io.
  - [ ] Stop using the old smee.io channel. Channels are public, so anyone with the URL can read the payloads.
- [ ] Force-push the rewritten history (commands are in the handoff notes, not in this repo).

## 1. Sandbox repository + label

- [ ] Create a **public** repo, e.g. `<you>/devhive-sandbox`, with a `main` branch, a README and an empty `src/` folder (add `src/.gitkeep`).
- [ ] Create a label named **`devhive`** (Issues → Labels → New label). The Auto-PR agent only acts on issues with this label.
- [ ] Note `owner/repo`; it becomes `DEMO_REPO`.

## 2. Credentials

### Gemini
- [ ] [AI Studio → API keys](https://aistudio.google.com/apikey) → Create API key → copy it as `GEMINI_API_KEY`.

### GitHub fine-grained personal access token (least privilege)
GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token:

| Setting | Value |
|---|---|
| Resource owner | your account |
| Expiration | 90 days (set a reminder to rotate) |
| Repository access | **Only select repositories** → the sandbox repo(s) only |
| Contents | Read and write (create branch, commit the generated file) |
| Pull requests | Read and write (open PRs, post reviews, read diffs) |
| Issues | Read and write (read issues and comments, post the docs comment, create issues from the dashboard) |
| Webhooks | Read and write (only needed for the dashboard's "Connect webhook" button; skip it if you configure the webhook by hand) |
| Metadata | Read-only (added automatically) |
| Everything else | No access. In particular **not** Workflows, Actions, Secrets or Administration. |

- [ ] Copy the token as `GITHUB_TOKEN`.

> The path guard already refuses writes to `.github/`, but leaving out the *Workflows* permission means GitHub itself would reject them too.

### Supabase Postgres
- [ ] Create a project. Pick the region closest to your Render region (the blueprint uses `singapore`; change either to match). Save the database password.
- [ ] Project → **Connect** → **Session pooler** → copy the URI and replace `[YOUR-PASSWORD]`. It looks like
  `postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres`
- [ ] Use it as `DATABASE_URL`.

> **Use the session pooler, port 5432.** Supabase's direct host is IPv6-only and Render's outbound network is IPv4. The transaction pooler (port 6543) breaks pg-boss, which needs session features (LISTEN/NOTIFY, advisory locks).
>
> TLS: `DATABASE_SSL=require` encrypts the connection. For certificate verification as well, download the CA from Supabase → Database settings → SSL, set `DATABASE_SSL=verify`, and paste the PEM into `DATABASE_CA_CERT` (literal `\n` line breaks are fine).
>
> Free Supabase projects pause after a week without activity. Open the project to resume it.

## 3. Dashboard on Vercel (first, so its URL exists)

- [ ] Vercel → Add New → Project → import the repo.
- [ ] **Root Directory: `apps/frontend`**. Leave framework and commands alone; `apps/frontend/vercel.json` sets them (it installs and builds from the monorepo root so the `shared` package is built first).
- [ ] Environment variables (Production and Preview):

| Variable | Value |
|---|---|
| `VITE_API_URL` | `https://devhive-api.onrender.com` (the Render URL from step 4; update and redeploy if the name differs) |

- [ ] Deploy and note the production URL, e.g. `https://devhive.vercel.app`. It becomes `FRONTEND_URL`.

## 4. API on Render

- [ ] Render → New → **Blueprint** → select the repo. `render.yaml` defines the `devhive-api` service (build, start, health check `/api/health`, 60 s shutdown grace, deploy only after CI passes).
- [ ] Fill in the prompted values:

| Variable | Value | Notes |
|---|---|---|
| `GEMINI_API_KEY` | from step 2 | |
| `GITHUB_TOKEN` | from step 2 | |
| `DATABASE_URL` | Supabase session-pooler URI | |
| `FRONTEND_URL` | Vercel URL from step 3 | Comma-separate to allow several origins. No trailing path. |
| `DEMO_REPO` | `owner/devhive-sandbox` | Empty disables the public demo. |

  Set automatically by the blueprint (no action needed): `NODE_ENV=production`, `NODE_VERSION=22.12.0`, `DATABASE_SSL=require`, `SHUTDOWN_GRACE_MS=45000`, `LOG_LEVEL=info`, `DEMO_REPO_BRANCH=main`.
  `PUBLIC_API_URL` is optional on Render: `RENDER_EXTERNAL_URL` is used automatically.

- [ ] **Generated by Render. Open the service → Environment and copy them:**
  - `GITHUB_WEBHOOK_SECRET` → goes into the GitHub webhook (step 5)
  - `ADMIN_TOKEN` → used to sign in as admin on the dashboard (keep it private)
- [ ] After the first deploy, check:
  - [ ] `https://<service>.onrender.com/api/health` → `{"status":"ok",...}`
  - [ ] `https://<service>.onrender.com/api/ready` → `{"status":"ready"}` (database reachable)
  - [ ] Logs show `Database ready`, `Job worker started`, `Backend server listening`
  - [ ] If it refuses to start, the log lists every missing or invalid variable.
- [ ] If the Render URL is not `devhive-api.onrender.com`, update `VITE_API_URL` in Vercel and redeploy.

## 5. GitHub webhook

Either way works. Both use the same URL and secret.

**A. From the dashboard:** open the Vercel URL → 🔒 → paste `ADMIN_TOKEN` → pick the sandbox repo → **Connect webhook**.

**B. By hand:** sandbox repo → Settings → Webhooks → Add webhook:

| Field | Value |
|---|---|
| Payload URL | `https://<service>.onrender.com/api/webhooks/github` |
| Content type | **`application/json`** |
| Secret | `GITHUB_WEBHOOK_SECRET` from Render |
| SSL verification | Enabled |
| Events | *Let me select individual events* → **Issues** and **Pull requests** only |
| Active | ✓ |

- [ ] GitHub sends a `ping`. Recent Deliveries should show **200**.

## 6. End-to-end smoke test

- [ ] Dashboard shows **● Live**.
- [ ] **Run live demo**: a job appears in Recent activity, the log streams, and a PR opens in the sandbox repo.
- [ ] That PR triggers a **code review** (a review comment appears on the PR).
- [ ] Merge the PR: an **auto-documentation** comment appears.
- [ ] Open an issue, add the `devhive` label: a PR opens for it. Without the label nothing happens (the delivery shows `ignored`).
- [ ] GitHub → Webhooks → Recent Deliveries: new events return **202**, and "Redeliver" returns **200 duplicate**.
- [ ] Click Run demo 4 times quickly: the 4th returns "Demo limit reached … try again in ~60 min".

---

## Free-tier behaviour

- **Render free instances sleep after ~15 minutes idle.** The next request takes ~30–60 s to wake. The dashboard retries its WebSocket with backoff. A GitHub webhook that arrives while the service sleeps may show as timed out (GitHub waits 10 s); use "Redeliver" and dedupe makes it safe. Options if this matters for the demo (your call; one is a paid upgrade):
  - Render **Starter** plan (paid) keeps the instance warm.
  - An external uptime monitor pinging `/api/health` every ~10 minutes (third-party service).
  - Open the dashboard a minute before showing it.
- **Gemini free tier** has per-minute limits. The client backs off on 429, and the queue runs one job at a time.
- **Supabase free tier** pauses after a week of inactivity.

## Rotating secrets

| Secret | Where to change | Then |
|---|---|---|
| `GITHUB_WEBHOOK_SECRET` | Render env | Update the webhook secret in GitHub (or Connect webhook again). |
| `ADMIN_TOKEN` | Render env | Sign in again on the dashboard. |
| `GITHUB_TOKEN` | New PAT in GitHub → Render env | Delete the old PAT. |
| `GEMINI_API_KEY` | New key in AI Studio → Render env | Delete the old key. |

Render redeploys automatically when env vars change. Jobs in flight are requeued.
