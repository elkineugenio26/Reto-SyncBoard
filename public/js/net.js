// Conexión del cliente: WebSocket + RxJS.
//
//  - messages$ : Subject con todo lo que llega del servidor (consumido por la UI).
//  - status$   : BehaviorSubject('connecting' | 'online' | 'reconnecting' | 'closed').
//  - sendOp()  : ASINCRONÍA CON LÍMITE DE TIEMPO. Devuelve una Promise que se resuelve con el `ack`
//                del servidor, o se rechaza si llega un `reject`, se pierde la conexión o vence el
//                timeout. Se construye componiendo operadores: merge + filter + take + timeout.
//  - Reconexión automática con backoff exponencial + jitter; al reconectar se vuelve a hacer `join`
//    y el servidor responde con el estado vigente (snapshot).
const { Subject, BehaviorSubject, merge, throwError, firstValueFrom } = window.rxjs;
const { filter, map, mergeMap, take, timeout } = window.rxjs;

export class OpError extends Error {
  constructor({ code, message }) {
    super(message);
    this.name = 'OpError';
    this.code = code;
  }
}

const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
export const uid = (prefix = '') => {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return prefix + Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
};

export const createConnection = ({ url, room, name, ackTimeoutMs = 5000 }) => {
  const messages$ = new Subject();
  const status$ = new BehaviorSubject('connecting');
  const lost$ = new Subject(); // emite cada vez que se pierde un socket (para fallar las esperas pendientes)
  let ws = null;
  let attempt = 0;
  let retryTimer = null;
  let closedByUser = false;
  let joined = false;

  const replies$ = messages$.pipe(filter((m) => m.type === 'ack' || m.type === 'reject'));

  const clearRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = null;
  };

  const scheduleRetry = () => {
    if (closedByUser || retryTimer) return;
    status$.next('reconnecting');
    const delay = Math.min(8000, 500 * 2 ** attempt) + Math.random() * 300;
    attempt += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, delay);
  };

  const connect = () => {
    clearRetry();
    joined = false;
    status$.next(attempt === 0 ? 'connecting' : 'reconnecting');
    const socket = new WebSocket(url);
    ws = socket;
    socket.onopen = () => socket.send(JSON.stringify({ type: 'join', room, name }));
    socket.onmessage = (event) => {
      if (socket !== ws) return;
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === 'joined') {
        joined = true;
        attempt = 0;
        status$.next('online');
      }
      messages$.next(msg);
    };
    socket.onclose = () => {
      if (socket !== ws) return; // evento de un socket ya descartado
      joined = false;
      lost$.next();
      scheduleRetry();
    };
    socket.onerror = () => {}; // siempre va seguido de onclose
  };

  // Descarta el socket actual (aunque parezca vivo) y abre uno nuevo ya mismo.
  const reconnectNow = () => {
    if (closedByUser) return;
    const old = ws;
    ws = null;
    if (old) {
      old.onclose = null;
      old.close();
    }
    lost$.next();
    attempt = 0;
    connect();
  };

  const sendRaw = (obj) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
  };

  const sendOp = (op) => {
    if (!joined) return Promise.reject(new Error('Sin conexión con el servidor'));
    const opId = uid('op');
    const reply$ = merge(
      replies$.pipe(filter((m) => m.opId === opId)),
      lost$.pipe(mergeMap(() => throwError(() => new Error('Se perdió la conexión antes de confirmar')))),
    ).pipe(
      take(1),
      timeout({ first: ackTimeoutMs }), // espera con límite de tiempo
      map((m) => {
        if (m.type === 'reject') throw new OpError(m);
        return m;
      }),
    );
    const promise = firstValueFrom(reply$); // se suscribe ANTES de enviar
    sendRaw({ type: 'op', opId, op });
    return promise;
  };

  const sendCursor = (x, y) => joined && sendRaw({ type: 'cursor', x, y });

  // Móviles: al volver a la pestaña o recuperar red, no esperar al backoff.
  const wake = () => {
    if (!closedByUser && !joined && (!ws || ws.readyState !== WebSocket.CONNECTING)) reconnectNow();
  };
  const onVisibility = () => document.visibilityState === 'visible' && wake();

  const close = () => {
    closedByUser = true;
    clearRetry();
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', onVisibility);
    const old = ws;
    ws = null;
    if (old) {
      old.onclose = null;
      old.close();
    }
    status$.next('closed');
    lost$.complete();
    messages$.complete();
  };

  window.addEventListener('online', wake);
  document.addEventListener('visibilitychange', onVisibility);

  connect();

  return {
    messages$,
    status$,
    sendOp,
    sendCursor,
    reconnectNow,
    // Demo: corta la conexión como si se cayera la red; la reconexión automática se encarga del resto.
    simulateDrop: () => ws && ws.close(),
    close,
    isOnline: () => joined,
  };
};
