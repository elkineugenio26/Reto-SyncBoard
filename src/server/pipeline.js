// Pipeline reactivo (RxJS). Conecta la periferia (WebSocket) con el núcleo funcional.
//
//   inbound$ (Subject)                  <- la periferia empuja eventos: mensaje crudo / desconexión
//      │  scan(safeStep)                 <- núcleo puro: step(hub, evento) -> { hub, outputs, tags }
//      │  share()                        <- un solo cálculo, varios consumidores
//      ├─► Consumidor 1: SINCRONIZACIÓN  mergeMap(outputs) -> por canal -> deliver()
//      │       edit/control : sin throttle (jamás se descartan operaciones confirmadas)
//      │       presence     : groupBy(sala) + throttleTime(leading+trailing)
//      │       cursor       : groupBy(cliente) + throttleTime(leading+trailing)
//      └─► Consumidor 2: MÉTRICAS        map(tags) -> filter -> scan(metricsReducer)
//
// `trailing: true` garantiza que el ÚLTIMO valor de una ráfaga siempre se entregue, de modo que
// el throttle solo descarta estados intermedios de presencia/cursor (que el último reemplaza).
import { Subject, BehaviorSubject, Subscription, asyncScheduler, merge } from 'rxjs';
import { scan, map, filter, share, mergeMap, groupBy, throttleTime, debounceTime, catchError } from 'rxjs/operators';
import { EMPTY } from 'rxjs';
import { emptyHub, step } from '../core/session.js';
import { emptyMetrics, metricsReducer } from '../core/metrics.js';

// Aísla fallos inesperados: un evento que lance excepción no mata el flujo ni corrompe el hub.
const safeStep = (acc, event) => {
  try {
    const { hub, outputs, tags } = step(acc.hub, event);
    return { hub, outputs, tags };
  } catch (error) {
    return { hub: acc.hub, outputs: [], tags: ['internal.error'], error };
  }
};

// Limita la frecuencia por clave (sala o cliente). El grupo se cierra tras 5 s sin actividad
// para no acumular un grupo por cada conexión que haya existido.
const throttlePerKey = (ms, scheduler) => (source$) =>
  source$.pipe(
    groupBy((o) => o.key, { duration: (group$) => group$.pipe(debounceTime(5000, scheduler)) }),
    mergeMap((group$) => group$.pipe(throttleTime(ms, scheduler, { leading: true, trailing: true }))),
  );

export const createPipeline = ({
  deliver,
  presenceMs = 150,
  cursorMs = 40,
  scheduler = asyncScheduler,
  onError = (e) => console.error('[pipeline]', e),
}) => {
  const inbound$ = new Subject();
  const metricsSubject = new BehaviorSubject(emptyMetrics());
  const subscriptions = new Subscription();

  const results$ = inbound$.pipe(
    scan((acc, event) => safeStep(acc, event), { hub: emptyHub(), outputs: [], tags: [] }),
    share(),
  );

  const outputs$ = results$.pipe(mergeMap((r) => r.outputs));
  const byChannel = (...channels) => filter((o) => channels.includes(o.channel));

  const sync$ = merge(
    outputs$.pipe(byChannel('edit', 'control')),
    outputs$.pipe(byChannel('presence'), throttlePerKey(presenceMs, scheduler)),
    outputs$.pipe(byChannel('cursor'), throttlePerKey(cursorMs, scheduler)),
  );

  const metrics$ = results$.pipe(
    map((r) => r.tags),
    filter((tags) => tags.length > 0),
    scan(metricsReducer, emptyMetrics()),
  );

  const guarded = (label) => catchError((e) => (onError(new Error(`${label}: ${e?.message ?? e}`)), EMPTY));

  // Consumidor 1 — sincronización (efecto: entregar por la red)
  subscriptions.add(
    sync$.pipe(guarded('sync')).subscribe((o) => {
      try {
        deliver(o.recipients, o.message);
      } catch (e) {
        onError(e);
      }
    }),
  );

  // Consumidor 2 — métricas
  subscriptions.add(metrics$.pipe(guarded('metrics')).subscribe((m) => metricsSubject.next(m)));

  return {
    push: (event) => inbound$.next(event),
    metrics$: metricsSubject.asObservable(),
    getMetrics: () => metricsSubject.getValue(),
    // Libera todas las suscripciones y completa los flujos.
    dispose: () => {
      subscriptions.unsubscribe();
      inbound$.complete();
      metricsSubject.complete();
    },
  };
};
