import { QueueJob, AgentStatusUpdate } from 'shared';
import { broadcast } from './ws';
import {
  generateCodeForIssue,
  reviewPullRequest,
  generateDocumentation,
} from './ai';

export async function runAgentJob(job: QueueJob): Promise<void> {
  const agentId = `agent-${job.type}-${Math.floor(Math.random() * 1000)}`;

  const sendStatus = (status: AgentStatusUpdate['status'], message: string) => {
    broadcast({
      type: 'agent:status',
      data: {
        agentId,
        jobId: job.id,
        status,
        message,
        timestamp: new Date().toISOString(),
      },
    });
  };

  const sendLog = (message: string) => {
    broadcast({
      type: 'log',
      data: `[${job.type}] ${message}`,
    });
  };

  sendStatus('WORKING', 'Starting job processing');
  sendLog('Agent initialized. Connecting to Gemini AI...');

  const { issue, pull_request } = job.payload;

  try {
    if (job.type === 'auto-pr') {
      const title = issue?.title ?? 'Untitled Issue';
      const body = issue?.body ?? null;
      sendLog(`Analyzing issue: "${title}"`);
      sendLog('Calling Gemini to generate code and PR draft...');
      const aiResponse = await generateCodeForIssue(title, body);
      sendLog('--- AI Response ---');
      // Split by newline so each line appears as a separate log entry
      for (const line of aiResponse.split('\n')) {
        if (line.trim()) sendLog(line);
      }
      sendLog('--- End of AI Response ---');

    } else if (job.type === 'code-review') {
      const title = pull_request?.title ?? 'Untitled PR';
      const body = pull_request?.body ?? null;
      sendLog(`Reviewing PR: "${title}"`);
      sendLog('Calling Gemini to review code changes...');
      const aiResponse = await reviewPullRequest(title, body);
      sendLog('--- AI Review ---');
      for (const line of aiResponse.split('\n')) {
        if (line.trim()) sendLog(line);
      }
      sendLog('--- End of AI Review ---');

    } else if (job.type === 'auto-document') {
      const title = pull_request?.title ?? 'Untitled PR';
      const body = pull_request?.body ?? null;
      sendLog(`Documenting merged PR: "${title}"`);
      sendLog('Calling Gemini to generate documentation...');
      const aiResponse = await generateDocumentation(title, body);
      sendLog('--- AI Documentation ---');
      for (const line of aiResponse.split('\n')) {
        if (line.trim()) sendLog(line);
      }
      sendLog('--- End of AI Documentation ---');
    }

    sendLog('Job completed successfully.');
    sendStatus('SUCCESS', 'Completed job');

  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    sendLog(`ERROR: AI agent failed — ${errorMessage}`);
    sendStatus('ERROR', errorMessage);
    throw error;
  }
}
