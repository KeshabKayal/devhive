import { QueueJob, WebhookPayload, JobType } from 'shared';
import { runAgentJob } from './agents.js';
import { broadcast } from './ws.js';

class InMemoryQueue {
  private queue: QueueJob[] = [];
  private processing: boolean = false;

  public enqueue(payload: WebhookPayload, type: JobType): string {
    const job: QueueJob = {
      id: `job-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
      type,
      payload,
      createdAt: new Date().toISOString(),
      status: 'QUEUED',
    };

    this.queue.push(job);
    
    broadcast({
      type: 'log',
      data: `Enqueued job: ${job.id} (${job.type})`,
    });

    this.processNext();
    return job.id;
  }

  private async processNext() {
    if (this.processing || this.queue.length === 0) {
      return;
    }

    this.processing = true;
    const job = this.queue.shift();

    if (job) {
      job.status = 'PROCESSING';
      broadcast({
        type: 'log',
        data: `Processing job: ${job.id}`,
      });

      try {
        await runAgentJob(job);
        job.status = 'DONE';
      } catch (error) {
        job.status = 'FAILED';
        broadcast({
          type: 'log',
          data: `Job failed: ${job.id} - ${error instanceof Error ? error.message : 'Unknown error'}`,
        });
      }
    }

    this.processing = false;
    this.processNext();
  }
}

export const queueManager = new InMemoryQueue();
