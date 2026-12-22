# Deployment checklist

DevHive runs as four hosted pieces plus GitHub:

| Piece | Host | Why |
|---|---|---|
| API + WebSocket + queue worker (Docker image) | **Azure App Service** (Linux, existing B1 plan `shared-linux-b1`, resource group `portfolio-rg`, East Asia) | A long-lived container holds WebSockets and the pg-boss worker. Always On keeps it warm. |
| Container image | **GitHub Container Registry** (`ghcr.io/<owner>/devhive-api`) | Built and pushed by CI on every push to `main`. |
| Dashboard (static React build) | **Vercel** | Static hosting on a CDN. It talks to the API over HTTPS/WSS. |
| Postgres (jobs, deliveries, metrics) | **Supabase**, Singapore | pg-boss needs real Postgres. Jobs survive restarts and deploys. East Asia ↔ Singapore adds roughly 35 ms per query, which is fine for this workload. |

No new paid service: the B1 plan already exists, and the other services stay on free tiers.

> **Shared plan.** `shared-linux-b1` also hosts another API. Both apps share the plan's 1 vCPU and 1.75 GB RAM. DevHive runs one job at a time and idles at about 100 MB. `NODE_OPTIONS` below caps its heap, so a bad job can't starve the other app.

Order: **0 → 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8**. Each step says exactly what to copy where.

---

## 0. Before you start

- [ ] Every credential that was ever committed is revoked: both Gemini keys, the old GitHub PAT and the old webhook secret.
- [ ] The rewritten history is pushed, and the repo's **Actions** tab shows the `CI/CD` workflow.

## 1. Sandbox repository + label

- [ ] Create a **public** repo, e.g. `<you>/devhive-sandbox`, with a `main` branch, a README and an empty `src/` folder (add `src/.gitkeep`).
- [ ] Create a label named **`devhive`** (Issues → Labels → New label). The Auto-PR agent only acts on issues that carry it.
- [ ] Note `owner/repo`. It becomes `DEMO_REPO`.

## 2. Credentials

### Gemini
- [ ] [AI Studio → API keys](https://aistudio.google.com/apikey) → Create API key → `GEMINI_API_KEY`.

### GitHub fine-grained personal access token (least privilege)
GitHub → Settings → Developer settings → Personal access tokens → **Fine-grained tokens** → Generate new token:

| Setting | Value |
|---|---|
| Resource owner | your account |
| Expiration | 90 days (set a reminder to rotate it) |
| Repository access | **Only select repositories** → the sandbox repo(s) only |
| Contents | Read and write (create the branch, commit the generated file) |
| Pull requests | Read and write (open PRs, post reviews, read diffs) |
| Issues | Read and write (read issues, post the docs comment, create issues from the dashboard) |
| Webhooks | Read and write (only for the dashboard's "Connect webhook" button; skip it if you add the webhook by hand) |
| Metadata | Read-only (added automatically) |
| Everything else | No access. In particular **not** Workflows, Actions, Secrets or Administration. |

- [ ] Copy the token → `GITHUB_TOKEN`.

### Supabase Postgres (Singapore)
- [ ] Project → **Connect** → **Session pooler** → copy the URI and replace `[YOUR-PASSWORD]`:
  `postgresql://postgres.<ref>:<password>@aws-0-ap-southeast-1.pooler.supabase.com:5432/postgres`
- [ ] → `DATABASE_URL`.

> **Use the session pooler on port 5432.** The direct host is IPv6-only, and App Service's outbound traffic is IPv4. The transaction pooler (port 6543) breaks pg-boss, and it also breaks the job lease that stops overlapping containers from running a job twice. Both need session features: LISTEN/NOTIFY and advisory locks.
>
> `DATABASE_SSL=require` encrypts the connection. To verify the certificate as well, download the CA (Supabase → Database settings → SSL), set `DATABASE_SSL=verify`, and paste the PEM into `DATABASE_CA_CERT`. Literal `\n` line breaks are fine.
>
> Free Supabase projects pause after a week with no activity. Open the project to resume it.

### Secrets you generate yourself
Run these locally, then paste the output straight into Azure (step 5). Don't save it in a file in the repo.

```bash
openssl rand -hex 32      # → GITHUB_WEBHOOK_SECRET (also goes into the GitHub webhook, step 8)
openssl rand -base64 32   # → ADMIN_TOKEN (you paste it into the dashboard to unlock admin)
```

## 3. Publish the first image

App Service needs an image to pull before you create the app.

- [ ] Push to `main`, or run **Actions → CI/CD → Run workflow** on `main`. The `deploy` job finishes with the notice *"Deploy skipped: AZURE_WEBAPP_PUBLISH_PROFILE is not set"*. That's expected for now.
- [ ] Your GitHub profile → **Packages** → `devhive-api` now exists.
- [ ] Choose how App Service pulls it:
  - **Option A (simplest):** Package settings → Change visibility → **Public**. The image contains no configuration or secrets (`.dockerignore` is an allowlist and the image only reads env vars at runtime), so making it public is safe.
  - **Option B (private package):** create a **classic** PAT with only `read:packages` (fine-grained PATs don't work with the container registry). Use it for the three `DOCKER_REGISTRY_SERVER_*` settings in step 5.

## 4. Create the Web App

**Portal:** Create a resource → **Web App**:

| Field | Value |
|---|---|
| Resource group | `portfolio-rg` |
| Name | e.g. `devhive-api` → this is `AZURE_WEBAPP_NAME` |
| Publish | **Container** |
| Operating system | **Linux** |
| Region | **East Asia** (must match the plan) |
| Linux plan | **`shared-linux-b1`** |
| Container → Image source | **Other container registries** |
| Access type | Public (option A) or Private (option B, with registry `https://ghcr.io` and the read-only PAT) |
| Image and tag | `ghcr.io/<owner-lowercase>/devhive-api:latest` |
| Startup command | *(empty; the image's CMD is used)* |

**Or the Azure CLI** (option A shown; for option B add `--container-registry-user <github-user> --container-registry-password <read:packages PAT>`):

```bash
az webapp create -g portfolio-rg -p shared-linux-b1 -n devhive-api \
  --container-image-name ghcr.io/<owner-lowercase>/devhive-api:latest \
  --container-registry-url https://ghcr.io
```

- [ ] Copy the app's host name from **Overview → Default domain**. New apps get a **unique** default host name such as `devhive-api-a1b2c3d4e5f6g7h8.eastasia-01.azurewebsites.net`, **not** `devhive-api.azurewebsites.net`. That host name is `<api-host>` everywhere in this guide. Don't build it from the app's name.

## 5. App settings

**Settings → Environment variables → App settings → + Add**, one row per variable, then **Apply**. Every name is exact and case-sensitive.

### Secrets

| Name | Value | Source |
|---|---|---|
| `GEMINI_API_KEY` | Gemini API key | Step 2, AI Studio |
| `GITHUB_TOKEN` | Fine-grained PAT | Step 2, GitHub |
| `DATABASE_URL` | Session-pooler URI (port 5432) | Step 2, Supabase |
| `GITHUB_WEBHOOK_SECRET` | 64 hex chars | Step 2, `openssl rand -hex 32` |
| `ADMIN_TOKEN` | ≥ 24 chars | Step 2, `openssl rand -base64 32` |

### Configuration

| Name | Value | Why |
|---|---|---|
| `NODE_ENV` | `production` | Strict validation. Also baked into the image. |
| `WEBSITES_PORT` | `8080` | The container listens on 8080. Without this, Azure may probe port 80 and mark the container as failed to start. |
| `FRONTEND_URL` | `https://<your-app>.vercel.app` | CORS and the WebSocket origin check. No trailing slash. Comma-separate several origins. Fill in after step 7, then **Apply**. |
| `DEMO_REPO` | `<you>/devhive-sandbox` | Repo the public "Run demo" button opens PRs on. Empty disables the demo. |
| `DEMO_REPO_BRANCH` | `main` | |
| `DATABASE_SSL` | `require` | Or `verify` together with `DATABASE_CA_CERT`. |
| `SHUTDOWN_GRACE_MS` | `60000` | A running job gets 60 s to finish after SIGTERM, then it is aborted and requeued. |
| `WEBSITES_CONTAINER_STOP_TIME_LIMIT` | `90` | **Required.** Azure SIGKILLs the container this many seconds after SIGTERM. The default is **5 s**, which would kill jobs mid-write. It must be ≥ `SHUTDOWN_GRACE_MS` + 15 s (here 75 s); the app refuses to start if it is shorter. Maximum 120. |
| `TRUST_PROXY` | `1` | One proxy hop (the App Service front end), so `req.ip` is the real client. The app strips the `:port` Azure appends to X-Forwarded-For. |
| `LOG_LEVEL` | `info` | |
| `GEMINI_MODEL` | *(optional)* | Defaults to `gemini-3.5-flash-lite`. Set it only to use another model. Older IDs such as `gemini-2.5-flash-lite` return 404 for new API keys. |
| `NODE_OPTIONS` | `--max-old-space-size=384` | Caps the heap on the shared plan. |
| `WEBSITES_ENABLE_APP_SERVICE_STORAGE` | `false` | The app keeps no files. All state lives in Postgres. |
| `WEBSITE_WEBDEPLOY_USE_SCM` | `true` | Required by `azure/webapps-deploy` before you download a publish profile for a Linux app. |

Leave out `PORT` (the image sets 8080) and `PUBLIC_API_URL`: the webhook URL is derived from `WEBSITE_HOSTNAME`, which Azure sets. Set `PUBLIC_API_URL` only if you add a custom domain.

### Only for option B (private image)

| Name | Value |
|---|---|
| `DOCKER_REGISTRY_SERVER_URL` | `https://ghcr.io` |
| `DOCKER_REGISTRY_SERVER_USERNAME` | your GitHub username |
| `DOCKER_REGISTRY_SERVER_PASSWORD` | the classic PAT with only `read:packages` |

These three are used only for pulling the image; Azure doesn't pass them to the container.

> Type secrets into the portal rather than the CLI, so they don't end up in shell history. Non-secret settings can go in one command:
> ```bash
> az webapp config appsettings set -g portfolio-rg -n devhive-api --settings \
>   NODE_ENV=production WEBSITES_PORT=8080 DEMO_REPO_BRANCH=main DATABASE_SSL=require \
>   SHUTDOWN_GRACE_MS=60000 WEBSITES_CONTAINER_STOP_TIME_LIMIT=90 TRUST_PROXY=1 LOG_LEVEL=info \
>   NODE_OPTIONS=--max-old-space-size=384 WEBSITES_ENABLE_APP_SERVICE_STORAGE=false WEBSITE_WEBDEPLOY_USE_SCM=true
> ```

## 6. Platform settings

**Settings → Configuration → General settings:**

| Setting | Value | Why |
|---|---|---|
| **Web sockets** | **On** | The live dashboard feed. |
| **Always on** | **On** | Without it the app unloads after about 20 min idle, which drops the queue worker and makes the first visit slow. Included in B1. |
| HTTPS Only | On | |
| Minimum inbound TLS version | 1.2 | |
| HTTP version | 1.1 | Use 1.1 for WebSocket upgrades. |
| FTP state | Disabled | |
| SCM Basic Auth Publishing Credentials | **On** | Needed to download and use the publish profile (step 7). |
| Session affinity (ARR) | Off | Single instance, so no sticky sessions are needed. |

**Monitoring → Health check:** Enable → path **`/api/health`** → Save.

**Monitoring → App Service logs:** Application logging **File System**, retention 3 days. This makes the container's JSON logs appear in **Log stream**.

The same settings with the CLI:

```bash
az webapp update -g portfolio-rg -n devhive-api --https-only true
az webapp config set -g portfolio-rg -n devhive-api \
  --web-sockets-enabled true --always-on true --http20-enabled false \
  --min-tls-version 1.2 --ftps-state Disabled \
  --generic-configurations '{"healthCheckPath": "/api/health"}'
az webapp log config -g portfolio-rg -n devhive-api --docker-container-logging filesystem
```

- [ ] Restart the app. In **Log stream**, check for:
  - `Database ready`, then `Job worker started`, then `Backend server listening` (`"port":8080`)
  - **No** warning about `WEBSITES_CONTAINER_STOP_TIME_LIMIT is not visible`. If it appears, re-check that setting in step 5.
  - If the app refuses to start, the log lists every missing or invalid variable.
- [ ] `https://<api-host>/api/health` → `{"status":"ok",...}` and `https://<api-host>/api/ready` → `{"status":"ready"}`.

## 7. Continuous deployment + dashboard

### GitHub Actions
- [ ] Web App → **Overview → Download publish profile**. Treat the file as a password and delete it after this step.
- [ ] Repo → Settings → Secrets and variables → Actions:
  - **Secrets** → New: `AZURE_WEBAPP_PUBLISH_PROFILE` = the entire XML content of that file
  - **Variables** → New: `AZURE_WEBAPP_NAME` = `devhive-api` (the Web App's **name**, not its host name)
  - **Variables** → New, *optional*: `AZURE_WEBAPP_HOSTNAME` = `<api-host>`, or your custom domain. Without it, the workflow reads the host name from the publish profile's `destinationAppUrl`, which already holds the unique default domain. Set it if you add a custom domain, or if the deploy job fails with *"App host name unknown"*.
- [ ] Actions → CI/CD → Run workflow (on `main`). The `deploy` job works out the app URL (it logs `App URL: https://<api-host> (from the …)`), deploys `ghcr.io/<owner>/devhive-api:<commit sha>`, then waits until `https://<api-host>/api/health` answers. Check that the logged URL matches **Overview → Default domain**.

Each later push to `main` runs checks → image → deploy. Azure starts the new container next to the old one, waits for it to warm up, switches traffic, then sends SIGTERM to the old one, which has 90 s to drain:

- A running job finishes within `SHUTDOWN_GRACE_MS`, or it is requeued.
- A Postgres lease stops both containers from running the same job at the same time.
- Every GitHub write carries a job marker, so a retried job finds what an earlier attempt already posted instead of posting it twice.

### Vercel (dashboard)
- [ ] Vercel → Add New → Project → import the repo → **Root Directory: `apps/frontend`**. `vercel.json` provides the build settings.
- [ ] Environment variables (Production and Preview):

| Name | Value |
|---|---|
| `VITE_API_URL` | `https://<api-host>` (no trailing slash) |
| `VITE_WS_URL` | *(optional; defaults to `VITE_API_URL` with `https` → `wss`)* |

- [ ] Deploy. Then put the Vercel URL into the Azure app setting `FRONTEND_URL` (step 5) and Apply. Applying restarts the app.

## 8. GitHub webhook

Either way works; both use the same URL and secret.

**A. From the dashboard:** open the Vercel URL → 🔒 → paste `ADMIN_TOKEN` → pick the sandbox repo → **Connect webhook**.

**B. By hand:** sandbox repo → Settings → Webhooks → Add webhook:

| Field | Value |
|---|---|
| Payload URL | `https://<api-host>/api/webhooks/github` |
| Content type | **`application/json`** |
| Secret | the `GITHUB_WEBHOOK_SECRET` value from step 2 |
| SSL verification | Enabled |
| Events | *Let me select individual events* → **Issues** and **Pull requests** only |
| Active | ✓ |

- [ ] GitHub sends a `ping`. **Recent Deliveries** shows **200**.

## Smoke test

- [ ] The dashboard shows **● Live** (WebSockets are working through App Service).
- [ ] **Run live demo**: a job appears under Recent activity, the log streams, and a PR opens in the sandbox repo.
- [ ] That PR gets a **code review**. Merge it, and an **auto-documentation** comment appears.
- [ ] Open an issue and add the `devhive` label: a PR opens. Without the label nothing happens (the delivery is logged as `ignored`).
- [ ] Webhook **Recent Deliveries**: new events return **202**, and **Redeliver** returns **200** `{"status":"duplicate"}`.
- [ ] **Per-IP limit behind Azure:** click Run demo 4 times from one browser. The 4th returns *"Demo limit reached … try again in ~60 min"*. If it never triggers, X-Forwarded-For handling is broken.
- [ ] **CORS:** `curl -sI -H "Origin: https://evil.example" https://<api-host>/api/config` shows no `Access-Control-Allow-Origin` header.
- [ ] **Deploy during a job:** start a demo run and push a trivial commit to `main` straight away. When the deploy finishes, the job has either succeeded or been retried once (`attempt 2` in the log). The sandbox repo has **one** PR and **one** review for it.
- [ ] **Signature check:** `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'X-GitHub-Event: ping' -H 'X-Hub-Signature-256: sha256=00' -d '{}' https://<api-host>/api/webhooks/github` prints `401`.

## Operations

- **Logs:** Web App → Log stream, or `az webapp log tail -g portfolio-rg -n devhive-api`.
- **Roll back:** Deployment Center → set the image tag to an earlier commit SHA, or re-run an older CI/CD run's `deploy` job.
- **Changing app settings restarts the container.** Running jobs drain or requeue just as they do during a deploy.
- **Supabase free tier** pauses after a week without activity. **Gemini free tier** has per-minute limits: the client backs off on 429, and the queue runs one job at a time.

## Rotating secrets

| Secret | Where to change | Then |
|---|---|---|
| `GITHUB_WEBHOOK_SECRET` | Azure app setting | Update the webhook secret in GitHub, or Connect webhook again. |
| `ADMIN_TOKEN` | Azure app setting | Unlock the dashboard again. |
| `GITHUB_TOKEN` | New PAT in GitHub → Azure app setting | Delete the old PAT. |
| `GEMINI_API_KEY` | New key in AI Studio → Azure app setting | Delete the old key. |
| Publish profile | Web App → Overview → **Reset publish profile** | Download it again and update the `AZURE_WEBAPP_PUBLISH_PROFILE` secret. |

If you add a custom domain later, set `AZURE_WEBAPP_HOSTNAME` (repository variable) and `PUBLIC_API_URL` (app setting) to it, and update `VITE_API_URL` in Vercel and the webhook URL.
