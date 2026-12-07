// Pruebas de la capa de red del cliente (public/js/net.js) con un WebSocket falso.
// Verifican la ESPERA ASÍNCRONA CON LÍMITE DE TIEMPO (ack / reject / timeout / corte) y la reconexión.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';
import { sleep } from './helpers.js';

const require = createRequire(import.meta.url);
const rxjs = require(path.resolve('node_modules/rxjs/dist/bundles/rxjs.umd.min.js'));

class FakeWS {
  static CONNECTING = 0;
  static OPEN = 1;
  static instances = [];
  constructor(url) {
    this.url = url;
    this.readyState = 0;
    this.sent = [];
    FakeWS.instances.push(this);
    queueMicrotask(() => {
      this.readyState = 1;
      this.onopen?.();
    });
  }
  send(data) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  receive(obj) {
    this.onmessage?.({ data: JSON.stringify(obj) });
  }
}

const makeTarget = (extra = {}) => {
  const listeners = new Map();
  return {
    ...extra,
    listeners,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
};

globalThis.WebSocket = FakeWS;
globalThis.window = makeTarget({ rxjs });
globalThis.document = makeTarget({ visibilityState: 'visible' });
const { createConnection, OpError } = await import('../public/js/net.js');

const open = async (opts = {}) => {
  const conn = createConnection({ url: 'ws://fake/ws', room: 'ROOM1', name: 'Ana', ackTimeoutMs: 80, ...opts });
  await sleep(5);
  const ws = FakeWS.instances.at(-1);
  ws.receive({ type: 'joined', room: 'ROOM1', you: { id: 'me' }, snapshot: { version: 0, elements: [], history: [] }, users: [] });
  return { conn, ws };
};
const lastOp = (ws) => ws.sent.filter((m) => m.type === 'op').at(-1);
const opts = [];
after(() => opts.forEach((c) => c.close()));

test('al abrir el socket se envía join y el estado pasa a online al recibir joined', async () => {
  const conn = createConnection({ url: 'ws://fake/ws', room: 'ROOM1', name: 'Ana' });
  opts.push(conn);
  await sleep(5);
  const ws = FakeWS.instances.at(-1);
  assert.deepEqual(ws.sent[0], { type: 'join', room: 'ROOM1', name: 'Ana' });
  assert.equal(conn.status$.getValue(), 'connecting');
  ws.receive({ type: 'joined', room: 'ROOM1', you: {}, snapshot: {}, users: [] });
  assert.equal(conn.status$.getValue(), 'online');
  conn.close();
});

test('sendOp: se resuelve con el ack del servidor', async () => {
  const { conn, ws } = await open();
  const p = conn.sendOp({ kind: 'delete', id: 'abc-123' });
  const sent = lastOp(ws);
  ws.receive({ type: 'ack', opId: sent.opId, version: 7, rev: 2, conflict: null });
  assert.equal((await p).version, 7);
  conn.close();
});

test('sendOp: ignora acks de otras operaciones', async () => {
  const { conn, ws } = await open({ ackTimeoutMs: 60 });
  const p = conn.sendOp({ kind: 'delete', id: 'abc-123' });
  ws.receive({ type: 'ack', opId: 'otra-op', version: 1 });
  await assert.rejects(p, { name: 'TimeoutError' });
  conn.close();
});

test('sendOp: un reject del servidor se convierte en OpError con su código', async () => {
  const { conn, ws } = await open();
  const p = conn.sendOp({ kind: 'update', id: 'abc-123', patch: { x: 1 } });
  ws.receive({ type: 'reject', opId: lastOp(ws).opId, code: 'NOT_FOUND', message: 'El elemento no existe' });
  await assert.rejects(p, (e) => e instanceof OpError && e.code === 'NOT_FOUND' && /no existe/.test(e.message));
  conn.close();
});

test('TIMEOUT: si el servidor no confirma a tiempo la promesa se rechaza (TimeoutError)', async () => {
  const { conn } = await open({ ackTimeoutMs: 50 });
  const t0 = Date.now();
  await assert.rejects(conn.sendOp({ kind: 'delete', id: 'abc-123' }), { name: 'TimeoutError' });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed >= 45 && elapsed < 500, `tardó ${elapsed} ms`);
  conn.close();
});

test('corte de conexión antes del ack: la espera falla de inmediato (sin esperar al timeout)', async () => {
  const { conn, ws } = await open({ ackTimeoutMs: 5000 });
  const p = conn.sendOp({ kind: 'delete', id: 'abc-123' });
  const t0 = Date.now();
  ws.close();
  await assert.rejects(p, /perdió la conexión/);
  assert.ok(Date.now() - t0 < 200);
  conn.close();
});

test('sin sesión unida, sendOp falla enseguida', async () => {
  const conn = createConnection({ url: 'ws://fake/ws', room: 'ROOM1', name: 'Ana' });
  await assert.rejects(conn.sendOp({ kind: 'delete', id: 'abc-123' }), /Sin conexión/);
  conn.close();
});

test('RECONEXIÓN: tras un corte vuelve a conectar sola y repite join con la misma sala y nombre', async () => {
  const { conn, ws } = await open();
  const before = FakeWS.instances.length;
  ws.close();
  assert.equal(conn.status$.getValue(), 'reconnecting');
  await sleep(1100); // backoff inicial ≈ 500–800 ms
  assert.ok(FakeWS.instances.length > before, 'debería haber abierto un socket nuevo');
  const ws2 = FakeWS.instances.at(-1);
  assert.deepEqual(ws2.sent[0], { type: 'join', room: 'ROOM1', name: 'Ana' });
  ws2.receive({ type: 'joined', room: 'ROOM1', you: {}, snapshot: {}, users: [] });
  assert.equal(conn.status$.getValue(), 'online');
  conn.close();
});

test('close(): libera todo (estado closed, sin más reintentos)', async () => {
  const { conn, ws } = await open();
  conn.close();
  const n = FakeWS.instances.length;
  ws.onclose?.();
  await sleep(900);
  assert.equal(FakeWS.instances.length, n);
  assert.equal(conn.status$.getValue(), 'closed');
});

test('close(): remueve los listeners globales online y visibilitychange', async () => {
  const onlineBefore = window.listeners.get('online')?.size ?? 0;
  const visBefore = document.listeners.get('visibilitychange')?.size ?? 0;
  const { conn } = await open();
  assert.equal(window.listeners.get('online').size, onlineBefore + 1);
  assert.equal(document.listeners.get('visibilitychange').size, visBefore + 1);
  conn.close();
  assert.equal(window.listeners.get('online').size, onlineBefore);
  assert.equal(document.listeners.get('visibilitychange').size, visBefore);
});
