import type { AgentStatusUpdate, QueueJob } from 'shared';
import { broadcast } from './ws.js';
import { generateCodeForIssue, reviewPullRequest, reviewContextTokens, generateDocumentation } from './ai.js';
import {
  isGitHubConfigured,
  getIssueDetails,
  getPullRequestDiff,
  repositoryFiles,
  postIssueComment,
  postPRReview,
  createBranch,
  createOrUpdateFile,
  createPullRequest,
  findOpenPullRequest,
  findReviewWithMarker,
  findCommentWithMarker,
  jobMarker,
} from './github.js';
import { checkWritablePath } from './agents/pathGuard.js';
import { buildReviewContext, type ContextSnippet } from './review/context.js';
import { NonRetryableError } from './errors.js';
import { errorMessage } from './logger.js';
import { publicErrorMessage } from './ai/errors.js';
import type { AgentContext, AgentResult } from './jobs/worker.js';

/** Lines of model output echoed to the live log (the full text goes to GitHub). */
const MAX_ECHO_LINES = 60;

/** Repository context is optional: past this, review the diff alone. */
const CONTEXT_TIMEOUT_MS = 20_000;

function parseRepo(fullName: string): { owner: string; repo: string } {
  const [owner, repo] = fullName.split('/');
  if (!owner || !repo) throw new NonRetryableError(`Invalid repository name: ${fullName}`);
  return { owner, repo };
}

export async function runAgentJob(job: QueueJob, { signal, onLlmCall, onLog }: AgentContext): Promise<AgentResult> {
  const agentId = `agent-${job.type}-${job.id.slice(0, 8)}`;
  const call = { signal, onCall: onLlmCall };
  const useGitHub = isGitHubConfigured();
  let resultUrl: string | null = null;
  // Every message is tagged with its repository so the WebSocket layer can redact it for public viewers.
  const scope = { repo: job.payload.repository.full_name };

  const sendStatus = (status: AgentStatusUpdate['status'], message: string) => {
    broadcast({
      type: 'agent:status',
      data: { agentId, jobId: job.id, status, message, timestamp: new Date().toISOString() },
    }, scope);
  };
  const sendLog = (message: string) => {
    const line = `[${job.type}] ${message}`;
    broadcast({ type: 'log', data: line, jobId: job.id }, scope);
    onLog?.(line);
  };
  const echo = (text: string) => {
    const lines = text.split('\n').filter((l) => l.trim());
    for (const line of lines.slice(0, MAX_ECHO_LINES)) sendLog(`   ${line}`);
    if (lines.length > MAX_ECHO_LINES) sendLog(`   … ${lines.length - MAX_ECHO_LINES} more lines`);
  };

  sendStatus('WORKING', job.attempt > 1 ? `Retrying (attempt ${job.attempt})` : 'Starting job');
  sendLog(`Agent initialized (attempt ${job.attempt}).`);
  if (!useGitHub) sendLog('⚠️ GITHUB_TOKEN not configured: AI-only mode (no GitHub write-back)');

  const { issue, pull_request, repository } = job.payload;
  const { owner, repo } = parseRepo(repository.full_name);
  const marker = jobMarker(job.id);
  const done = (url: string) => {
    sendLog(`✅ Already done by an earlier attempt: ${url}`);
    sendStatus('SUCCESS', 'Completed job (found result of an earlier attempt)');
    return { resultUrl: url };
  };

  try {
    if (job.type === 'auto-pr') {
      const issueNumber = issue?.number;
      const isDemo = job.source === 'demo';
      let input: { title: string; body: string | null; comments?: string[] } = {
        title: issue?.title ?? 'Untitled issue',
        body: issue?.body ?? null,
      };

      if (useGitHub && issueNumber && !isDemo) {
        sendLog(`Fetching issue #${issueNumber} from GitHub...`);
        try {
          input = await getIssueDetails(owner, repo, issueNumber);
          sendLog(`Fetched issue with ${input.comments?.length ?? 0} comment(s).`);
        } catch (err) {
          sendLog(`⚠️ Could not fetch issue from GitHub: ${errorMessage(err)}`);
        }
      }

      const branchName = isDemo ? `devhive/demo-${job.id.slice(0, 8)}` : `devhive/issue-${issueNumber}`;
      // A retry (e.g. after a deploy interrupted the first attempt) must not open a second PR.
      if (useGitHub && job.attempt > 1) {
        const existing = await findOpenPullRequest(owner, repo, branchName);
        if (existing) return done(existing);
      }

      sendLog(`Analyzing issue: "${input.title}"`);
      sendLog('Calling Gemini to generate code and a PR draft...');
      signal.throwIfAborted();
      const result = await generateCodeForIssue(input, call);
      signal.throwIfAborted();

      // The model picked this path after reading third-party text: verify before writing anything.
      const check = checkWritablePath(result.filename);
      if (!check.ok) {
        sendLog(`🛡️ Refused to write "${result.filename}": ${check.reason}`);
        throw new NonRetryableError(`path guard rejected "${result.filename}": ${check.reason}`);
      }

      sendLog(`📁 File: ${check.path}`);
      sendLog(`📝 PR Title: ${result.prTitle}`);
      echo(result.code);

      if (useGitHub) {
        const reference = isDemo ? 'a DevHive demo run' : `#${issueNumber}`;
        sendLog(`🔀 Creating branch: ${branchName}`);
        try {
          await createBranch(owner, repo, repository.default_branch, branchName);
          sendLog('✅ Branch created.');
        } catch (err) {
          if (!errorMessage(err).includes('Reference already exists')) throw err;
          sendLog('Branch already exists, pushing to it.');
        }

        signal.throwIfAborted();
        sendLog(`📤 Pushing ${check.path}...`);
        const commitUrl = await createOrUpdateFile(
          owner,
          repo,
          check.path,
          result.code,
          `${result.prTitle}\n\nGenerated by DevHive AI for ${reference}`,
          branchName,
        );
        sendLog(`✅ File committed: ${commitUrl}`);

        sendLog('🔃 Opening pull request...');
        try {
          const pr = await createPullRequest(
            owner,
            repo,
            result.prTitle,
            `${result.prBody}\n\n---\n🤖 _Generated by DevHive AI for ${reference}._\n${marker}`,
            branchName,
            repository.default_branch,
          );
          sendLog(`🎉 PR created: ${pr.url}`);
          resultUrl = pr.url;
        } catch (err) {
          if (!errorMessage(err).includes('A pull request already exists')) throw err;
          const existing = await findOpenPullRequest(owner, repo, branchName).catch(() => null);
          sendLog(`✅ A PR already exists for ${branchName}; the new commit was pushed to it.`);
          resultUrl = existing ?? (commitUrl || null);
        }
      }
    } else if (job.type === 'code-review' || job.type === 'auto-document') {
      const prNumber = pull_request?.number;
      const input: { title: string; body: string | null; diff?: string; context?: ContextSnippet[] } = {
        title: pull_request?.title ?? 'Untitled PR',
        body: pull_request?.body ?? null,
      };

      if (useGitHub && prNumber) {
        sendLog(`Fetching diff for PR #${prNumber}...`);
        try {
          input.diff = await getPullRequestDiff(owner, repo, prNumber);
          sendLog(`Fetched diff (${input.diff.length} chars).`);
        } catch (err) {
          sendLog(`⚠️ Could not fetch diff: ${errorMessage(err)}`);
        }
      }

      const isReview = job.type === 'code-review';
      // Never post the same review/doc comment twice: look for this job's marker first.
      if (useGitHub && prNumber) {
        const existing = isReview
          ? await findReviewWithMarker(owner, repo, prNumber, marker)
          : await findCommentWithMarker(owner, repo, prNumber, marker);
        if (existing) return done(existing);
      }

      const headSha = pull_request?.head?.sha;
      const contextTokens = reviewContextTokens();
      if (isReview && useGitHub && input.diff && headSha && contextTokens > 0) {
        try {
          const files = await repositoryFiles(owner, repo, headSha, AbortSignal.any([signal, AbortSignal.timeout(CONTEXT_TIMEOUT_MS)]));
          input.context = await buildReviewContext(input.diff, files, { maxTokens: contextTokens });
          sendLog(`Found ${input.context.length} related snippet(s) outside the diff.`);
        } catch (err) {
          signal.throwIfAborted();
          sendLog(`⚠️ Could not load related code, reviewing the diff only: ${errorMessage(err)}`);
        }
      }

      sendLog(`${isReview ? 'Reviewing' : 'Documenting merged'} PR: "${input.title}"`);
      sendLog(`Calling Gemini to ${isReview ? 'review the changes' : 'generate documentation'}...`);
      signal.throwIfAborted();
      const text = isReview ? await reviewPullRequest(input, call) : await generateDocumentation(input, call);
      signal.throwIfAborted();
      echo(text);

      if (useGitHub && prNumber) {
        sendLog(isReview ? '📝 Posting review to GitHub...' : '📄 Posting documentation to GitHub...');
        resultUrl = isReview
          ? await postPRReview(owner, repo, prNumber, `## 🤖 DevHive AI Code Review\n\n${text}\n\n${marker}`)
          : await postIssueComment(owner, repo, prNumber, `## 📚 DevHive Auto-Documentation\n\n${text}\n\n${marker}`);
        sendLog(`✅ Posted: ${resultUrl}`);
      }
    }

    sendLog('Job completed successfully.');
    sendStatus('SUCCESS', 'Completed job');
    return { resultUrl };
  } catch (error) {
    // Visitors get a short message; the worker logs the full error server-side.
    const message = publicErrorMessage(error);
    sendLog(`ERROR: ${message}`);
    sendStatus('ERROR', message);
    throw error;
  }
}
