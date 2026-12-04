// Núcleo del lienzo: estado inmutable + operaciones puras.
//
// Diseño "decide / evolve" (estilo event sourcing):
//   decide(board, op, actor, now) -> Result<event>   valida y decide; NO cambia estado
//   evolve(board, event)          -> board'          aplica un evento aceptado; total y puro
//   applyOperation                -> compone ambas
//
// El servidor usa decide+evolve; los clientes solo usan evolve para reproducir los eventos
// que el servidor ya aceptó y versionó. El tiempo (`now`) entra como parámetro: el núcleo
// nunca llama a Date.now().
import { ok, err, chain } from './result.js';
import { isObject, getOwn, omitKey, appendCapped } from './fp.js';
import { LIMITS, validateId, validateNewElement, validatePatch } from './validation.js';

export const CONFLICT_POLICY = 'last-write-wins';

export const emptyBoard = () => ({ version: 0, elements: {}, order: [], history: [] });

// Conflicto: el cliente editó a partir de una revisión (baseRev) que ya no es la vigente
// y la vigente fue escrita por otra persona. La operación igual se aplica (gana la última
// aceptada), pero se marca para que el sistema y la interfaz lo hagan visible.
const detectConflict = (element, baseRev, actor) =>
  Number.isInteger(baseRev) && baseRev < element.rev && element.updatedById !== actor.id
    ? {
        baseRev,
        currentRev: element.rev,
        overwrote: element.updatedBy,
        overwroteId: element.updatedById,
        policy: CONFLICT_POLICY,
      }
    : null;

const header = (board, kind, actor, now) => ({
  version: board.version + 1,
  kind,
  by: { id: actor.id, name: actor.name },
  at: now,
});

const decideAdd = (board, op, actor, now) =>
  chain(validateNewElement(op.element), (el) => {
    if (getOwn(board.elements, el.id)) return err('DUPLICATE_ID', 'Ya existe un elemento con ese id.');
    if (board.order.length >= LIMITS.maxElements) return err('BOARD_FULL', 'El lienzo alcanzó el máximo de elementos.');
    const element = {
      ...el,
      rev: 1,
      createdBy: actor.name,
      updatedBy: actor.name,
      updatedById: actor.id,
      updatedAt: now,
    };
    return ok({ ...header(board, 'add', actor, now), id: el.id, elementType: el.type, element, rev: 1, conflict: null });
  });

const decideUpdate = (board, op, actor, now) =>
  chain(validateId(op.id), (id) => {
    const current = getOwn(board.elements, id);
    if (!current) return err('NOT_FOUND', 'El elemento no existe (quizá otra persona lo eliminó).');
    return chain(validatePatch(current.type, op.patch), (patch) =>
      ok({
        ...header(board, 'update', actor, now),
        id,
        elementType: current.type,
        patch,
        rev: current.rev + 1,
        conflict: detectConflict(current, op.baseRev, actor),
      }),
    );
  });

const decideDelete = (board, op, actor, now) =>
  chain(validateId(op.id), (id) => {
    const current = getOwn(board.elements, id);
    if (!current) return err('NOT_FOUND', 'El elemento no existe (quizá otra persona lo eliminó).');
    return ok({
      ...header(board, 'delete', actor, now),
      id,
      elementType: current.type,
      rev: current.rev + 1,
      conflict: detectConflict(current, op.baseRev, actor),
    });
  });

const deciders = { add: decideAdd, update: decideUpdate, delete: decideDelete };

export const decide = (board, op, actor, now) => {
  const handler = isObject(op) && typeof op.kind === 'string' ? getOwn(deciders, op.kind) : undefined;
  return handler ? handler(board, op, actor, now) : err('UNKNOWN_OP', 'Operación desconocida.');
};

const historyEntry = ({ version, kind, id, elementType, by, at, conflict }) => ({
  version,
  kind,
  id,
  elementType,
  by,
  at,
  conflict,
});

// Cada manejador devuelve solo la parte del estado que cambia.
const evolvers = {
  add: (board, e) => ({
    elements: { ...board.elements, [e.id]: e.element },
    order: [...board.order, e.id],
  }),
  update: (board, e) => {
    const current = getOwn(board.elements, e.id);
    if (!current) return {};
    return {
      elements: {
        ...board.elements,
        [e.id]: { ...current, ...e.patch, rev: e.rev, updatedBy: e.by.name, updatedById: e.by.id, updatedAt: e.at },
      },
    };
  },
  delete: (board, e) => ({
    elements: omitKey(board.elements, e.id),
    order: board.order.filter((id) => id !== e.id),
  }),
};

// evolve es idempotente: un evento con versión ya vista se ignora.
export const evolve = (board, event) => {
  if (event.version <= board.version) return board;
  const evolver = getOwn(evolvers, event.kind);
  if (!evolver) return board;
  return {
    ...board,
    ...evolver(board, event),
    version: event.version,
    history: appendCapped(LIMITS.maxHistory)(board.history, historyEntry(event)),
  };
};

// ¿El evento es el siguiente esperado? (los clientes lo usan para detectar huecos)
export const isNextEvent = (board, event) => event.version === board.version + 1;

export const applyOperation = (board, op, actor, now) =>
  chain(decide(board, op, actor, now), (event) => ok({ board: evolve(board, event), event }));

// Instantánea serializable para enviar a quien entra o reconecta.
export const toSnapshot = (board) => ({
  version: board.version,
  elements: board.order.map((id) => board.elements[id]),
  history: board.history,
});

export const fromSnapshot = (snapshot) => ({
  version: snapshot.version,
  elements: Object.fromEntries(snapshot.elements.map((el) => [el.id, el])),
  order: snapshot.elements.map((el) => el.id),
  history: snapshot.history,
});
