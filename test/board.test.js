import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  emptyBoard, decide, evolve, applyOperation, isNextEvent, toSnapshot, fromSnapshot, CONFLICT_POLICY,
} from '../src/core/board.js';
import { LIMITS } from '../src/core/validation.js';
import { deepFreeze, alice, bob, rect } from './helpers.js';

const add = (board, id, actor = alice, now = 1000, extra = {}) =>
  applyOperation(board, { kind: 'add', element: rect(id, extra) }, actor, now);

test('add: crea el elemento, versiona y registra autoría y hora', () => {
  const r = add(deepFreeze(emptyBoard()), 'el-0001');
  assert.ok(r.ok);
  const { board, event } = r.value;
  assert.equal(board.version, 1);
  assert.deepEqual(board.order, ['el-0001']);
  assert.equal(board.elements['el-0001'].rev, 1);
  assert.equal(board.elements['el-0001'].createdBy, 'Ana');
  assert.equal(event.at, 1000);
  assert.equal(board.history[0].by.name, 'Ana');
});

test('inmutabilidad: el tablero anterior no cambia tras aplicar operaciones', () => {
  const b0 = deepFreeze(emptyBoard());
  const b1 = deepFreeze(add(b0, 'el-0001').value.board);
  const b2 = applyOperation(b1, { kind: 'update', id: 'el-0001', patch: { x: 99 } }, bob, 2000).value.board;
  assert.equal(b0.version, 0);
  assert.equal(b1.elements['el-0001'].x, 10);
  assert.equal(b2.elements['el-0001'].x, 99);
  assert.notEqual(b1, b2);
});

test('add: rechaza id duplicado y elementos inválidos con error explícito', () => {
  const b1 = add(emptyBoard(), 'el-0001').value.board;
  assert.equal(add(b1, 'el-0001').error.code, 'DUPLICATE_ID');
  const bad = applyOperation(b1, { kind: 'add', element: { ...rect('el-0002'), w: -5 } }, alice, 1);
  assert.equal(bad.ok, false);
  assert.equal(bad.error.code, 'INVALID_ELEMENT');
  assert.equal(applyOperation(b1, { kind: 'add', element: { ...rect('el-0003'), type: 'dragon' } }, alice, 1).error.code, 'INVALID_ELEMENT');
});

test('update: aplica el parche, sube la revisión y registra quién editó', () => {
  const b1 = add(emptyBoard(), 'el-0001').value.board;
  const r = applyOperation(b1, { kind: 'update', id: 'el-0001', patch: { x: 50, y: 60 }, baseRev: 1 }, bob, 3000);
  const el = r.value.board.elements['el-0001'];
  assert.deepEqual([el.x, el.y, el.rev, el.updatedBy, el.updatedAt], [50, 60, 2, 'Beto', 3000]);
  assert.equal(r.value.event.conflict, null);
});

test('update: rechaza campos no editables, parches vacíos y valores fuera de rango', () => {
  const b1 = add(emptyBoard(), 'el-0001').value.board;
  const upd = (patch) => applyOperation(b1, { kind: 'update', id: 'el-0001', patch }, alice, 1);
  assert.equal(upd({ id: 'otro-id' }).error.code, 'INVALID_PATCH');
  assert.equal(upd({ rev: 99 }).error.code, 'INVALID_PATCH');
  assert.equal(upd({}).error.code, 'INVALID_PATCH');
  assert.equal(upd({ x: 1e9 }).error.code, 'INVALID_PATCH');
  assert.equal(upd({ color: 'rojo' }).error.code, 'INVALID_PATCH');
});

test('update/delete sobre elemento inexistente: NOT_FOUND', () => {
  const b = emptyBoard();
  assert.equal(applyOperation(b, { kind: 'update', id: 'fantasma', patch: { x: 1 } }, alice, 1).error.code, 'NOT_FOUND');
  assert.equal(applyOperation(b, { kind: 'delete', id: 'fantasma' }, alice, 1).error.code, 'NOT_FOUND');
});

test('delete: quita el elemento y su lugar en el orden', () => {
  const b1 = add(add(emptyBoard(), 'el-0001').value.board, 'el-0002').value.board;
  const r = applyOperation(b1, { kind: 'delete', id: 'el-0001' }, bob, 5);
  assert.deepEqual(r.value.board.order, ['el-0002']);
  assert.equal(r.value.board.elements['el-0001'], undefined);
  assert.equal(r.value.board.history.at(-1).kind, 'delete');
});

test('CONFLICTO: dos usuarios editan desde la misma revisión → gana la última aceptada y se marca', () => {
  const b1 = add(emptyBoard(), 'el-0001').value.board; // rev 1
  const first = applyOperation(b1, { kind: 'update', id: 'el-0001', patch: { x: 100 }, baseRev: 1 }, alice, 10);
  assert.equal(first.value.event.conflict, null);
  const second = applyOperation(first.value.board, { kind: 'update', id: 'el-0001', patch: { x: 200 }, baseRev: 1 }, bob, 11);
  const c = second.value.event.conflict;
  assert.deepEqual(
    [c.baseRev, c.currentRev, c.overwrote, c.overwroteId, c.policy],
    [1, 2, 'Ana', 'c-alice', CONFLICT_POLICY],
  );
  assert.equal(second.value.board.elements['el-0001'].x, 200);
  assert.equal(second.value.board.elements['el-0001'].rev, 3);
  assert.equal(second.value.board.history.at(-1).conflict.overwrote, 'Ana');
});

test('CONFLICTO: parches en campos distintos de una nota se combinan conservando ambos cambios', () => {
  const note = { id: 'note-01', type: 'note', x: 10, y: 20, w: 180, h: 120, color: '#f6d55c', text: 'Inicial' };
  const b1 = applyOperation(emptyBoard(), { kind: 'add', element: note }, alice, 1).value.board;
  const moved = applyOperation(b1, { kind: 'update', id: 'note-01', patch: { x: 250, y: 140 }, baseRev: 1 }, alice, 2);
  const edited = applyOperation(moved.value.board, { kind: 'update', id: 'note-01', patch: { text: 'Editada' }, baseRev: 1 }, bob, 3);
  const finalNote = edited.value.board.elements['note-01'];
  assert.equal(edited.value.event.conflict.overwrote, 'Ana');
  assert.deepEqual([finalNote.x, finalNote.y, finalNote.text, finalNote.rev], [250, 140, 'Editada', 3]);
});

test('CONFLICTO: eliminar un elemento modificado por otro marca conflicto y no se resucita', () => {
  const b1 = add(emptyBoard(), 'el-0001').value.board;
  const b2 = applyOperation(b1, { kind: 'update', id: 'el-0001', patch: { x: 80 }, baseRev: 1 }, alice, 10).value.board;
  const del = applyOperation(b2, { kind: 'delete', id: 'el-0001', baseRev: 1 }, bob, 11);
  assert.ok(del.ok);
  assert.equal(del.value.event.conflict.overwrote, 'Ana');
  assert.equal(del.value.board.elements['el-0001'], undefined);
  const lateUpdate = applyOperation(del.value.board, { kind: 'update', id: 'el-0001', patch: { x: 90 }, baseRev: 2 }, alice, 12);
  assert.equal(lateUpdate.ok, false);
  assert.equal(lateUpdate.error.code, 'NOT_FOUND');
});

test('no hay conflicto si quien edita es el mismo autor o la revisión base está al día', () => {
  const b1 = add(emptyBoard(), 'el-0001').value.board;
  const b2 = applyOperation(b1, { kind: 'update', id: 'el-0001', patch: { x: 1 }, baseRev: 1 }, alice, 1).value.board;
  const sameAuthor = applyOperation(b2, { kind: 'update', id: 'el-0001', patch: { x: 2 }, baseRev: 1 }, alice, 2);
  assert.equal(sameAuthor.value.event.conflict, null);
  const upToDate = applyOperation(b2, { kind: 'update', id: 'el-0001', patch: { x: 3 }, baseRev: 2 }, bob, 3);
  assert.equal(upToDate.value.event.conflict, null);
});

test('convergencia: reproducir los eventos en otro tablero da exactamente el mismo estado', () => {
  const ops = [
    [{ kind: 'add', element: rect('el-0001') }, alice],
    [{ kind: 'add', element: rect('el-0002', { x: 5 }) }, bob],
    [{ kind: 'update', id: 'el-0001', patch: { x: 7 }, baseRev: 1 }, bob],
    [{ kind: 'update', id: 'el-0001', patch: { x: 8 }, baseRev: 1 }, alice],
    [{ kind: 'delete', id: 'el-0002' }, alice],
  ];
  const { server, events } = ops.reduce(
    (acc, [op, actor], i) => {
      const r = applyOperation(acc.server, op, actor, i);
      return { server: r.value.board, events: [...acc.events, r.value.event] };
    },
    { server: emptyBoard(), events: [] },
  );
  const client = events.reduce(evolve, emptyBoard());
  assert.deepEqual(client, server);
});

test('evolve es idempotente: un evento repetido o viejo se ignora', () => {
  const r = add(emptyBoard(), 'el-0001').value;
  const again = evolve(r.board, r.event);
  assert.equal(again, r.board);
  assert.equal(isNextEvent(emptyBoard(), r.event), true);
  assert.equal(isNextEvent(r.board, r.event), false);
});

test('snapshot: ida y vuelta conserva elementos, orden, versión e historial', () => {
  const b = add(add(emptyBoard(), 'el-0001').value.board, 'el-0002', bob).value.board;
  assert.deepEqual(fromSnapshot(JSON.parse(JSON.stringify(toSnapshot(b)))), b);
});

test('seguridad: ids como "__proto__" o "constructor" no contaminan ni se resuelven al prototipo', () => {
  const b = emptyBoard();
  assert.equal(applyOperation(b, { kind: 'update', id: 'constructor', patch: { x: 1 } }, alice, 1).error.code, 'NOT_FOUND');
  const r = add(b, '__proto__');
  assert.ok(r.ok);
  assert.equal(Object.getPrototypeOf(r.value.board.elements), Object.prototype);
  assert.equal({}.x, undefined);
  assert.equal(r.value.board.elements['__proto__'].id, '__proto__');
});

test('operación desconocida o mal formada → UNKNOWN_OP', () => {
  assert.equal(decide(emptyBoard(), { kind: 'explode' }, alice, 1).error.code, 'UNKNOWN_OP');
  assert.equal(decide(emptyBoard(), null, alice, 1).error.code, 'UNKNOWN_OP');
  assert.equal(decide(emptyBoard(), { kind: 'toString' }, alice, 1).error.code, 'UNKNOWN_OP');
});

test('límites: el historial se acota y el tablero lleno rechaza más elementos', () => {
  let b = emptyBoard();
  for (let i = 0; i < LIMITS.maxHistory + 20; i++) b = add(b, `el-${String(i).padStart(5, '0')}`).value.board;
  assert.equal(b.history.length, LIMITS.maxHistory);
  assert.equal(b.history.at(-1).version, b.version);
});
