import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { installProcessHandlers } from '../src/process.js';
import { createLogger } from '../src/logger.js';

function setup() {
  const proc = new EventEmitter();
  const lines: string[] = [];
  const logger = createLogger({ write: (l) => lines.push(l) });
  const shutdown = vi.fn();
  installProcessHandlers({ logger, shutdown, proc: proc as unknown as NodeJS.Process });
  return { proc, lines, shutdown };
}

describe('installProcessHandlers', () => {
  it('logs an unhandled rejection with its stack and shuts down with exit code 1', () => {
    const { proc, lines, shutdown } = setup();
    proc.emit('unhandledRejection', new Error('boom'));
    expect(shutdown).toHaveBeenCalledWith('unhandledRejection', 1);
    const entry = JSON.parse(lines[0]!);
    expect(entry).toMatchObject({ level: 'error', msg: 'Fatal: unhandledRejection', error: 'boom' });
    expect(entry.stack).toContain('Error: boom');
  });

  it('handles uncaught exceptions the same way', () => {
    const { proc, shutdown } = setup();
    proc.emit('uncaughtException', new Error('kaboom'));
    expect(shutdown).toHaveBeenCalledWith('uncaughtException', 1);
  });

  it('only starts one shutdown when errors pile up', () => {
    const { proc, lines, shutdown } = setup();
    proc.emit('unhandledRejection', new Error('one'));
    proc.emit('uncaughtException', new Error('two'));
    expect(shutdown).toHaveBeenCalledTimes(1);
    expect(lines).toHaveLength(2); // both are still logged
  });

  it('shuts down cleanly (exit 0) on SIGTERM and SIGINT', () => {
    const { proc, shutdown } = setup();
    proc.emit('SIGTERM');
    proc.emit('SIGINT');
    expect(shutdown).toHaveBeenNthCalledWith(1, 'SIGTERM', 0);
    expect(shutdown).toHaveBeenNthCalledWith(2, 'SIGINT', 0);
  });

  it('logs non-Error rejection reasons', () => {
    const { proc, lines } = setup();
    proc.emit('unhandledRejection', 'plain string');
    expect(JSON.parse(lines[0]!).error).toBe('plain string');
  });
});
