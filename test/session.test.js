import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseClientMessage } from '../src/core/protocol.js';
import { emptyHub, step, run, PALETTE } from '../src/core/session.js';
import { LIMITS } from '../src/core/validation.js';
import { deepFreeze, rect } from './helpers.js';

const msg = (clientId, obj, now = 1) => ({ type: 'message', clientId, raw: typeof obj === 'string' ? obj : JSON.stringify(obj), now });
const join = (clientId, room, name) => msg(clientId, { type: 'join', room, name });
const op = (clientId, opId, o) => msg(clientId, { type: 'op', opId, op: o });
const to = (outputs, id) => outputs.filter((o) => o.recipients.includes(id));
const ofType = (outputs, t) => outputs.filter((o) => o.message.type === t);

test('protocolo: JSON inválido, tipos desconocidos y mensajes enormes se rechazan sin lanzar', () => {
  assert.equal(parseClientMessage('{no json').error.code, 'BAD_JSON');
  assert.equal(parseClientMessage('[]').error.code, 'BAD_MESSAGE');
  assert.equal(parseClientMessage('{"type":"hack"}').error.code, 'UNKNOWN_TYPE');
  assert.equal(parseClientMessage('{"type":"toString"}').error.code, 'UNKNOWN_TYPE');
  assert.equal(parseClientMessage(null).error.code, 'BAD_MESSAGE');
  assert.equal(parseClientMessage('x'.repeat(200 * 1024)).error.code, 'TOO_LARGE');
  assert.equal(parseClientMessage('{"type":"join","room":"../x","name":"A"}').error.code, 'INVALID_ROOM');
  assert.equal(parseClientMessage('{"type":"op","opId":"o1","op":{"kind":"x"}}').error.opId, 'o1');
});

test('join: entrega snapshot vacío, color asignado y presencia a los demás', () => {
  const hub = deepFreeze(emptyHub());
  const r1 = run(hub, [join('a', 'sala1', 'Ana')]);
  const joined = ofType(r1.outputs, 'joined')[0];
  assert.deepEqual(joined.recipients, ['a']);
  assert.equal(joined.message.snapshot.version, 0);
  assert.equal(joined.message.you.name, 'Ana');
  assert.ok(PALETTE.includes(joined.message.you.color));
  const r2 = run(r1.hub, [join('b', 'SALA1', 'Beto')]); // el código se normaliza
  const presence = ofType(r2.outputs, 'presence')[0];
  assert.deepEqual(presence.recipients, ['a']);
  assert.equal(presence.message.users.length, 2);
  assert.equal(presence.key, 'SALA1');
  assert.notEqual(ofType(r2.outputs, 'joined')[0].message.you.color, joined.message.you.color);
});

test('operación aceptada: se difunde a toda la sala y el ack va solo al autor', () => {
  const base = run(emptyHub(), [join('a', 'SAL1', 'Ana'), join('b', 'SAL1', 'Beto')]).hub;
  const r = step(base, op('a', 'op1', { kind: 'add', element: rect('el-0001') }));
  const broadcast = ofType(r.outputs, 'op')[0];
  assert.deepEqual(broadcast.recipients.sort(), ['a', 'b']);
  assert.equal(broadcast.message.event.version, 1);
  assert.equal(broadcast.message.event.by.name, 'Ana');
  const ack = ofType(r.outputs, 'ack')[0];
  assert.deepEqual(ack.recipients, ['a']);
  assert.equal(ack.message.opId, 'op1');
  assert.deepEqual(r.tags, ['message.in', 'op.accepted']);
});

test('AISLAMIENTO: lo que ocurre en una sala no llega a otra', () => {
  const base = run(emptyHub(), [join('a', 'SAL1', 'Ana'), join('b', 'SAL2', 'Beto')]).hub;
  const r = step(base, op('a', 'op1', { kind: 'add', element: rect('el-0001') }));
  assert.equal(to(r.outputs, 'b').length, 0);
  const joinC = run(r.hub, [join('c', 'SAL2', 'Carla')]);
  assert.equal(ofType(joinC.outputs, 'joined')[0].message.snapshot.elements.length, 0);
});

test('operación rechazada: solo el autor recibe reject con su opId y el estado no cambia', () => {
  const base = run(emptyHub(), [join('a', 'SAL1', 'Ana'), join('b', 'SAL1', 'Beto')]).hub;
  const r = step(base, op('a', 'op9', { kind: 'update', id: 'no-existe', patch: { x: 1 } }));
  assert.equal(r.outputs.length, 1);
  assert.deepEqual(r.outputs[0].recipients, ['a']);
  assert.deepEqual([r.outputs[0].message.type, r.outputs[0].message.opId, r.outputs[0].message.code], ['reject', 'op9', 'NOT_FOUND']);
  assert.equal(r.hub, base);
  assert.ok(r.tags.includes('op.rejected'));
});

test('operar sin haberse unido es un error controlado', () => {
  const r = step(emptyHub(), op('zzz', 'op1', { kind: 'add', element: rect('el-0001') }));
  assert.equal(r.outputs[0].message.code, 'NOT_JOINED');
});

test('reconexión: el estado vive en la sala aunque todos se desconecten', () => {
  let s = run(emptyHub(), [join('a', 'SAL1', 'Ana'), op('a', 'o1', { kind: 'add', element: rect('el-0001') })]);
  s = run(s.hub, [{ type: 'disconnect', clientId: 'a', now: 5 }]);
  assert.equal(Object.keys(s.hub.clients).length, 0);
  const back = run(s.hub, [join('a2', 'SAL1', 'Ana')]);
  const snap = ofType(back.outputs, 'joined')[0].message.snapshot;
  assert.equal(snap.version, 1);
  assert.equal(snap.elements[0].id, 'el-0001');
  assert.equal(snap.history[0].by.name, 'Ana');
});

test('desconexión: los demás reciben la presencia actualizada; desconectar dos veces es inocuo', () => {
  const base = run(emptyHub(), [join('a', 'SAL1', 'Ana'), join('b', 'SAL1', 'Beto')]).hub;
  const r = step(base, { type: 'disconnect', clientId: 'b', now: 1 });
  assert.equal(r.outputs[0].message.users.length, 1);
  assert.deepEqual(r.outputs[0].recipients, ['a']);
  assert.equal(step(r.hub, { type: 'disconnect', clientId: 'b', now: 2 }).outputs.length, 0);
});

test('cursor: se envía a los demás, nunca al emisor ni a otras salas', () => {
  const base = run(emptyHub(), [join('a', 'SAL1', 'Ana'), join('b', 'SAL1', 'Beto'), join('c', 'SAL2', 'Carla')]).hub;
  const r = step(base, msg('a', { type: 'cursor', x: 10, y: 20 }));
  assert.deepEqual(r.outputs[0].recipients, ['b']);
  assert.equal(r.outputs[0].channel, 'cursor');
  assert.equal(step(base, msg('a', { type: 'cursor', x: 'x', y: 1 })).outputs[0].message.type, 'error');
});

test('límites de sala: sala llena y unirse dos veces', () => {
  const joins = Array.from({ length: LIMITS.maxUsersPerRoom }, (_, i) => join(`c${i}`, 'SAL1', `U${i}`));
  const full = run(emptyHub(), joins);
  assert.equal(ofType(step(full.hub, join('extra', 'SAL1', 'X')).outputs, 'error')[0].message.code, 'ROOM_FULL');
  assert.equal(ofType(step(full.hub, join('c0', 'SAL1', 'X')).outputs, 'error')[0].message.code, 'ALREADY_JOINED');
});

test('el hub de entrada no se muta (inmutabilidad del núcleo de sesiones)', () => {
  const hub = deepFreeze(emptyHub());
  const r = run(hub, [join('a', 'SAL1', 'Ana'), op('a', 'o1', { kind: 'add', element: rect('el-0001') })]);
  assert.equal(Object.keys(hub.rooms).length, 0);
  assert.equal(r.hub.rooms.SAL1.board.version, 1);
});
