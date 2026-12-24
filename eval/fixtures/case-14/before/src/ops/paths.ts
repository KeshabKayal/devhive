import { join } from 'node:path';

export const DUMP_DIR = process.env.DUMP_DIR ?? '/var/backups/app';
export const CURRENT_DUMP = join(DUMP_DIR, 'current.dump');
