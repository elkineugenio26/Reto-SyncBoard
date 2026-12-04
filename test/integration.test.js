// Pruebas de integración: servidor real + clientes WebSocket reales (ws).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server/app.js';
import { connectClient, join, rect, sleep } from './helpers.js';

let app;
let port;
before(async () => {
  app = createApp({ port: 0, pipelineOptions: { presenceMs: 20, cursorMs: 20 } });
  port = await app.listen();
});
after(() => app.close());

const get = (path) =>
  new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path }, (res) => {
      let body = '';
      res.on('data', (c) => (body += c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    }).on('error', reject);
  });

const add = (c, opId, id, extra) => c.send({ type: 'op', opId, op: { kind: 'add', element: rect(id, extra) } });

test('dos clientes en la misma sala: ven las operaciones del otro y el ack es solo del autor', async () => {
  const a = await connectClient(port);
  const b = await connectClient(port);
  await join(a, 'INTEG1', 'Ana');
  const joinedB = await join(b, 'INTEG1', 'Beto');
  assert.equal(joinedB.users.length, 2);
  const presenceA = await a.waitFor((m) => m.type === 'presence' && m.users.length === 2);
  assert.ok(presenceA);

  add(a, 'op1', 'integ-el-01');
  const [opB, opA, ack] = await Promise.all([
    b.waitFor('op'), a.waitFor('op'), a.waitFor('ack'),
  ]);
  assert.equal(opB.event.element.createdBy, 'Ana');
  assert.equal(opA.event.version, opB.event.version);
  assert.equal(ack.opId, 'op1');
  assert.equal(b.inbox.filter((m) => m.type === 'ack').length, 0);
  await Promise.all([a.close(), b.close()]);
});

test('aislamiento entre salas', async () => {
  const a = await connectClient(port);
  const b = await connectClient(port);
  await join(a, 'ROOM-X', 'Ana');
  await join(b, 'ROOM-Y', 'Beto');
  add(a, 'op1', 'iso-el-0001');
  await a.waitFor('ack');
  a.send({ type: 'cursor', x: 5, y: 5 });
  await sleep(100);
  assert.equal(b.inbox.filter((m) => m.type === 'op' || m.type === 'cursor').length, 0);
  await Promise.all([a.close(), b.close()]);
});

test('RECONEXIÓN: al volver (nueva conexión) se recibe el estado vigente completo', async () => {
  const a = await connectClient(port);
  await join(a, 'RECON', 'Ana');
  add(a, 'op1', 'rec-el-0001');
  add(a, 'op2', 'rec-el-0002', { x: 300 });
  await a.waitFor((m) => m.type === 'ack' && m.opId === 'op2');
  await a.close();

  const b = await connectClient(port);
  await join(b, 'OTRA', 'Beto'); // otra sala mientras tanto
  const a2 = await connectClient(port);
  const back = await join(a2, 'RECON', 'Ana');
  assert.equal(back.snapshot.version, 2);
  assert.deepEqual(back.snapshot.elements.map((e) => e.id), ['rec-el-0001', 'rec-el-0002']);
  assert.equal(back.snapshot.history.length, 2);
  assert.equal(back.snapshot.history[0].by.name, 'Ana');
  await Promise.all([a2.close(), b.close()]);
});

test('CONFLICTO: dos usuarios mueven el mismo elemento a la vez → estado coherente y conflicto marcado', async () => {
  const a = await connectClient(port);
  const b = await connectClient(port);
  await join(a, 'CONF', 'Ana');
  await join(b, 'CONF', 'Beto');
  add(a, 'op0', 'conf-el-001');
  await a.waitFor((m) => m.type === 'ack');
  await b.waitFor('op');

  // Ambos parten de rev 1 y mueven el mismo elemento "simultáneamente".
  a.send({ type: 'op', opId: 'ma', op: { kind: 'update', id: 'conf-el-001', patch: { x: 111 }, baseRev: 1 } });
  b.send({ type: 'op', opId: 'mb', op: { kind: 'update', id: 'conf-el-001', patch: { x: 222 }, baseRev: 1 } });
  const ackA = await a.waitFor((m) => m.type === 'ack' && m.opId === 'ma');
  const ackB = await b.waitFor((m) => m.type === 'ack' && m.opId === 'mb');

  const winnerIsB = ackB.version > ackA.version;
  const [first, second] = winnerIsB ? [ackA, ackB] : [ackB, ackA];
  assert.equal(first.conflict, null);
  assert.equal(second.conflict.policy, 'last-write-wins');
  assert.equal(second.conflict.baseRev, 1);

  const c = await connectClient(port);
  const state = (await join(c, 'CONF', 'Carla')).snapshot;
  assert.equal(state.elements[0].x, winnerIsB ? 222 : 111);
  assert.equal(state.elements[0].rev, 3);
  assert.equal(state.history.filter((h) => h.conflict).length, 1);
  await Promise.all([a.close(), b.close(), c.close()]);
});

test('mensajes inválidos: el servidor responde con error y sigue funcionando', async () => {
  const a = await connectClient(port);
  a.send('{esto no es json');
  assert.equal((await a.waitFor('error')).code, 'BAD_JSON');
  a.send({ type: 'join', room: '../../etc/passwd', name: 'x' });
  assert.equal((await a.waitFor('error')).code, 'INVALID_ROOM');
  await join(a, 'VALID', 'Ana');
  a.send({ type: 'op', opId: 'bad1', op: { kind: 'add', element: { id: 'xxxxxx', type: 'rect', x: 'NaN' } } });
  const rej = await a.waitFor('reject');
  assert.deepEqual([rej.opId, rej.code], ['bad1', 'INVALID_ELEMENT']);
  add(a, 'ok1', 'valid-el-001');
  assert.equal((await a.waitFor('ack')).opId, 'ok1');
  await a.close();
});

test('desconexión: los demás reciben presencia actualizada', async () => {
  const a = await connectClient(port);
  const b = await connectClient(port);
  await join(a, 'PRES', 'Ana');
  await join(b, 'PRES', 'Beto');
  await a.waitFor((m) => m.type === 'presence' && m.users.length === 2);
  await b.close();
  const p = await a.waitFor((m) => m.type === 'presence' && m.users.length === 1);
  assert.equal(p.users[0].name, 'Ana');
  await a.close();
});

test('seguridad: se rechaza un Origin que no coincide con el Host', async () => {
  await assert.rejects(connectClient(port, { origin: 'https://sitio-malicioso.example' }));
  const ok = await connectClient(port, { origin: `http://127.0.0.1:${port}` });
  await ok.close();
});

test('HTTP: sirve la interfaz, rxjs y el núcleo; bloquea path traversal; expone métricas', async () => {
  const index = await get('/');
  assert.equal(index.status, 200);
  assert.match(index.headers['content-type'], /text\/html/);
  assert.ok(index.headers['content-security-policy']);
  assert.equal((await get('/vendor/rxjs.umd.min.js')).status, 200);
  assert.equal((await get('/core/board.js')).status, 200);
  assert.equal((await get('/core/..%2f..%2fpackage.json')).status, 404);
  assert.equal((await get('/%2e%2e/package.json')).status, 404);
  assert.equal((await get('/nope.txt')).status, 404);
  assert.equal((await get('/healthz')).body, 'ok');
  const metrics = JSON.parse((await get('/metrics')).body);
  assert.ok(metrics.opsAccepted >= 1);
});
