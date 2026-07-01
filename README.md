<p align="center">
  <img src="https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=fff" alt="TypeScript" />
  <img src="https://img.shields.io/badge/React_19-087EA4?logo=react&logoColor=fff" alt="React" />
  <img src="https://img.shields.io/badge/Express-000?logo=express&logoColor=fff" alt="Express" />
  <img src="https://img.shields.io/badge/Google_Gemini-886FBF?logo=googlegemini&logoColor=fff" alt="Gemini" />
  <img src="https://img.shields.io/badge/GitHub_API-181717?logo=github&logoColor=fff" alt="GitHub" />
  <img src="https://img.shields.io/badge/Vite_8-646CFF?logo=vite&logoColor=fff" alt="Vite" />
  <img src="https://img.shields.io/badge/WebSocket-010101?logo=socketdotio&logoColor=fff" alt="WebSocket" />
</p>

# 🐝 DevHive

**Autonomous SDLC Pipeline — from Issue to Deployed PR in under 30 seconds.**

DevHive is a full-stack AI-powered platform that automates the Software Development Lifecycle using three specialized agents backed by Google Gemini. It listens to real GitHub webhook events and autonomously writes code, reviews pull requests, and generates documentation — with a real-time dashboard to monitor everything as it happens.

---

## Table of Contents

- [Why DevHive?](#why-devhive)
- [Architecture](#architecture)
- [AI Agents](#ai-agents)
- [Dashboard](#dashboard)
- [Tech Stack](#tech-stack)
- [Getting Started](#getting-started)
- [Environment Variables](#environment-variables)
- [API Reference](#api-reference)
- [Project Structure](#project-structure)
- [Security](#security)
- [License](#license)

---

## Why DevHive?

Most developer workflow tools automate _one_ step. DevHive automates the entire loop:

| Without DevHive | With DevHive |
|---|---|
| Read issue → think → write code → commit → push → open PR | Issue assigned → **agent handles everything** |
| Wait for teammate to review PR | PR opened → **instant AI review posted** |
| Forget to update docs after merge | PR merged → **changelog & docs auto-generated** |

> The result: **~70% less manual workflow overhead** from issue creation to documented, reviewed code.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────┐
│                           DEVHIVE                                   │
│                 Autonomous SDLC Pipeline                            │
├─────────────┬──────────────┬──────────────┬─────────────────────────┤
│  Frontend   │   Backend    │  Shared Pkg  │   External Services     │
│  React 19 + │  Express +   │  TypeScript  │                         │
│  Vite 8     │  WebSocket   │  Types       │  • GitHub API (Octokit) │
│             │              │              │  • Gemini AI (Google)   │
│  TSX + CSS  │  TypeScript  │  TypeScript  │  • Smee.io (Tunneling) │
└─────────────┴──────────────┴──────────────┴─────────────────────────┘
```

### Data Flow

```
GitHub Event → Smee Tunnel → Express Webhook Handler → HMAC-SHA256 Verification
    → Job Queue (In-Memory) → Agent Dispatcher → Gemini AI → GitHub Write-Back
                                         ↓
                              WebSocket Broadcast → React Dashboard (Real-Time)
```

1. A GitHub event fires (issue opened, PR submitted, PR merged).
2. The webhook payload is tunneled through **Smee.io** to your local backend.
3. The server **verifies the HMAC-SHA256 signature**, resolves the event to a job type, and enqueues it.
4. The matching AI agent calls **Google Gemini**, generates its output, and writes results back to GitHub via **Octokit**.
5. Every step is **broadcast over WebSocket** to the React dashboard in real time.

---

## AI Agents

### 1. 🤖 Auto-PR Engineer (`auto-pr`)

| | |
|---|---|
| **Trigger** | Issue opened or assigned |
| **Action** | Reads issue title, body & comments → calls Gemini to generate TypeScript code → creates a new branch → commits the file → opens a Pull Request |
| **GitHub Ops** | `getIssueDetails` → `createBranch` → `createOrUpdateFile` → `createPullRequest` |

### 2. 🔍 AI Code Reviewer (`code-review`)

| | |
|---|---|
| **Trigger** | Pull Request opened or synchronized |
| **Action** | Fetches the full PR diff (up to 8,000 chars) → calls Gemini for structured code review → posts it as a GitHub PR review comment |
| **Review Output** | Overall assessment · line-by-line suggestions · positive observations · severity rating (🟢 / 🟡 / 🔴) |

### 3. 📄 Auto-Documenter (`auto-document`)

| | |
|---|---|
| **Trigger** | Pull Request merged |
| **Action** | Fetches merged diff → calls Gemini to generate a changelog entry, README paragraph, and developer notes → posts as a comment on the merged PR |
| **Coverage** | 100 % of merged PRs get auto-documented |

---

## Dashboard

The React frontend provides a real-time command center:

- **Live Log Streaming** — WebSocket-based feed with auto-scroll and auto-reconnect (3 s retry)
- **Repository Selector** — searchable dropdown loading up to 500 repos with branch & visibility info
- **Webhook Management** — one-click registration with status badges (Active / Not configured)
- **Agent Log Filtering** — filter by agent type: All · 🤖 Auto-PR · 🔍 Review · 📄 Docs
- **In-App Issue Creation** — full modal form with preset labels (bug, enhancement, docs, etc.) and success feedback with a direct GitHub link
- **Settings Panel** — GitHub token status, Smee URL, AI model, repo count
- **User Profile Badge** — avatar and username from the authenticated GitHub token
- **Status Indicator** — color-coded pulse animation (Idle / Working / Success / Error)

### Design

- **Dark theme** with indigo / purple accent gradients
- **Glassmorphism** headers and modal overlays
- **5 keyframe animations** — slideDown, fadeIn, scaleIn, pulse, spin
- **30+ CSS custom properties** — fully tokenized design system
- **Inter + JetBrains Mono** typography
- **Responsive** down to 768 px
- **Zero CSS framework dependencies** — 100 % vanilla CSS

---

## Tech Stack

| Layer | Technology | Version |
|---|---|---|
| Language | TypeScript | 5 / 6 |
| Frontend | React | 19.2 |
| Build Tool | Vite | 8.0 |
| Backend | Express.js | 4.18 |
| AI | Google Gemini (`gemini-2.5-flash-lite`) via `@google/genai` | 2.9 |
| GitHub API | Octokit REST | 22.0 |
| WebSocket | ws | 8.21 |
| Webhook Tunneling | Smee.io (`smee-client`) | 5.0 |
| Monorepo | npm Workspaces | native |
| Env Management | dotenv | 17.4 |

---

## Getting Started

### Prerequisites

- **Node.js** ≥ 18
- **npm** ≥ 9 (ships with Node 18+)
- A **Google Gemini API key** ([get one free at Google AI Studio](https://aistudio.google.com/apikey))
- A **GitHub Personal Access Token** (fine-grained, with _Contents_, _Pull Requests_, _Issues_, and _Webhooks_ permissions)

### 1. Clone & install

```bash
git clone https://github.com/KeshabKayal/devhive.git
cd devhive
npm install          # installs all 3 workspaces
```

### 2. Configure environment

```bash
cp apps/backend/.env.example apps/backend/.env
```

Edit `apps/backend/.env`:

```env
GEMINI_API_KEY=your-gemini-api-key
GITHUB_TOKEN=ghp_xxxx
GITHUB_WEBHOOK_SECRET=your-random-secret
```

### 3. Build the shared types package

```bash
npm run build:shared
```

### 4. Start development servers

Open **two terminals**:

```bash
# Terminal 1 — Backend (port 3001)
npm run dev:backend

# Terminal 2 — Frontend (port 5173)
npm run dev:frontend
```

### 5. (Optional) Connect real GitHub webhooks

Start the Smee tunnel to receive live webhook events on localhost:

```bash
cd apps/backend
npm run smee
```

Then register the webhook on your target repo via the dashboard or the API:

```bash
curl -X POST http://localhost:3001/api/github/webhooks/register \
  -H "Content-Type: application/json" \
  -d '{"owner":"your-username","repo":"your-repo","webhookUrl":"https://smee.io/YOUR_CHANNEL"}'
```

### 6. Test without GitHub

Use the mock endpoint to trigger the Auto-PR agent without any real webhook:

```bash
curl -X POST http://localhost:3001/api/mock/github \
  -H "Content-Type: application/json" \
  -d '{"owner":"your-username","repo":"your-repo"}'
```

---

## Environment Variables

| Variable | Required | Description |
|---|---|---|
| `GEMINI_API_KEY` | **Yes** | Google Gemini API key from [AI Studio](https://aistudio.google.com/apikey) |
| `GITHUB_TOKEN` | No* | GitHub fine-grained PAT. Without it, agents run in **AI-only mode** (no GitHub write-back). |
| `GITHUB_WEBHOOK_SECRET` | No* | HMAC secret for verifying real webhook payloads. Must match the secret configured in GitHub. |
| `SMEE_URL` | No | Custom Smee channel URL. Defaults to the one in `package.json`. |
| `PORT` | No | Backend port. Defaults to `3001`. |

> \* Required for full functionality (reading issues, posting reviews, creating PRs).

---

## API Reference

| Method | Route | Description |
|---|---|---|
| `GET` | `/api/health` | Health check with uptime |
| `POST` | `/api/webhooks/github` | Real GitHub webhook intake with HMAC-SHA256 verification |
| `POST` | `/api/mock/github` | Mock webhook trigger for local testing (accepts dynamic `{ owner, repo }`) |
| `GET` | `/api/github/repos` | List all accessible repositories (paginated, up to 500) |
| `GET` | `/api/github/user` | Authenticated user info (validates token) |
| `GET` | `/api/github/webhooks/:owner/:repo` | List webhooks on a repository |
| `POST` | `/api/github/webhooks/register` | Register a webhook on a repository |
| `POST` | `/api/github/issues/create` | Create a GitHub issue from the dashboard |
| `GET` | `/api/config/smee` | Return the configured Smee tunnel URL |

**WebSocket** — `ws://localhost:3001` — broadcasts 4 message types: `agent:status`, `job:created`, `job:completed`, `log`.

---

## Project Structure

```
devhive/
├── apps/
│   ├── backend/                    # Express + WebSocket server
│   │   └── src/
│   │       ├── index.ts            # Server entry, routes, HMAC verification
│   │       ├── agents.ts           # Agent orchestrator — dispatches 3 agent types
│   │       ├── ai.ts               # Gemini AI prompt engineering
│   │       ├── github.ts           # 12 Octokit functions (read + write)
│   │       ├── queue.ts            # In-memory job queue with serial processing
│   │       └── ws.ts               # WebSocket server + broadcast
│   └── frontend/                   # React + Vite dashboard
│       └── src/
│           ├── App.tsx             # Dashboard UI, state, WebSocket, modals
│           ├── index.css           # Full design system (800+ lines)
│           └── main.tsx            # React mount point
├── packages/
│   └── shared/                     # Shared TypeScript types & interfaces
│       └── src/
│           └── index.ts            # 9 interfaces + 4 type aliases
├── package.json                    # Root monorepo config (npm workspaces)
└── tsconfig.json                   # Root TypeScript config
```

---

## Security

- **HMAC-SHA256 signature verification** on all incoming webhooks using `crypto.timingSafeEqual()` — prevents payload forgery
- **Environment variable isolation** — all secrets (`GITHUB_TOKEN`, `GEMINI_API_KEY`, `GITHUB_WEBHOOK_SECRET`) live in `.env`, excluded from version control
- **Graceful degradation** — the system continues in AI-only mode when `GITHUB_TOKEN` is absent (no GitHub write-back, no data leaks)
- **CORS-enabled** for local development

---

## Contributing

1. Fork the repo
2. Create a feature branch (`git checkout -b feat/amazing-feature`)
3. Commit your changes (`git commit -m 'feat: add amazing feature'`)
4. Push to the branch (`git push origin feat/amazing-feature`)
5. Open a Pull Request — DevHive will review it for you 😉

---

## License

This project is open source and available under the [MIT License](LICENSE).

---

<p align="center">
  Built with 🤖 + ☕ by <a href="https://github.com/KeshabKayal">Keshab Kayal</a>
</p>
