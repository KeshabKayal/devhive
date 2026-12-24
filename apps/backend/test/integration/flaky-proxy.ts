import net from 'node:net';
import type { AddressInfo } from 'node:net';

/**
 * A TCP proxy in front of Postgres that can fail the way a cloud network does.
 *
 * - `freeze()`: existing connections stay open but carry nothing any more (a NAT or
 *   pooler that dropped them silently). New connections work.
 * - `thaw()`: they come back to life and deliver, late, what was sent meanwhile.
 * - `refuse(true)`: new connections are closed at once (pooler out of client slots).
 * - `cut()`: existing connections are reset, which the client does notice.
 */
export async function startFlakyProxy(target: { host: string; port: number }) {
  const live = new Set<{ client: net.Socket; upstream: net.Socket; frozen: boolean; held: Array<() => void> }>();
  let refusing = false;
  const server = net.createServer((client) => {
    if (refusing) {
      client.destroy();
      return;
    }
    const upstream = net.connect(target.port, target.host);
    const link = { client, upstream, frozen: false, held: [] as Array<() => void> };
    live.add(link);
    const forward = (to: net.Socket) => (d: Buffer) => {
      if (link.frozen) link.held.push(() => to.write(d));
      else to.write(d);
    };
    client.on('data', forward(upstream));
    upstream.on('data', forward(client));
    const close = () => {
      if (link.frozen && !client.destroyed && upstream.destroyed) return; // the client must not notice
      live.delete(link);
      client.destroy();
      upstream.destroy();
    };
    for (const s of [client, upstream]) {
      s.on('error', () => {});
      s.on('close', close);
    }
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    port: (server.address() as AddressInfo).port,
    connections: () => live.size,
    freeze() {
      for (const l of live) l.frozen = true;
      return live.size;
    },
    thaw() {
      for (const l of live) {
        l.frozen = false;
        for (const send of l.held.splice(0)) send();
      }
    },
    refuse(on: boolean) {
      refusing = on;
    },
    cut() {
      for (const l of [...live]) l.client.resetAndDestroy();
    },
    async close() {
      for (const l of [...live]) {
        l.client.destroy();
        l.upstream.destroy();
      }
      await new Promise((r) => server.close(r));
    },
  };
}

/** The same database URL, through the proxy. */
export function viaProxy(url: string, port: number): string {
  const u = new URL(url);
  u.hostname = '127.0.0.1';
  u.port = String(port);
  return u.toString();
}
