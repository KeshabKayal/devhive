import { QueueJob, AgentStatusUpdate } from 'shared';
import { broadcast } from './ws';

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
  sendLog('Agent initialized and received job.');

  // Simulate work
  await new Promise((resolve) => setTimeout(resolve, 2000));
  
  sendLog('Analyzing repository context...');
  await new Promise((resolve) => setTimeout(resolve, 2000));

  if (job.type === 'auto-pr') {
    sendLog('Drafting pull request for assigned issue...');
  } else if (job.type === 'code-review') {
    sendLog('Reviewing code diffs and adding comments...');
  } else if (job.type === 'auto-document') {
    sendLog('Updating documentation based on merged PR...');
  }

  await new Promise((resolve) => setTimeout(resolve, 2000));
  
  sendLog('Job finished successfully.');
  sendStatus('SUCCESS', 'Completed job');
}
