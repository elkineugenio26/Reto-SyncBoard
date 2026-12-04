// Pruebas del pipeline reactivo (RxJS) sin red: se inyecta `deliver` y se observan sus llamadas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPipeline } from '../src/server/pipeline.js';
import { rect, sleep } from './helpers.js';

const msg = (clientId, obj) => ({ type: 'message', clientId, raw: JSON.stringify(obj), now: Date.now() });
const setup = (opts = {}) => {
  const delivered = [];
  const pipeline = createPipeline({
    deliver: (recipients, message) => delivered.push({ recipients, message }),
    presenceMs: 40,
    cursorMs: 40,
    onError: () => {},
    ...opts,
  });
  const of = (type) => delivered.filter((d) => d.message.type === type);
  return { pipeline, delivered, of };
};

test('ráfaga de cursores: se limita la frecuencia pero SIEMPRE llega la última posición', async () => {
  const { pipeline, of } = setup();
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  pipeline.push(msg('b', { type: 'join', room: 'SAL1', name: 'Beto' }));
  for (let i = 1; i <= 100; i++) pipeline.push(msg('a', { type: 'cursor', x: i, y: i }));
  await sleep(150);
  const cursors = of('cursor');
  assert.ok(cursors.length >= 2 && cursors.length < 10, `cursores entregados: ${cursors.length}`);
  assert.equal(cursors.at(-1).message.x, 100); // trailing: no se pierde el estado final
  pipeline.dispose();
});

test('ráfaga de presencia: se agrupa, pero el estado final es correcto', async () => {
  const { pipeline, of } = setup();
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  for (let i = 0; i < 8; i++) pipeline.push(msg(`c${i}`, { type: 'join', room: 'SAL1', name: `U${i}` }));
  await sleep(150);
  const presence = of('presence');
  assert.ok(presence.length < 8, `presencias entregadas: ${presence.length}`);
  assert.equal(presence.at(-1).message.users.length, 9);
  pipeline.dispose();
});

test('NO se pierde ninguna operación confirmada aunque haya ráfagas de cursor y presencia', async () => {
  const { pipeline, of } = setup();
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  pipeline.push(msg('b', { type: 'join', room: 'SAL1', name: 'Beto' }));
  for (let i = 0; i < 200; i++) {
    pipeline.push(msg('a', { type: 'cursor', x: i, y: i }));
    if (i % 4 === 0) pipeline.push(msg('a', { type: 'op', opId: `op${i}`, op: { kind: 'add', element: rect(`el-${String(i).padStart(4, '0')}`) } }));
  }
  await sleep(120);
  const ops = of('op');
  assert.equal(ops.length, 50);
  assert.deepEqual(ops.map((o) => o.message.event.version), Array.from({ length: 50 }, (_, i) => i + 1)); // orden y versionado
  assert.equal(of('ack').length, 50);
  pipeline.dispose();
});

test('métricas: segundo consumidor del mismo flujo acumula con scan', async () => {
  const { pipeline } = setup();
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  pipeline.push(msg('a', { type: 'op', opId: 'o1', op: { kind: 'add', element: rect('el-0001') } }));
  pipeline.push(msg('a', { type: 'op', opId: 'o2', op: { kind: 'update', id: 'nada-nada', patch: { x: 1 } } }));
  pipeline.push(msg('a', '{roto'));
  pipeline.push({ type: 'disconnect', clientId: 'a', now: 1 });
  const m = pipeline.getMetrics();
  assert.deepEqual(
    [m.messagesIn, m.joins, m.opsAccepted, m.opsRejected, m.invalid, m.leaves],
    [4, 1, 1, 1, 1, 1],
  );
  pipeline.dispose();
});

test('errores: una excepción en deliver no mata el flujo; el siguiente mensaje se procesa', async () => {
  let calls = 0;
  const errors = [];
  const pipeline = createPipeline({
    deliver: () => {
      calls++;
      if (calls === 1) throw new Error('socket roto');
    },
    onError: (e) => errors.push(e.message),
  });
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  pipeline.push(msg('a', { type: 'op', opId: 'o1', op: { kind: 'add', element: rect('el-0001') } }));
  assert.equal(errors.length, 1);
  assert.ok(calls >= 3); // joined + op + ack
  assert.equal(pipeline.getMetrics().opsAccepted, 1);
  pipeline.dispose();
});

test('errores: un evento que hace fallar al núcleo se aísla (internal.error) y el hub se conserva', () => {
  const { pipeline } = setup();
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  pipeline.push({ type: 'message', clientId: 'a', raw: { toString: null }, now: 1 }); // raw no-string
  pipeline.push(msg('a', { type: 'op', opId: 'o1', op: { kind: 'add', element: rect('el-0001') } }));
  assert.equal(pipeline.getMetrics().opsAccepted, 1);
  pipeline.dispose();
});

test('dispose: libera las suscripciones y deja de entregar', async () => {
  const { pipeline, delivered } = setup();
  pipeline.push(msg('a', { type: 'join', room: 'SAL1', name: 'Ana' }));
  const before = delivered.length;
  pipeline.dispose();
  pipeline.push(msg('a', { type: 'op', opId: 'o1', op: { kind: 'add', element: rect('el-0001') } }));
  await sleep(60);
  assert.equal(delivered.length, before);
});
