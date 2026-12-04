import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ok, err, chain, map, sequence } from '../src/core/result.js';
import { pipe, compose, appendCapped, omitKey } from '../src/core/fp.js';
import { validateRoomCode, validateUserName, validateNewElement, validatePatch } from '../src/core/validation.js';
import { metricsReducer, emptyMetrics } from '../src/core/metrics.js';
import { rect } from './helpers.js';

test('Result: chain cortocircuita en el primer error y sequence compone pasos', () => {
  const inc = (n) => ok(n + 1);
  const fail = () => err('X', 'falló');
  assert.deepEqual(sequence(inc, inc)(1), ok(3));
  assert.equal(sequence(inc, fail, inc)(1).error.code, 'X');
  assert.deepEqual(map(ok(2), (n) => n * 2), ok(4));
  assert.equal(chain(err('E', 'm'), inc).ok, false);
});

test('pipe y compose: composición de funciones en ambos sentidos', () => {
  const add1 = (n) => n + 1;
  const dbl = (n) => n * 2;
  assert.equal(pipe(add1, dbl)(3), 8);
  assert.equal(compose(add1, dbl)(3), 7);
});

test('fp: appendCapped y omitKey no mutan sus entradas', () => {
  const list = Object.freeze([1, 2, 3]);
  assert.deepEqual(appendCapped(3)(list, 4), [2, 3, 4]);
  const o = Object.freeze({ a: 1, b: 2 });
  assert.deepEqual(omitKey(o, 'a'), { b: 2 });
});

test('código de sala: se normaliza a mayúsculas y rechaza formatos inválidos', () => {
  assert.deepEqual(validateRoomCode(' abc-12 '), ok('ABC-12'));
  for (const bad of ['', 'ab', 'a'.repeat(25), 'sala con espacios', '../../etc', '<script>', 42, null, undefined]) {
    assert.equal(validateRoomCode(bad).ok, false, `debería rechazar ${String(bad)}`);
  }
});

test('nombre de usuario: recorta, elimina caracteres de control y limita longitud', () => {
  assert.deepEqual(validateUserName('  Ana\u0007 '), ok('Ana'));
  assert.equal(validateUserName('').ok, false);
  assert.equal(validateUserName('   ').ok, false);
  assert.equal(validateUserName('x'.repeat(25)).ok, false);
  assert.equal(validateUserName({}).ok, false);
});

test('elemento nuevo: solo conserva campos permitidos (descarta extras)', () => {
  const r = validateNewElement({ ...rect('el-0001'), rev: 999, createdBy: 'hacker', extra: 1 });
  assert.ok(r.ok);
  assert.equal(r.value.rev, undefined);
  assert.equal(r.value.createdBy, undefined);
  assert.equal(r.value.extra, undefined);
});

test('trazo: valida puntos y tamaño; nota: valida texto', () => {
  const stroke = { id: 'tr-0001', type: 'stroke', x: 0, y: 0, color: '#112233', width: 3, points: [[0, 0], [5, 5]] };
  assert.ok(validateNewElement(stroke).ok);
  assert.equal(validateNewElement({ ...stroke, points: [] }).ok, false);
  assert.equal(validateNewElement({ ...stroke, points: [[0, 'a']] }).ok, false);
  assert.equal(validateNewElement({ ...stroke, points: Array(2001).fill([0, 0]) }).ok, false);
  const note = { id: 'no-0001', type: 'note', x: 0, y: 0, w: 100, h: 80, color: '#ffe066', text: 'hola' };
  assert.ok(validateNewElement(note).ok);
  assert.equal(validateNewElement({ ...note, text: 'x'.repeat(501) }).ok, false);
  assert.equal(validateNewElement({ ...note, text: 5 }).ok, false);
});

test('números: rechaza NaN, Infinity y strings numéricos', () => {
  for (const bad of [NaN, Infinity, '10', null]) {
    assert.equal(validateNewElement({ ...rect('el-0001'), x: bad }).ok, false);
  }
  assert.equal(validatePatch('rect', { x: NaN }).ok, false);
});

test('métricas: el reductor suma por etiqueta, ignora desconocidas y no muta', () => {
  const m0 = Object.freeze(emptyMetrics());
  const m1 = metricsReducer(m0, ['message.in', 'op.accepted', 'op.conflict', 'desconocida']);
  assert.deepEqual([m1.messagesIn, m1.opsAccepted, m1.conflicts, m0.messagesIn], [1, 1, 1, 0]);
});
