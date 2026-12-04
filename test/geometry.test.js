import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  WORLD, normRect, simplifyPoints, makeStroke, elementBounds, hitTest, topHit, wrapText, textColorFor, clampMove, distToSegment,
} from '../public/js/geometry.js';
import { emptyBoard, applyOperation } from '../src/core/board.js';
import { alice, rect } from './helpers.js';

test('normRect: normaliza arrastres en cualquier dirección', () => {
  assert.deepEqual(normRect({ x: 50, y: 40 }, { x: 10, y: 90 }), { x: 10, y: 40, w: 40, h: 50 });
});

test('makeStroke: guarda puntos relativos al origen y elementBounds los devuelve en absoluto', () => {
  const s = makeStroke([{ x: 100, y: 200 }, { x: 150, y: 260 }], { color: '#112233', width: 4 });
  assert.deepEqual([s.x, s.y], [100, 200]);
  assert.deepEqual(s.points, [[0, 0], [50, 60]]);
  assert.deepEqual(elementBounds(s), { x: 100, y: 200, w: 50, h: 60 });
});

test('simplifyPoints: elimina puntos casi duplicados, conserva el último y respeta el máximo', () => {
  const pts = [{ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 1, y: 0 }, { x: 10, y: 0 }, { x: 10.2, y: 0 }];
  const out = simplifyPoints(pts, 2);
  assert.deepEqual(out.map((p) => p.x), [0, 10, 10.2]);
  const many = Array.from({ length: 5000 }, (_, i) => ({ x: i * 3, y: 0 }));
  assert.ok(simplifyPoints(many, 2, 1500).length <= 1500);
});

test('hitTest: trazo (cerca del segmento), elipse (dentro) y rectángulo', () => {
  const stroke = { type: 'stroke', x: 100, y: 100, width: 4, points: [[0, 0], [100, 0]] };
  assert.ok(hitTest(stroke, { x: 150, y: 104 }));
  assert.ok(!hitTest(stroke, { x: 150, y: 140 }));
  const ell = { type: 'ellipse', x: 0, y: 0, w: 100, h: 100 };
  assert.ok(hitTest(ell, { x: 50, y: 50 }));
  assert.ok(!hitTest(ell, { x: 2, y: 2 })); // esquina de la caja, fuera de la elipse
  assert.ok(hitTest({ type: 'rect', x: 10, y: 10, w: 20, h: 20 }, { x: 15, y: 15 }));
  assert.ok(!hitTest({ type: 'rect', x: 10, y: 10, w: 20, h: 20 }, { x: 100, y: 100 }));
});

test('topHit: devuelve el elemento superior y aplica previsualizaciones (resolve)', () => {
  const b1 = applyOperation(emptyBoard(), { kind: 'add', element: rect('el-0001') }, alice, 1).value.board;
  const b2 = applyOperation(b1, { kind: 'add', element: rect('el-0002') }, alice, 2).value.board;
  assert.equal(topHit(b2, { x: 50, y: 40 }).id, 'el-0002');
  const moved = (el) => (el.id === 'el-0002' ? { ...el, x: 900, y: 900 } : el);
  assert.equal(topHit(b2, { x: 50, y: 40 }, moved).id, 'el-0001');
  assert.equal(topHit(b2, { x: 1500, y: 900 }), null);
});

test('wrapText: función de orden superior; parte por ancho y respeta saltos de línea', () => {
  const measure = (t) => t.length * 10;
  assert.deepEqual(wrapText(measure, 'uno dos tres cuatro', 90), ['uno dos', 'tres', 'cuatro']);
  assert.deepEqual(wrapText(measure, 'a\n\nb', 100), ['a', '', 'b']);
  assert.deepEqual(wrapText(measure, 'supercalifragilistico', 50), ['supercalifragilistico']);
});

test('textColorFor: texto oscuro sobre fondos claros y claro sobre oscuros', () => {
  assert.equal(textColorFor('#ffe066'), '#1b1a17');
  assert.equal(textColorFor('#1b1a17'), '#ffffff');
});

test('clampMove: mantiene el elemento dentro del lienzo', () => {
  const el = { type: 'rect', x: 100, y: 100, w: 200, h: 100 };
  assert.deepEqual(clampMove(el, -500, 0), { x: 0, y: 100 });
  assert.deepEqual(clampMove(el, 5000, 5000), { x: WORLD.w - 200, y: WORLD.h - 100 });
  assert.deepEqual(clampMove(el, 10, 10), { x: 110, y: 110 });
});

test('distToSegment: distancia a un segmento (incluye extremos y segmento degenerado)', () => {
  assert.equal(distToSegment({ x: 5, y: 3 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 3);
  assert.equal(distToSegment({ x: 13, y: 4 }, { x: 0, y: 0 }, { x: 10, y: 0 }), 5);
  assert.equal(distToSegment({ x: 3, y: 4 }, { x: 0, y: 0 }, { x: 0, y: 0 }), 5);
});
