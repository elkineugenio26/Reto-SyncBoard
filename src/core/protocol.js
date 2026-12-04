// Protocolo cliente -> servidor. Convierte texto crudo en mensajes validados (o un error explícito).
import { ok, err, chain, map } from './result.js';
import { isObject } from './fp.js';
import { validateRoomCode, validateUserName, validateOpId, validateCoords } from './validation.js';

export const MAX_MESSAGE_BYTES = 128 * 1024;

const OP_KINDS = ['add', 'update', 'delete'];

const parseJoin = (d) =>
  chain(validateRoomCode(d.room), (room) =>
    map(validateUserName(d.name), (name) => ({ type: 'join', room, name })),
  );

const parseOp = (d) => {
  const opId = validateOpId(d.opId);
  if (!opId.ok) return opId;
  const withId = (e) => ({ ...e, error: { ...e.error, opId: d.opId } });
  if (!isObject(d.op) || !OP_KINDS.includes(d.op.kind)) {
    return withId(err('UNKNOWN_OP', 'Operación desconocida.'));
  }
  return ok({ type: 'op', opId: d.opId, op: d.op });
};

const parseCursor = (d) => map(validateCoords(d.x, d.y), ({ x, y }) => ({ type: 'cursor', x, y }));

const parsers = { join: parseJoin, op: parseOp, cursor: parseCursor };

export const parseClientMessage = (raw) => {
  if (typeof raw !== 'string') return err('BAD_MESSAGE', 'El mensaje debe ser texto.');
  if (raw.length > MAX_MESSAGE_BYTES) return err('TOO_LARGE', 'El mensaje es demasiado grande.');
  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    return err('BAD_JSON', 'El mensaje no es JSON válido.');
  }
  if (!isObject(data) || typeof data.type !== 'string') {
    return err('BAD_MESSAGE', 'El mensaje debe ser un objeto con "type".');
  }
  const parser = Object.hasOwn(parsers, data.type) ? parsers[data.type] : null;
  return parser ? parser(data) : err('UNKNOWN_TYPE', `Tipo de mensaje desconocido: ${data.type}.`);
};
