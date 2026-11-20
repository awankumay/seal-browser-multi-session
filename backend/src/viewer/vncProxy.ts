import net from 'node:net';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type WebSocket } from 'ws';
import { SESSION_ID_PATTERN } from '@seal-msb/shared';
import type { Logger } from '../logger.js';
import type { SessionManager } from '../sessions/manager.js';
import type { ViewerTokenStore } from './tokens.js';

export const VNC_PATH_RE = /^\/api\/sessions\/([^/]+)\/vnc$/;

export interface UpgradeAuth {
  /** Returns the admin session id for a valid dashboard cookie, else null. */
  adminSessionFromRequest(req: IncomingMessage): string | null;
  originAllowed(req: IncomingMessage): boolean;
}

interface Connection {
  ws: WebSocket;
  sock: net.Socket;
  sessionId: string;
  adminSessionId: string;
}

/**
 * Bridges an authenticated WebSocket (noVNC client) to the session's x11vnc
 * unix socket, i.e. what websockify does, but inside the backend so every
 * connection is checked against the dashboard login and a per-session ticket.
 */
export class VncProxy {
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024, perMessageDeflate: false });
  private readonly connections = new Set<Connection>();

  constructor(
    private readonly manager: SessionManager,
    private readonly tokens: ViewerTokenStore,
    private readonly auth: UpgradeAuth,
    private readonly logger: Logger,
  ) {
    manager.on('session-stopping', (id: string) => this.closeSession(id, 'session stopped'));
  }

  /** Returns true when the request was for the VNC endpoint (handled or rejected). */
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const match = VNC_PATH_RE.exec(url.pathname);
    if (!match) return false;
    // Valid IDs are plain [A-Za-z0-9_-], so the raw segment is checked as-is; decoding could throw before auth.
    const sessionId = match[1]!;
    const reject = (status: number, reason: string) => {
      this.logger.warn({ sessionId: SESSION_ID_PATTERN.test(sessionId) ? sessionId : '(invalid)', status, reason }, 'viewer connection rejected');
      socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
      socket.destroy();
    };
    if (!SESSION_ID_PATTERN.test(sessionId)) return (reject(400, 'Bad Request'), true);
    if (!this.auth.originAllowed(req)) return (reject(403, 'Forbidden'), true);
    const adminSessionId = this.auth.adminSessionFromRequest(req);
    if (!adminSessionId) return (reject(401, 'Unauthorized'), true);
    if (!this.tokens.consume(url.searchParams.get('token'), sessionId, adminSessionId)) return (reject(403, 'Forbidden'), true);
    const socketPath = this.manager.vncSocketPath(sessionId);
    if (!socketPath) return (reject(409, 'Conflict'), true);

    const sock = net.connect(socketPath);
    let connected = false;
    sock.once('error', (err) => {
      this.logger.warn({ sessionId, err: err.message }, 'VNC socket error');
      if (!connected) reject(502, 'Bad Gateway');
      sock.destroy();
    });
    sock.once('connect', () => {
      connected = true;
      this.wss.handleUpgrade(req, socket, head, (ws) => this.bridge(ws, sock, sessionId, adminSessionId));
    });
    return true;
  }

  closeSession(sessionId: string, reason: string): void {
    for (const c of this.connections) if (c.sessionId === sessionId) c.ws.close(1001, reason);
  }

  closeAdmin(adminSessionId: string): void {
    for (const c of this.connections) if (c.adminSessionId === adminSessionId) c.ws.close(1008, 'logged out');
  }

  closeAll(): void {
    for (const c of this.connections) c.ws.close(1001, 'server shutting down');
  }

  activeCount(sessionId?: string): number {
    return [...this.connections].filter((c) => !sessionId || c.sessionId === sessionId).length;
  }

  private bridge(ws: WebSocket, sock: net.Socket, sessionId: string, adminSessionId: string): void {
    const conn: Connection = { ws, sock, sessionId, adminSessionId };
    this.connections.add(conn);
    this.logger.info({ sessionId }, 'viewer connected');
    let lastTouch = 0;
    sock.on('data', (data) => {
      if (ws.readyState === ws.OPEN) ws.send(data);
    });
    ws.on('message', (data: Buffer | ArrayBuffer | Buffer[]) => {
      const now = Date.now();
      if (now - lastTouch > 5000) {
        lastTouch = now;
        this.manager.touch(sessionId);
      }
      sock.write(Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer));
    });
    const cleanup = () => {
      if (!this.connections.delete(conn)) return;
      sock.destroy();
      if (ws.readyState === ws.OPEN || ws.readyState === ws.CONNECTING) ws.close();
      this.logger.info({ sessionId }, 'viewer disconnected');
    };
    ws.on('close', cleanup);
    ws.on('error', cleanup);
    sock.on('close', cleanup);
  }
}
