// Núcleo de salas y sesiones. Función pura:  step(hub, evento) -> { hub, outputs, tags }
//
//  - `hub` es el estado inmutable de todas las salas y clientes.
//  - `outputs` son DESCRIPCIONES de mensajes a enviar ({ recipients, message, channel }).
//    El núcleo nunca toca la red: la periferia (server) los entrega.
//  - `tags` son etiquetas de lo ocurrido; alimentan el consumidor de métricas.
//
// Eventos de entrada:
//    { type: 'message',    clientId, raw, now }
//    { type: 'disconnect', clientId, now }
import { ok, err, chain } from './result.js';
import { getOwn, pick } from './fp.js';
import { parseClientMessage } from './protocol.js';
import { emptyBoard, applyOperation, toSnapshot } from './board.js';
import { LIMITS } from './validation.js';

export const PALETTE = [
  '#e63946', '#2a9d8f', '#e9c46a', '#457b9d', '#f4a261',
  '#8338ec', '#06d6a0', '#ef476f', '#118ab2', '#fb5607',
];

export const emptyHub = () => ({ clients: {}, rooms: {} });

const out = (recipients, message, channel = 'control', extra = {}) => ({ recipients, message, channel, ...extra });
const toClient = (clientId, message) => out([clientId], message);
const rejection = (clientId, error) =>
  error.opId
    ? toClient(clientId, { type: 'reject', opId: error.opId, code: error.code, message: error.message })
    : toClient(clientId, { type: 'error', code: error.code, message: error.message });

const usersOf = (hub, room) =>
  room.members.map((id) => ({ id, ...pick(['name', 'color'])(hub.clients[id]) }));

const pickColor = (users) =>
  PALETTE.find((c) => !users.some((u) => u.color === c)) ?? PALETTE[users.length % PALETTE.length];

const handleJoin = (hub, clientId, msg) => {
  if (getOwn(hub.clients, clientId)) {
    return { hub, outputs: [rejection(clientId, { code: 'ALREADY_JOINED', message: 'Ya estás en una sala.' })], tags: [] };
  }
  const existing = getOwn(hub.rooms, msg.room);
  if (!existing && Object.keys(hub.rooms).length >= LIMITS.maxRooms) {
    return { hub, outputs: [rejection(clientId, { code: 'ROOM_LIMIT', message: 'El servidor alcanzó el máximo de salas.' })], tags: [] };
  }
  const room = existing ?? { board: emptyBoard(), members: [] };
  if (room.members.length >= LIMITS.maxUsersPerRoom) {
    return { hub, outputs: [rejection(clientId, { code: 'ROOM_FULL', message: 'La sala está llena.' })], tags: [] };
  }
  const color = pickColor(usersOf(hub, room));
  const me = { room: msg.room, name: msg.name, color };
  const nextHub = {
    clients: { ...hub.clients, [clientId]: me },
    rooms: { ...hub.rooms, [msg.room]: { ...room, members: [...room.members, clientId] } },
  };
  const users = usersOf(nextHub, nextHub.rooms[msg.room]);
  return {
    hub: nextHub,
    outputs: [
      toClient(clientId, {
        type: 'joined',
        room: msg.room,
        you: { id: clientId, name: msg.name, color },
        snapshot: toSnapshot(room.board),
        users,
      }),
      out(room.members, { type: 'presence', users }, 'presence', { key: msg.room }),
    ],
    tags: ['join'],
  };
};

const handleOp = (hub, clientId, msg, now) => {
  const client = getOwn(hub.clients, clientId);
  if (!client) {
    return { hub, outputs: [rejection(clientId, { code: 'NOT_JOINED', message: 'Primero debes unirte a una sala.', opId: msg.opId })], tags: ['op.rejected'] };
  }
  const room = hub.rooms[client.room];
  const result = applyOperation(room.board, msg.op, { id: clientId, name: client.name }, now);
  if (!result.ok) {
    return { hub, outputs: [rejection(clientId, { ...result.error, opId: msg.opId })], tags: ['op.rejected'] };
  }
  const { board, event } = result.value;
  return {
    hub: { ...hub, rooms: { ...hub.rooms, [client.room]: { ...room, board } } },
    outputs: [
      out(room.members, { type: 'op', event }, 'edit'),
      out([clientId], { type: 'ack', opId: msg.opId, version: event.version, rev: event.rev, conflict: event.conflict }, 'edit'),
    ],
    tags: event.conflict ? ['op.accepted', 'op.conflict'] : ['op.accepted'],
  };
};

const handleCursor = (hub, clientId, msg) => {
  const client = getOwn(hub.clients, clientId);
  if (!client) return { hub, outputs: [], tags: [] };
  const others = hub.rooms[client.room].members.filter((id) => id !== clientId);
  return {
    hub,
    outputs: [out(others, { type: 'cursor', id: clientId, x: msg.x, y: msg.y }, 'cursor', { key: clientId })],
    tags: ['cursor'],
  };
};

const handleDisconnect = (hub, clientId) => {
  const client = getOwn(hub.clients, clientId);
  if (!client) return { hub, outputs: [], tags: [] };
  const room = hub.rooms[client.room];
  const members = room.members.filter((id) => id !== clientId);
  const clients = Object.fromEntries(Object.entries(hub.clients).filter(([id]) => id !== clientId));
  // La sala se conserva aunque quede vacía: así el estado se recupera mientras el servidor siga activo.
  const nextHub = { clients, rooms: { ...hub.rooms, [client.room]: { ...room, members } } };
  return {
    hub: nextHub,
    outputs: members.length
      ? [out(members, { type: 'presence', users: usersOf(nextHub, nextHub.rooms[client.room]) }, 'presence', { key: client.room })]
      : [],
    tags: ['leave'],
  };
};

const handlers = { join: handleJoin, op: handleOp, cursor: handleCursor };

const handleMessage = (hub, event) => {
  const parsed = parseClientMessage(event.raw);
  if (!parsed.ok) {
    return { hub, outputs: [rejection(event.clientId, parsed.error)], tags: ['message.in', 'message.invalid'] };
  }
  const result = handlers[parsed.value.type](hub, event.clientId, parsed.value, event.now);
  return { ...result, tags: ['message.in', ...result.tags] };
};

export const step = (hub, event) => {
  if (event.type === 'message') return handleMessage(hub, event);
  if (event.type === 'disconnect') return handleDisconnect(hub, event.clientId);
  return { hub, outputs: [], tags: [] };
};

// Utilidad para pruebas: ejecuta una secuencia de eventos con step y acumula las salidas.
export const run = (hub, events) =>
  events.reduce(
    (acc, e) => {
      const r = step(acc.hub, e);
      return { hub: r.hub, outputs: [...acc.outputs, ...r.outputs], tags: [...acc.tags, ...r.tags] };
    },
    { hub, outputs: [], tags: [] },
  );

export { ok, err, chain };
