// Periferia imperativa del servidor: HTTP estático + WebSocket + heartbeat.
// Aquí NO hay reglas de negocio: cada mensaje se empuja al pipeline y las respuestas
// vuelven por `deliver`. Todo lo "decidido" ocurre en el núcleo funcional.
import http from 'node:http';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import { createPipeline } from './pipeline.js';
import { buildRoutes, resolveStatic, contentTypeFor } from './static.js';
import { MAX_MESSAGE_BYTES } from '../core/protocol.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..', '..');

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'Content-Security-Policy':
    "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'",
};

const MAX_MSGS_PER_SECOND = 120; // protección básica contra inundación por conexión
const MAX_BUFFERED_BYTES = 1024 * 1024; // consumidor lento: se desconecta

// Anti "cross-site WebSocket hijacking": si el navegador envía Origin, debe coincidir con el Host.
export const isAllowedOrigin = (origin, host) => {
  if (!origin) return true; // clientes no-navegador (pruebas, curl)
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
};

export const createApp = ({
  port = 3000,
  host = '127.0.0.1',
  publicDir = path.join(root, 'public'),
  coreDir = path.join(root, 'src', 'core'),
  rxjsFile = path.join(root, 'node_modules', 'rxjs', 'dist', 'bundles', 'rxjs.umd.min.js'),
  pipelineOptions = {},
  log = () => {},
} = {}) => {
  const routes = buildRoutes({ publicDir, coreDir, rxjsFile });
  const sockets = new Map(); // clientId -> WebSocket (estado de conexión: pertenece a la periferia)
  const startedAt = Date.now();

  // Efecto de salida: entrega un mensaje a una lista de clientes.
  const deliver = (recipients, message) => {
    const payload = JSON.stringify(message);
    for (const id of recipients) {
      const ws = sockets.get(id);
      if (!ws || ws.readyState !== WebSocket.OPEN) continue;
      if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
        ws.terminate();
        continue;
      }
      ws.send(payload, (error) => error && ws.terminate());
    }
  };

  const pipeline = createPipeline({ deliver, onError: (e) => log('error', e.message), ...pipelineOptions });

  // ---------- HTTP ----------
  const server = http.createServer(async (req, res) => {
    const send = (status, body, type = 'text/plain; charset=utf-8') => {
      res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...SECURITY_HEADERS });
      res.end(body);
    };
    if (req.method !== 'GET' && req.method !== 'HEAD') return send(405, 'Method Not Allowed');
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    if (pathname === '/healthz') return send(200, 'ok');
    if (pathname === '/metrics') {
      const body = { uptimeSeconds: Math.round((Date.now() - startedAt) / 1000), connections: sockets.size, ...pipeline.getMetrics() };
      return send(200, JSON.stringify(body, null, 2), 'application/json; charset=utf-8');
    }
    const file = resolveStatic(pathname, routes);
    if (!file) return send(404, 'Not found');
    try {
      const info = await stat(file);
      if (!info.isFile()) return send(404, 'Not found');
      res.writeHead(200, { 'Content-Type': contentTypeFor(file), 'Content-Length': info.size, 'Cache-Control': 'no-cache', ...SECURITY_HEADERS });
      if (req.method === 'HEAD') return res.end();
      createReadStream(file).on('error', () => res.destroy()).pipe(res);
    } catch {
      send(404, 'Not found');
    }
  });

  // ---------- WebSocket ----------
  const wss = new WebSocketServer({
    server,
    path: '/ws',
    maxPayload: MAX_MESSAGE_BYTES,
    verifyClient: ({ origin, req }) => isAllowedOrigin(origin, req.headers.host),
  });

  wss.on('connection', (ws) => {
    const clientId = randomBytes(8).toString('hex');
    sockets.set(clientId, ws);
    ws.isAlive = true;
    let windowStart = Date.now();
    let windowCount = 0;
    log('connect', clientId);

    ws.on('pong', () => {
      ws.isAlive = true;
    });

    ws.on('message', (data, isBinary) => {
      const now = Date.now();
      if (now - windowStart >= 1000) {
        windowStart = now;
        windowCount = 0;
      }
      if (++windowCount > MAX_MSGS_PER_SECOND) return ws.close(1008, 'Demasiados mensajes');
      pipeline.push({ type: 'message', clientId, raw: isBinary ? null : data.toString(), now });
    });

    ws.on('close', () => {
      sockets.delete(clientId);
      pipeline.push({ type: 'disconnect', clientId, now: Date.now() });
      log('disconnect', clientId);
    });

    ws.on('error', () => ws.terminate());
  });

  // Heartbeat: detecta conexiones muertas (móvil sin red, túnel caído) y las libera.
  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.isAlive) {
        ws.terminate();
        continue;
      }
      ws.isAlive = false;
      ws.ping();
    }
  }, 30_000);
  heartbeat.unref();

  const listen = () =>
    new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, host, () => {
        server.off('error', reject);
        resolve(server.address().port);
      });
    });

  // Cierre ordenado: libera el heartbeat, las suscripciones RxJS y las conexiones.
  const close = () =>
    new Promise((resolve) => {
      clearInterval(heartbeat);
      pipeline.dispose();
      for (const ws of wss.clients) ws.terminate();
      wss.close(() => server.close(() => resolve()));
      server.closeAllConnections?.();
    });

  return { server, wss, pipeline, listen, close };
};
