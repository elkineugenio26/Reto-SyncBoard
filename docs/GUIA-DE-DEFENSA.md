# Guía de defensa y del video (3–5 min)

Todos deben poder explicar el código que usan. Esta guía resume **dónde está cada idea** y las preguntas más probables.

## Mapa rápido: “¿dónde está…?”

| Idea | Archivo | Qué señalar |
|---|---|---|
| Función pura que valida y decide | `src/core/board.js` → `decide` | Recibe `(board, op, actor, now)` y devuelve `Result`; no toca red ni reloj. |
| Transformación inmutable | `src/core/board.js` → `evolve` | Siempre devuelve un objeto nuevo (`{...board, ...}`), jamás muta. |
| Error explícito, no excepción | `src/core/result.js` | `ok` / `err` / `chain` / `sequence` (orden superior). |
| Composición | `result.js` → `sequence`; `fp.js` → `pipe`/`compose` | Pasos pequeños que se encadenan. |
| Reglas separadas de listeners | `src/core/session.js` → `step` | `app.js` solo hace `pipeline.push(...)` y `deliver(...)`. |
| Flujo observable + 2 consumidores | `src/server/pipeline.js` | `scan` → `share` → sincronización y métricas. |
| Ráfagas sin perder operaciones | `pipeline.js` | `edit` sin throttle; `presence`/`cursor` con `throttleTime(leading+trailing)`. |
| Espera asíncrona con límite de tiempo | `public/js/net.js` → `sendOp` | `merge + take(1) + timeout` → `Promise`. |
| Reconexión | `public/js/net.js` | Backoff exponencial + `join` repetido → `snapshot`. |
| Liberar suscripciones | `pipeline.js` → `dispose`; `public/js/app.js` → `leave` | `Subscription.unsubscribe()`. |
| Conflictos | `board.js` → `detectConflict` | `baseRev < rev` y otro autor. |

## Preguntas probables

**¿Por qué FCIS?** El núcleo se prueba sin red ni DOM (las 69 pruebas corren en unos 4 s). La periferia queda delgada y cambiar de `ws` a otra librería no toca las reglas.

**¿Qué es asíncrono aquí y qué no?** Asíncrono: sockets, entrega de mensajes, heartbeat, timeouts, reconexión, ventanas de `throttleTime`. Síncrono: validar, `decide`, `evolve`, `step` (ver tabla del README §2).

**¿Cómo evitan perder operaciones con el throttle?** Cada salida del núcleo trae un *canal*. Solo `presence` y `cursor` pasan por `throttleTime`; `edit` y `control` van directo. Además `trailing: true` asegura que el último valor de una ráfaga se entrega.

**¿Por qué `share()`?** Para ejecutar el núcleo **una sola vez** por evento aunque haya varios consumidores (si no, cada suscriptor reejecutaría el `scan`).

**¿Qué pasa si dos usuarios editan lo mismo?** README §6. El servidor serializa; gana la última aceptada; se marca el conflicto con `baseRev`/`rev`. Todos convergen porque reproducen los mismos eventos con el mismo `evolve`.

**¿Y si el servidor no responde?** `sendOp` falla con `TimeoutError` a los 5 s, se avisa al usuario y se fuerza reconexión (`reconnectNow`).

**¿Cómo se recupera un cliente que vuelve?** Abre un socket nuevo, repite `join` y recibe `snapshot` (elementos + versión + historial). El cliente reemplaza su estado por el del servidor.

**¿Por qué el cliente importa `/core/board.js`?** Para no duplicar reglas: el cliente solo reproduce eventos ya aceptados (`evolve`, `isNextEvent`).

**¿Qué NO hace (limitaciones)?** Sin autenticación ni persistencia; un solo servidor; LWW pierde el cambio sobrescrito (se avisa, pero no se fusiona).

**¿Cómo validaron que funciona?** `npm test` + prueba con varios dispositivos y el túnel (README §9.2).

## Guion sugerido del video (≈4 min, todos participan)

| Tiempo | Quién | Qué mostrar |
|---|---|---|
| 0:00–0:30 | Integrante 1 | Qué es SyncBoard y el stack. Mostrar el túnel (`cloudflared …`) y el enlace compartido. |
| 0:30–1:30 | Todos | Cada uno entra **desde su dispositivo**; edición simultánea; presencia y cursores. |
| 1:30–2:15 | Integrantes 2 y 3 | **Conflicto**: mover la misma figura a la vez; mostrar aviso ⚡ e historial. |
| 2:15–3:00 | Integrante 4 | **Reconexión**: modo avión o *Simular corte*; los demás dibujan; al volver recupera el estado. |
| 3:00–4:00 | Alternando | Decisiones técnicas: FCIS (`board.js`), pipeline RxJS (`pipeline.js`, throttle), `sendOp` con timeout, `npm test` en verde. |
| 4:00–4:20 | Uno | Cerrar el túnel. |
