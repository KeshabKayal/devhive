import { Octokit } from '@octokit/rest';
import type { RepoFiles } from './review/context.js';

// ──────────────────────────────────────────────
// Octokit Client Setup
// ──────────────────────────────────────────────

let octokit: Octokit | null = null;

export function isGitHubConfigured(): boolean {
  return Boolean(process.env.GITHUB_TOKEN);
}

function getOctokit(): Octokit {
  const token = process.env.GITHUB_TOKEN;
  if (!token) {
    throw new Error('GITHUB_TOKEN is not configured. Add a fine-grained PAT to apps/backend/.env');
  }
  octokit ??= new Octokit({ auth: token, userAgent: 'devhive', request: { timeout: 20_000 } });
  return octokit;
}

// ──────────────────────────────────────────────
// Read helpers
// ──────────────────────────────────────────────

/**
 * Fetch full issue details (title, body, comments).
 */
export async function getIssueDetails(
  owner: string,
  repo: string,
  issueNumber: number,
): Promise<{ title: string; body: string | null; comments: string[] }> {
  const octokit = getOctokit();

  const { data: issue } = await octokit.issues.get({
    owner,
    repo,
    issue_number: issueNumber,
  });

  const { data: comments } = await octokit.issues.listComments({
    owner,
    repo,
    issue_number: issueNumber,
    per_page: 20,
  });

  return {
    title: issue.title,
    body: issue.body ?? null,
    comments: comments.map((c) => `@${c.user?.login}: ${c.body ?? ''}`),
  };
}

/**
 * Fetch the actual code diff for a Pull Request.
 */
export async function getPullRequestDiff(
  owner: string,
  repo: string,
  prNumber: number,
): Promise<string> {
  const octokit = getOctokit();

  const { data } = await octokit.pulls.get({
    owner,
    repo,
    pull_number: prNumber,
    mediaType: { format: 'diff' },
  });

  // When format=diff, data is returned as a string
  return data as unknown as string;
}

const MAX_CONTEXT_FILE_BYTES = 100_000;
const BLOBS_PER_QUERY = 40;

/**
 * Read access to a repository at one commit: the file list in one request, then
 * contents in batches by blob id. Symlinks and submodules are left out.
 */
export async function repositoryFiles(owner: string, repo: string, sha: string, signal?: AbortSignal): Promise<RepoFiles> {
  const octokit = getOctokit();
  const { data } = await octokit.git.getTree({ owner, repo, tree_sha: sha, recursive: 'true', request: { signal } });
  const blobs = new Map<string, string>();
  for (const { path, type, mode, size, sha: oid } of data.tree) {
    if (type === 'blob' && mode !== '120000' && path && oid && (size ?? 0) <= MAX_CONTEXT_FILE_BYTES) blobs.set(path, oid);
  }

  return {
    paths: [...blobs.keys()],
    async read(paths) {
      const wanted = paths.filter((path) => blobs.has(path));
      const contents = new Map<string, string>();
      for (let i = 0; i < wanted.length; i += BLOBS_PER_QUERY) {
        const batch = wanted.slice(i, i + BLOBS_PER_QUERY);
        const variables = batch.map((_, n) => `$o${n}: GitObjectID!`).join(', ');
        const fields = batch.map((_, n) => `f${n}: object(oid: $o${n}) { ... on Blob { text isTruncated } }`).join(' ');
        const { repository } = await octokit.graphql<{
          repository: Record<string, { text?: string | null; isTruncated?: boolean } | null>;
        }>(`query($owner: String!, $repo: String!, ${variables}) { repository(owner: $owner, name: $repo) { ${fields} } }`, {
          owner,
          repo,
          ...Object.fromEntries(batch.map((path, n) => [`o${n}`, blobs.get(path)])),
          request: { signal },
        });
        batch.forEach((path, n) => {
          const blob = repository[`f${n}`];
          if (typeof blob?.text === 'string' && !blob.isTruncated) contents.set(path, blob.text);
        });
      }
      return contents;
    },
  };
}

// ──────────────────────────────────────────────
// Write helpers
// ──────────────────────────────────────────────

/**
 * Post a comment on an issue (PRs are also issues in GitHub).
 */
export async function postIssueComment(
  owner: string,
  repo: string,
  issueNumber: number,
  body: string,
): Promise<string> {
  const octokit = getOctokit();

  const { data } = await octokit.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body,
  });

  return data.html_url;
}

/**
 * Submit a PR review comment (appears as a review, not a plain comment).
 */
export async function postPRReview(
  owner: string,
  repo: string,
  prNumber: number,
  body: string,
): Promise<string> {
  const octokit = getOctokit();

  const { data } = await octokit.pulls.createReview({
    owner,
    repo,
    pull_number: prNumber,
    body,
    event: 'COMMENT', // APPROVE, REQUEST_CHANGES, or COMMENT
  });

  return data.html_url;
}

/**
 * Create a new branch from the latest commit of a base branch.
 */
export async function createBranch(
  owner: string,
  repo: string,
  baseBranch: string,
  newBranch: string,
): Promise<void> {
  const octokit = getOctokit();

  // Get the SHA of the base branch's latest commit
  const { data: ref } = await octokit.git.getRef({
    owner,
    repo,
    ref: `heads/${baseBranch}`,
  });

  // Create new branch pointing to that SHA
  await octokit.git.createRef({
    owner,
    repo,
    ref: `refs/heads/${newBranch}`,
    sha: ref.object.sha,
  });
}

/**
 * Create or update a single file on a branch.
 */
export async function createOrUpdateFile(
  owner: string,
  repo: string,
  path: string,
  content: string,
  commitMessage: string,
  branch: string,
): Promise<string> {
  const octokit = getOctokit();

  // Check if file exists (to get its SHA for updates)
  let existingSha: string | undefined;
  try {
    const { data } = await octokit.repos.getContent({
      owner,
      repo,
      path,
      ref: branch,
    });
    if (!Array.isArray(data) && data.type === 'file') {
      existingSha = data.sha;
    }
  } catch {
    // File doesn't exist yet — that's fine, we'll create it
  }

  const { data } = await octokit.repos.createOrUpdateFileContents({
    owner,
    repo,
    path,
    message: commitMessage,
    content: Buffer.from(content).toString('base64'),
    branch,
    ...(existingSha ? { sha: existingSha } : {}),
  });

  return data.commit.html_url ?? '';
}

/**
 * Open a Pull Request from head → base.
 */
export async function createPullRequest(
  owner: string,
  repo: string,
  title: string,
  body: string,
  head: string,
  base: string,
): Promise<{ number: number; url: string }> {
  const octokit = getOctokit();

  const { data } = await octokit.pulls.create({
    owner,
    repo,
    title,
    body,
    head,
    base,
  });

  return { number: data.number, url: data.html_url };
}

// ──────────────────────────────────────────────
// Idempotency helpers
// A job interrupted by a deploy is retried. These let a retry find what the
// earlier attempt already wrote instead of writing it twice.
// ──────────────────────────────────────────────

/** Invisible marker appended to everything DevHive posts, tying it to one job. */
export function jobMarker(jobId: string): string {
  return `<!-- devhive-job:${jobId} -->`;
}

/** URL of the open PR whose head is `branch`, if any. */
export async function findOpenPullRequest(owner: string, repo: string, branch: string): Promise<string | null> {
  const { data } = await getOctokit().pulls.list({ owner, repo, head: `${owner}:${branch}`, state: 'open', per_page: 1 });
  return data[0]?.html_url ?? null;
}

/** URL of a review on the PR whose body carries `marker`, if any. */
export async function findReviewWithMarker(owner: string, repo: string, prNumber: number, marker: string): Promise<string | null> {
  const octokit = getOctokit();
  const reviews = await octokit.paginate(octokit.pulls.listReviews, { owner, repo, pull_number: prNumber, per_page: 100 });
  return reviews.find((r) => r.body?.includes(marker))?.html_url ?? null;
}

/** URL of a comment on the issue/PR whose body carries `marker`, if any. */
export async function findCommentWithMarker(owner: string, repo: string, issueNumber: number, marker: string): Promise<string | null> {
  const octokit = getOctokit();
  const comments = await octokit.paginate(octokit.issues.listComments, { owner, repo, issue_number: issueNumber, per_page: 100 });
  return comments.find((c) => c.body?.includes(marker))?.html_url ?? null;
}

/**
 * Create a new GitHub issue on the specified repository.
 */
export async function createIssue(
  owner: string,
  repo: string,
  title: string,
  body: string,
  labels?: string[],
): Promise<{ number: number; url: string }> {
  const octokit = getOctokit();

  const { data } = await octokit.issues.create({
    owner,
    repo,
    title,
    body,
    ...(labels && labels.length > 0 ? { labels } : {}),
  });

  return { number: data.number, url: data.html_url };
}

// ──────────────────────────────────────────────
// Repository discovery
// ──────────────────────────────────────────────

/**
 * List the repositories the configured token can access (scope the PAT to the demo repos).
 */
export async function listRepositories(): Promise<
  Array<{ full_name: string; name: string; owner: string; default_branch: string; private: boolean }>
> {
  const octokit = getOctokit();

  const repos: Array<{ full_name: string; name: string; owner: string; default_branch: string; private: boolean }> = [];
  let page = 1;

  while (page <= 5) { // Cap at 5 pages (500 repos) to avoid long waits
    const { data } = await octokit.repos.listForAuthenticatedUser({
      per_page: 100,
      page,
      sort: 'updated',
      direction: 'desc',
    });

    if (data.length === 0) break;

    for (const r of data) {
      repos.push({
        full_name: r.full_name,
        name: r.name,
        owner: r.owner.login,
        default_branch: r.default_branch ?? 'main',
        private: r.private,
      });
    }

    page++;
  }

  return repos;
}

// ──────────────────────────────────────────────
// Webhook management
// ──────────────────────────────────────────────

/**
 * List all webhooks on a repository.
 */
export async function listWebhooks(
  owner: string,
  repo: string,
): Promise<Array<{ id: number; url: string; active: boolean; events: string[] }>> {
  const octokit = getOctokit();

  const { data } = await octokit.repos.listWebhooks({ owner, repo });

  return data.map((hook) => ({
    id: hook.id,
    url: hook.config.url ?? '',
    active: hook.active,
    events: hook.events ?? [],
  }));
}

/**
 * Register a webhook on a repository pointing at this API.
 */
export async function registerWebhook(
  owner: string,
  repo: string,
  webhookUrl: string,
  secret: string,
): Promise<{ id: number; url: string }> {
  const octokit = getOctokit();

  const { data } = await octokit.repos.createWebhook({
    owner,
    repo,
    config: {
      url: webhookUrl,
      content_type: 'json',
      secret,
    },
    events: ['issues', 'pull_request'],
    active: true,
  });

  return { id: data.id, url: data.config.url ?? '' };
}

/**
 * Get info about the authenticated user (to verify token works).
 */
export async function getTokenInfo(): Promise<{ login: string; name: string | null; avatar_url: string }> {
  const octokit = getOctokit();
  const { data } = await octokit.users.getAuthenticated();
  return { login: data.login, name: data.name ?? null, avatar_url: data.avatar_url };
}
