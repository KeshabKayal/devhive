import { readLines } from '../files/readLines.js';
import { parseEvent } from './events.js';

export async function eventsPerUser(path: string): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for await (const line of readLines(path)) {
    const event = parseEvent(line);
    if (event) counts.set(event.userId, (counts.get(event.userId) ?? 0) + 1);
  }
  return counts;
}
