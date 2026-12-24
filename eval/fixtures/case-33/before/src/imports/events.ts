import { EventEmitter } from 'node:events';

export interface Progress {
  importId: string;
  accountId: string;
  done: number;
  total: number;
}

export const importEvents = new EventEmitter<{ progress: [Progress] }>();
importEvents.setMaxListeners(0);
