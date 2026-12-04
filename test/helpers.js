// Utilidades compartidas por las pruebas.
import { WebSocket } from 'ws';

// Congela un objeto en profundidad: cualquier mutación accidental del núcleo lanzaría TypeError (modo estricto ESM).
export const deepFreeze = (obj) => {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    Object.values(obj).forEach(deepFreeze);
  }
  return obj;
};

export const alice = { id: 'c-alice', name: 'Ana' };
export const bob = { id: 'c-bob', name: 'Beto' };

export const rect = (id, extra = {}) => ({
  id,
  type: 'rect',
  x: 10,
  y: 20,
  w: 100,
  h: 50,
  color: '#e63946',
  fill: null,
  width: 3,
  ...extra,
});

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Cliente WebSocket de prueba con cola de mensajes y esperas con límite de tiempo.
export const connectClient = (port, { origin, path = '/ws' } = {}) =>
  new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, origin ? { origin } : undefined);
    const inbox = [];
    const waiters = [];
    ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      const i = waiters.findIndex((w) => w.pred(msg));
      if (i >= 0) {
        const [w] = waiters.splice(i, 1);
        clearTimeout(w.timer);
        w.resolve(msg);
      } else inbox.push(msg);
    });
    const client = {
      ws,
      inbox,
      send: (obj) => ws.send(typeof obj === 'string' ? obj : JSON.stringify(obj)),
      // Espera (con timeout) un mensaje que cumpla el predicado; primero revisa lo ya recibido.
      waitFor: (pred, ms = 1500) => {
        const test = typeof pred === 'string' ? (m) => m.type === pred : pred;
        const i = inbox.findIndex(test);
        if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
        return new Promise((res, rej) => {
          const timer = setTimeout(() => rej(new Error('Timeout esperando mensaje')), ms);
          waiters.push({ pred: test, resolve: res, timer });
        });
      },
      close: () =>
        new Promise((res) => {
          if (ws.readyState === WebSocket.CLOSED) return res();
          ws.once('close', res);
          ws.close();
        }),
    };
    ws.once('open', () => resolve(client));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, r) => reject(new Error(`HTTP ${r.statusCode}`)));
  });

export const join = async (client, room, name) => {
  client.send({ type: 'join', room, name });
  return client.waitFor('joined');
};
