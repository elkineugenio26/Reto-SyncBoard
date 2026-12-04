// Validaciones del dominio. Todas son funciones puras que devuelven Result.
import { ok, err, chain } from './result.js';
import { isObject, pick } from './fp.js';

export const LIMITS = Object.freeze({
  maxElements: 2000,
  maxPoints: 2000,
  maxTextLength: 500,
  maxCoord: 100000,
  maxSize: 20000,
  maxUsersPerRoom: 20,
  maxRooms: 500,
  maxHistory: 200,
});

const ROOM_RE = /^[A-Za-z0-9_-]{3,24}$/;
const ID_RE = /^[A-Za-z0-9_-]{6,40}$/;
const OP_ID_RE = /^[A-Za-z0-9_-]{1,40}$/;
const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/g;

const isNumber = (v) => typeof v === 'number' && Number.isFinite(v);
const inRange = (min, max) => (v) => isNumber(v) && v >= min && v <= max;
const isCoord = inRange(-LIMITS.maxCoord, LIMITS.maxCoord);
const isColor = (v) => typeof v === 'string' && COLOR_RE.test(v);

export const validateRoomCode = (value) =>
  typeof value === 'string' && ROOM_RE.test(value.trim())
    ? ok(value.trim().toUpperCase())
    : err('INVALID_ROOM', 'El código de sala debe tener de 3 a 24 caracteres (letras, números, - o _).');

export const validateUserName = (value) => {
  if (typeof value !== 'string') return err('INVALID_NAME', 'El nombre de usuario es obligatorio.');
  const clean = value.replace(CONTROL_CHARS_RE, '').trim();
  return clean.length >= 1 && clean.length <= 24
    ? ok(clean)
    : err('INVALID_NAME', 'El nombre debe tener de 1 a 24 caracteres.');
};

export const validateId = (value) =>
  typeof value === 'string' && ID_RE.test(value)
    ? ok(value)
    : err('INVALID_ID', 'El id del elemento no es válido.');

export const validateOpId = (value) =>
  typeof value === 'string' && OP_ID_RE.test(value)
    ? ok(value)
    : err('INVALID_OP_ID', 'El opId no es válido.');

export const validateCoords = (x, y) =>
  isCoord(x) && isCoord(y) ? ok({ x, y }) : err('INVALID_COORDS', 'Coordenadas fuera de rango.');

// Reglas por campo (tabla: nombre de campo -> predicado).
const fieldRules = {
  x: isCoord,
  y: isCoord,
  color: isColor,
  fill: (v) => v === null || isColor(v),
  w: inRange(1, LIMITS.maxSize),
  h: inRange(1, LIMITS.maxSize),
  width: inRange(1, 40),
  text: (v) => typeof v === 'string' && v.length <= LIMITS.maxTextLength,
  points: (v) =>
    Array.isArray(v) &&
    v.length >= 1 &&
    v.length <= LIMITS.maxPoints &&
    v.every((p) => Array.isArray(p) && p.length === 2 && isCoord(p[0]) && isCoord(p[1])),
};

const shape = ['x', 'y', 'w', 'h', 'color', 'fill', 'width'];

// Esquema por tipo de elemento: campos obligatorios al crear y campos editables después.
export const SCHEMAS = Object.freeze({
  stroke: { required: ['x', 'y', 'color', 'width', 'points'], patchable: ['x', 'y', 'color', 'width'] },
  rect: { required: shape, patchable: shape },
  ellipse: { required: shape, patchable: shape },
  note: {
    required: ['x', 'y', 'w', 'h', 'color', 'text'],
    patchable: ['x', 'y', 'w', 'h', 'color', 'text'],
  },
});

const firstInvalidField = (fields, source) =>
  fields.find((f) => !Object.hasOwn(source, f) || !fieldRules[f](source[f]));

export const validateNewElement = (element) => {
  if (!isObject(element)) return err('INVALID_ELEMENT', 'El elemento debe ser un objeto.');
  return chain(validateId(element.id), (id) => {
    if (typeof element.type !== 'string' || !Object.hasOwn(SCHEMAS, element.type)) {
      return err('INVALID_ELEMENT', 'Tipo de elemento desconocido.');
    }
    const { required } = SCHEMAS[element.type];
    const bad = firstInvalidField(required, element);
    return bad
      ? err('INVALID_ELEMENT', `Campo inválido o ausente: ${bad}.`)
      : ok({ id, type: element.type, ...pick(required)(element) });
  });
};

export const validatePatch = (type, patch) => {
  if (!isObject(patch)) return err('INVALID_PATCH', 'El parche debe ser un objeto.');
  const keys = Object.keys(patch);
  if (keys.length === 0) return err('INVALID_PATCH', 'El parche está vacío.');
  const { patchable } = SCHEMAS[type];
  const unknown = keys.find((k) => !patchable.includes(k));
  if (unknown) return err('INVALID_PATCH', `El campo "${unknown}" no se puede modificar en ${type}.`);
  const bad = firstInvalidField(keys, patch);
  return bad ? err('INVALID_PATCH', `Valor inválido para ${bad}.`) : ok(pick(keys)(patch));
};
