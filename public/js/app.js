// Periferia imperativa del cliente: DOM, eventos del usuario, canvas y red.
// Las reglas del dominio (evolve, isNextEvent, fromSnapshot) se IMPORTAN del mismo núcleo funcional
// que usa el servidor (/core/*): el cliente solo reproduce eventos que el servidor ya aceptó.
import { emptyBoard, evolve, isNextEvent, fromSnapshot } from '/core/board.js';
import { WORLD, round1, normRect, simplifyPoints, makeStroke, topHit, clampMove } from './geometry.js';
import { drawScene } from './render.js';
import { createConnection, uid } from './net.js';

const { fromEvent, asyncScheduler, Subscription } = window.rxjs;
const { throttleTime, map } = window.rxjs;

const $ = (id) => document.getElementById(id);
const canvas = $('canvas');
const ctx = canvas.getContext('2d');

const SWATCHES = ['#1b1a17', '#e4572e', '#2a9d8f', '#457b9d', '#e9c46a', '#8338ec', '#06d6a0', '#ffe066'];
const FATAL_JOIN_ERRORS = new Set(['INVALID_ROOM', 'INVALID_NAME', 'ROOM_FULL', 'ROOM_LIMIT', 'ALREADY_JOINED']);
const KIND_VERB = { add: 'creó', update: 'modificó', delete: 'eliminó' };
const TYPE_NAME = { stroke: 'un trazo', rect: 'un rectángulo', ellipse: 'una elipse', note: 'una nota' };
const STATUS_TEXT = { connecting: 'Conectando…', online: 'En línea', reconnecting: 'Reconectando…', closed: 'Desconectado' };

// ---------- Estado de la interfaz (efectos: vive aquí, no en el núcleo) ----------
const initialState = () => ({
  conn: null,
  subs: null,
  room: '',
  name: '',
  board: emptyBoard(),
  you: null,
  users: [],
  cursors: new Map(), // id -> {x, y, t}
  overrides: new Map(), // id -> {x, y}: arrastres locales pendientes de confirmar
  ghosts: new Map(), // id -> elemento propio aún sin confirmar
  selectedId: null,
  tool: 'select',
  drag: null,
  style: { color: '#1b1a17', width: 4, fill: false },
  hasJoined: false,
});
let S = initialState();

const safe = (fn, fallback = null) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};

// ---------- Utilidades de UI ----------
const toast = (text, kind = 'info') => {
  const el = document.createElement('div');
  el.className = `toast toast--${kind}`;
  el.textContent = text;
  $('toasts').append(el);
  setTimeout(() => el.classList.add('is-leaving'), 4200);
  setTimeout(() => el.remove(), 4700);
};

const resolve = (el) => (S.overrides.has(el.id) ? { ...el, ...S.overrides.get(el.id) } : el);

let frame = 0;
const scheduleRender = () => {
  if (frame) return;
  frame = requestAnimationFrame(() => {
    frame = 0;
    const scale = canvas.getBoundingClientRect().width / WORLD.w || 1;
    drawScene(ctx, {
      board: S.board,
      resolve,
      ghosts: S.ghosts,
      selectedId: S.selectedId,
      cursors: S.cursors,
      users: S.users,
      you: S.you,
      preview: previewOf(S.drag),
      now: Date.now(),
      scale,
    });
  });
};

const previewOf = (drag) => {
  if (!drag) return null;
  const { color, width, fill } = S.style;
  if (drag.kind === 'pen') return { kind: 'pen', pts: drag.pts, color, width };
  if (drag.kind === 'shape') return { kind: 'shape', shape: S.tool, rect: normRect(drag.a, drag.b), color, width, fill: fill ? color : null };
  return null;
};

const toWorld = (e) => {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) * WORLD.w) / r.width, y: ((e.clientY - r.top) * WORLD.h) / r.height };
};

const renderUsers = () => {
  const list = $('userList');
  list.replaceChildren(
    ...S.users.map((u) => {
      const li = document.createElement('li');
      const dot = document.createElement('i');
      dot.style.background = u.color;
      const name = document.createElement('span');
      name.textContent = u.name; // textContent: nunca se interpreta como HTML
      li.append(dot, name);
      if (u.id === S.you?.id) {
        const me = document.createElement('em');
        me.textContent = 'tú';
        li.append(me);
      }
      return li;
    }),
  );
  $('userCount').textContent = String(S.users.length);
};

const renderHistory = () => {
  const entries = S.board.history.slice(-60).reverse();
  $('versionLabel').textContent = `v${S.board.version}`;
  $('historyList').replaceChildren(
    ...entries.map((h) => {
      const li = document.createElement('li');
      const time = document.createElement('time');
      time.textContent = new Date(h.at).toLocaleTimeString('es', { hour12: false });
      const text = document.createElement('span');
      const who = document.createElement('b');
      who.textContent = h.by.name;
      text.append(who, ` ${KIND_VERB[h.kind] ?? h.kind} ${TYPE_NAME[h.elementType] ?? 'un elemento'}`);
      li.append(time, text);
      if (h.conflict) {
        li.classList.add('has-conflict');
        const tag = document.createElement('mark');
        tag.textContent = `⚡ conflicto · sobrescribió a ${h.conflict.overwrote}`;
        tag.title = `Revisión base ${h.conflict.baseRev}, vigente ${h.conflict.currentRev}. Política: ${h.conflict.policy}`;
        li.append(tag);
      }
      return li;
    }),
  );
};

const setStatus = (status) => {
  $('statusPill').dataset.status = status;
  $('statusText').textContent = STATUS_TEXT[status] ?? status;
  $('boardWrap').classList.toggle('is-offline', status !== 'online' && S.hasJoined);
};

// ---------- Mensajes del servidor ----------
const onJoined = (m) => {
  const reconnected = S.hasJoined;
  S.you = m.you;
  S.users = m.users;
  S.board = fromSnapshot(m.snapshot); // el servidor es la fuente autoritativa: reemplaza el estado local
  S.cursors.clear();
  S.overrides.clear();
  S.ghosts.clear();
  S.drag = null;
  if (S.selectedId && !S.board.elements[S.selectedId]) S.selectedId = null;
  if (!S.hasJoined) {
    S.hasJoined = true;
    $('join').hidden = true;
    $('app').hidden = false;
    $('roomLabel').textContent = m.room;
    safe(() => localStorage.setItem('syncboard:name', S.name));
    history.replaceState(null, '', `#${m.room}`);
  }
  if (reconnected) toast(`Reconectado · estado recuperado (v${S.board.version}, ${S.board.order.length} elementos)`, 'ok');
  renderUsers();
  renderHistory();
  scheduleRender();
};

const onOp = ({ event }) => {
  if (event.version <= S.board.version) return; // duplicado: evolve ya es idempotente
  if (!isNextEvent(S.board, event)) {
    toast('Se detectó un hueco en los eventos; resincronizando…', 'warn');
    S.conn.reconnectNow();
    return;
  }
  S.board = evolve(S.board, event);
  if (event.kind === 'delete' && S.selectedId === event.id) S.selectedId = null;
  if (event.conflict && event.conflict.overwroteId === S.you?.id) {
    toast(`⚡ ${event.by.name} modificó el mismo elemento después que tú: su cambio es el que queda (gana la última operación aceptada).`, 'warn');
  }
  renderHistory();
  scheduleRender();
};

const onJoinFailure = (m) => {
  if (S.hasJoined) {
    toast(m.message, 'error');
    return;
  }
  if (FATAL_JOIN_ERRORS.has(m.code)) {
    leave();
    showJoinError(m.message);
  }
};

const onMessage = (m) => {
  switch (m.type) {
    case 'joined':
      return onJoined(m);
    case 'op':
      return onOp(m);
    case 'presence': {
      S.users = m.users;
      const ids = new Set(m.users.map((u) => u.id));
      [...S.cursors.keys()].filter((id) => !ids.has(id)).forEach((id) => S.cursors.delete(id));
      renderUsers();
      return scheduleRender();
    }
    case 'cursor':
      S.cursors.set(m.id, { x: m.x, y: m.y, t: Date.now() });
      return scheduleRender();
    case 'error':
      return onJoinFailure(m);
    default: // 'ack' y 'reject' los consume sendOp() (esperas con timeout)
  }
};

// ---------- Enviar operaciones (asíncrono, con límite de tiempo) ----------
const submit = async (op, { ghost, override } = {}) => {
  if (ghost) S.ghosts.set(ghost.id, ghost);
  if (override) S.overrides.set(override.id, override.value);
  scheduleRender();
  try {
    const ack = await S.conn.sendOp(op);
    if (ack.conflict) {
      toast(
        `⚡ Conflicto: ${ack.conflict.overwrote} modificó este elemento mientras lo editabas (rev ${ack.conflict.baseRev} → ${ack.conflict.currentRev}). Tu cambio se aplicó encima: gana la última operación aceptada.`,
        'warn',
      );
    }
  } catch (error) {
    const timedOut = error?.name === 'TimeoutError';
    toast(
      timedOut ? 'El servidor no confirmó a tiempo (5 s). Reintentando conexión…' : error.message || 'No se pudo aplicar el cambio',
      'error',
    );
    if (timedOut) S.conn.reconnectNow();
  } finally {
    if (ghost) S.ghosts.delete(ghost.id);
    if (override) S.overrides.delete(override.id);
    scheduleRender();
  }
};

const deleteElement = (el) => submit({ kind: 'delete', id: el.id, baseRev: el.rev });

// ---------- Interacción con el lienzo ----------
const styleNow = () => ({ color: S.style.color, width: S.style.width, fill: S.style.fill ? S.style.color : null });

const canEdit = () => {
  if (S.conn?.isOnline()) return true;
  toast('Sin conexión: espera a que se reconecte para editar.', 'warn');
  return false;
};

canvas.addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  if (!canEdit()) return;
  canvas.setPointerCapture(e.pointerId);
  const p = toWorld(e);
  switch (S.tool) {
    case 'select': {
      const hit = topHit(S.board, p, resolve);
      S.selectedId = hit?.id ?? null;
      // baseRev = revisión que YO vi al empezar: si otra persona edita mientras arrastro, habrá conflicto.
      if (hit) S.drag = { kind: 'move', id: hit.id, start: p, origin: { x: hit.x, y: hit.y }, baseRev: S.board.elements[hit.id].rev, moved: false };
      break;
    }
    case 'eraser': {
      const hit = topHit(S.board, p, resolve);
      if (hit) deleteElement(S.board.elements[hit.id]);
      break;
    }
    case 'pen':
      S.drag = { kind: 'pen', pts: [p] };
      break;
    case 'rect':
    case 'ellipse':
      S.drag = { kind: 'shape', a: p, b: p };
      break;
    case 'note':
      S.drag = { kind: 'note', p };
      break;
    default:
  }
  scheduleRender();
});

canvas.addEventListener('pointermove', (e) => {
  const d = S.drag;
  if (!d) return;
  const p = toWorld(e);
  if (d.kind === 'pen') d.pts.push(p);
  else if (d.kind === 'shape') d.b = p;
  else if (d.kind === 'move') {
    d.moved = d.moved || Math.hypot(p.x - d.start.x, p.y - d.start.y) > 3;
    if (d.moved) S.overrides.set(d.id, clampMove({ ...S.board.elements[d.id], ...d.origin }, p.x - d.start.x, p.y - d.start.y));
  }
  scheduleRender();
});

const finishDrag = (e, cancelled = false) => {
  const d = S.drag;
  S.drag = null;
  if (!d) return;
  const p = toWorld(e);
  const style = styleNow();
  if (d.kind === 'move') {
    const pending = S.overrides.get(d.id);
    S.overrides.delete(d.id);
    if (!cancelled && d.moved && pending && S.board.elements[d.id]) {
      submit(
        { kind: 'update', id: d.id, patch: { x: pending.x, y: pending.y }, baseRev: d.baseRev },
        { override: { id: d.id, value: pending } },
      );
    }
  } else if (!cancelled && d.kind === 'pen') {
    const pts = simplifyPoints(d.pts);
    const el = { id: uid('el'), ...makeStroke(pts, style) };
    submit({ kind: 'add', element: el }, { ghost: el });
  } else if (!cancelled && d.kind === 'shape') {
    const r = normRect(d.a, d.b);
    if (r.w >= 6 && r.h >= 6) {
      const el = { id: uid('el'), type: S.tool, x: round1(r.x), y: round1(r.y), w: round1(r.w), h: round1(r.h), color: style.color, fill: style.fill, width: style.width };
      submit({ kind: 'add', element: el }, { ghost: el });
    }
  } else if (!cancelled && d.kind === 'note') {
    const text = window.prompt('Texto de la nota:', '');
    if (text !== null) {
      const el = {
        id: uid('el'), type: 'note', x: round1(Math.min(Math.max(0, p.x - 100), WORLD.w - 200)), y: round1(Math.min(Math.max(0, p.y - 70), WORLD.h - 140)),
        w: 200, h: 140, color: style.color, text: text.slice(0, 500),
      };
      submit({ kind: 'add', element: el }, { ghost: el });
    }
  }
  scheduleRender();
};
canvas.addEventListener('pointerup', (e) => finishDrag(e));
canvas.addEventListener('pointercancel', (e) => finishDrag(e, true));

canvas.addEventListener('dblclick', (e) => {
  if (S.tool !== 'select' || !canEdit()) return;
  const hit = topHit(S.board, toWorld(e), resolve);
  if (hit?.type !== 'note') return;
  const text = window.prompt('Editar nota:', hit.text);
  if (text !== null && text !== hit.text) submit({ kind: 'update', id: hit.id, patch: { text: text.slice(0, 500) }, baseRev: hit.rev });
});

// ---------- Herramientas y estilo ----------
const setTool = (tool) => {
  S.tool = tool;
  document.querySelectorAll('.tool').forEach((b) => b.classList.toggle('is-active', b.dataset.tool === tool));
  canvas.dataset.tool = tool;
};
document.querySelectorAll('.tool').forEach((b) => b.addEventListener('click', () => setTool(b.dataset.tool)));

const setColor = (color) => {
  S.style.color = color;
  $('colorInput').value = color;
  document.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('is-active', s.dataset.color === color));
};
SWATCHES.forEach((c) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.dataset.color = c;
  b.style.background = c;
  b.setAttribute('aria-label', `Color ${c}`);
  b.addEventListener('click', () => setColor(c));
  $('swatches').append(b);
});
$('colorInput').addEventListener('input', (e) => setColor(e.target.value));
$('widthInput').addEventListener('input', (e) => {
  S.style.width = Number(e.target.value);
  $('widthOut').textContent = e.target.value;
});
$('fillInput').addEventListener('change', (e) => (S.style.fill = e.target.checked));
setColor(S.style.color);
setTool('select');

const KEYS = { v: 'select', p: 'pen', r: 'rect', e: 'ellipse', n: 'note', x: 'eraser' };
document.addEventListener('keydown', (e) => {
  if (!S.hasJoined || e.target.matches('input, textarea') || e.ctrlKey || e.metaKey) return;
  if (Object.hasOwn(KEYS, e.key.toLowerCase())) return setTool(KEYS[e.key.toLowerCase()]);
  if ((e.key === 'Delete' || e.key === 'Backspace') && S.selectedId && S.board.elements[S.selectedId] && canEdit()) {
    e.preventDefault();
    deleteElement(S.board.elements[S.selectedId]);
  }
  if (e.key === 'Escape') {
    S.selectedId = null;
    scheduleRender();
  }
});

// ---------- Sala: entrar / salir ----------
const showJoinError = (text) => {
  $('joinError').textContent = text;
  $('joinError').hidden = !text;
  $('joinBtn').disabled = false;
  $('joinBtn').textContent = 'Entrar a la sala';
};

const randomRoom = () => {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => chars[b % chars.length]).join('');
};

const enter = (room, name) => {
  const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
  S = { ...initialState(), room, name };
  setColor(S.style.color);
  S.conn = createConnection({ url: `${protocol}://${location.host}/ws`, room, name });
  S.subs = new Subscription();
  S.subs.add(S.conn.messages$.subscribe(onMessage));
  S.subs.add(S.conn.status$.subscribe(setStatus));

  // Ráfaga de movimientos del puntero -> flujo reactivo: como máximo uno cada 50 ms (el último siempre se envía).
  S.subs.add(
    fromEvent(canvas, 'pointermove')
      .pipe(throttleTime(50, asyncScheduler, { leading: true, trailing: true }), map(toWorld))
      .subscribe((p) => S.conn.sendCursor(round1(p.x), round1(p.y))),
  );
};

// Libera conexión y suscripciones RxJS.
function leave() {
  S.subs?.unsubscribe();
  S.conn?.close();
  S = initialState();
  $('app').hidden = true;
  $('join').hidden = false;
  history.replaceState(null, '', location.pathname);
  scheduleRender();
}

$('joinForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const room = $('roomInput').value.trim();
  const name = $('nameInput').value.trim();
  if (!/^[A-Za-z0-9_-]{3,24}$/.test(room)) return showJoinError('El código debe tener de 3 a 24 caracteres: letras, números, - o _.');
  if (name.length < 1 || name.length > 24) return showJoinError('Escribe un nombre de 1 a 24 caracteres.');
  showJoinError('');
  $('joinBtn').disabled = true;
  $('joinBtn').textContent = 'Conectando…';
  enter(room, name);
});
$('newRoomBtn').addEventListener('click', () => ($('roomInput').value = randomRoom()));
$('leaveBtn').addEventListener('click', leave);
$('dropBtn').addEventListener('click', () => {
  toast('Corte simulado: el cliente reintentará con backoff exponencial.', 'info');
  S.conn?.simulateDrop();
});
$('copyLink').addEventListener('click', async () => {
  const link = `${location.origin}/#${S.room}`;
  try {
    await navigator.clipboard.writeText(link);
    toast('Enlace copiado', 'ok');
  } catch {
    window.prompt('Copia el enlace:', link);
  }
});
$('exportBtn').addEventListener('click', () => {
  const off = document.createElement('canvas');
  off.width = WORLD.w;
  off.height = WORLD.h;
  drawScene(off.getContext('2d'), { board: S.board, resolve, ghosts: new Map(), selectedId: null, cursors: new Map(), users: [], you: null, preview: null, now: 0, scale: 1, overlay: false });
  off.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `syncboard-${S.room}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
});
window.addEventListener('resize', scheduleRender);

// Valores iniciales del formulario: nombre recordado y sala desde el enlace compartido (#CODIGO).
$('nameInput').value = safe(() => localStorage.getItem('syncboard:name'), '') ?? '';
const fromHash = decodeURIComponent(location.hash.slice(1));
if (fromHash) $('roomInput').value = fromHash;
(fromHash && $('nameInput').value ? $('joinBtn') : $('nameInput').value ? $('roomInput') : $('nameInput')).focus();
scheduleRender();
