import { Octokit } from '@octokit/rest';

// ──────────────────────────────────────────────
// Octokit Client Setup
// ──────────────────────────────────────────────

const token = process.env.GITHUB_TOKEN;

function getOctokit(): Octokit {
  if (!token || token === 'your-github-pat-here') {
    throw new Error(
      'GITHUB_TOKEN is not configured. Add a GitHub Fine-grained PAT to apps/backend/.env'
    );
  }
  return new Octokit({ auth: token });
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
