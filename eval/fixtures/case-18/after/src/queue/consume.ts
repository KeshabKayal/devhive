export interface Queue<T> {
  next(): Promise<T | null>;
}

export async function consume<T>(
  queue: Queue<T>,
  handle: (job: T) => Promise<void>,
  options: { concurrency: number },
): Promise<void> {
  const worker = async () => {
    for (let job = await queue.next(); job !== null; job = await queue.next()) await handle(job);
  };
  await Promise.all(Array.from({ length: options.concurrency }, worker));
}
