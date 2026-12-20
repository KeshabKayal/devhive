import { Server as HttpServer } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import { WsMessage } from 'shared';

let wss: WebSocketServer | null = null;

export function initWebSocketServer(server: HttpServer) {
  wss = new WebSocketServer({ server });

  wss.on('connection', (ws) => {
    // eslint-disable-next-line no-console
    console.log('Client connected to WebSocket');
    
    ws.on('close', () => {
      // eslint-disable-next-line no-console
      console.log('Client disconnected from WebSocket');
    });
  });

  return wss;
}

export function broadcast(message: WsMessage) {
  if (!wss) return;
  const payload = JSON.stringify(message);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  }
}

/** Close every client with "going away" (1001) so browsers reconnect to the next instance. */
export async function closeWebSocketServer(): Promise<void> {
  if (!wss) return;
  for (const client of wss.clients) client.close(1001, 'Server restarting');
  const server = wss;
  wss = null;
  await new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      for (const client of server.clients) client.terminate();
      resolve();
    }, 2_000);
    t.unref();
    server.close(() => {
      clearTimeout(t);
      resolve();
    });
  });
}
