# SyncBoard · lienzo colaborativo en tiempo real

Programación Funcional · Unidad 4 · Reto integrador

Pizarra compartida: varias personas entran a una misma **sala** con un código, dibujan **trazos, figuras y notas adhesivas**, y ven los cambios y los **cursores** de los demás al instante, sin recargar la página.

> **Stack:** Node.js · `ws` (WebSocket) · RxJS · JavaScript (ESM) · Canvas API · Cloudflare Tunnel
> **Arquitectura:** Functional Core, Imperative Shell (FCIS) · el servidor es la fuente autoritativa y versiona cada operación.

## Integrantes

| Integrante | Rol / aportes principales |
|---|---|
| Elkin Alessandro Eugenio Meneses | Repositorio, ejecución del servidor y túnel, captura de métricas, video |
| Carlos Daniel Bernabe Borbor | Pruebas colaborativas remotas, evidencias, declaración de uso de IA |

**Video demostrativo (3–5 min):** [Ver video en Google Drive](https://drive.google.com/file/d/1RTF5aNMz6Ys8sD-jC6bFh4_WruwtR9yY/view?usp=sharing)

---

## 1. Qué hace

| Requisito | Cómo se cumple |
|---|---|
| Salas con código y nombre | `join {room, name}`; el código se valida y normaliza en el servidor. Cada sala tiene su propio tablero y sus miembros: los eventos **no cruzan** salas. |
| Edición colaborativa | Lápiz, rectángulo, elipse, nota adhesiva; **mover**, **editar texto de nota** y **eliminar**. |
| Sincronización inmediata | Cada operación aceptada se difunde por WebSocket a toda la sala. Sin polling. |
| Presencia | Lista de conectados con color y **cursores remotos** con nombre. |
| Historial | Quién hizo qué y a qué hora; las operaciones con conflicto se marcan con ⚡. |
| Recuperación | Al conectar o reconectar, el servidor envía el **snapshot** vigente (elementos + versión + historial) mientras siga activo. La sala se conserva aunque quede vacía. |
| Conflictos | Política *última operación aceptada gana*, con detección y aviso visible (ver §6). |
| Identidad propia | Estilo “papel y tinta”, lienzo de puntos, notas adhesivas, exportación a PNG. |

## 2. Arquitectura (FCIS)

```
 Navegadores (cliente)           Canvas, eventos del usuario, DOM          ← periferia imperativa (cliente)
        │  RxJS: throttle de cursor, ack con timeout, reconexión
        ▼
 Túnel HTTPS / WSS  (Cloudflare Tunnel; una sola URL para HTTP y WebSocket)
        ▼
 Servidor Node.js · ws            sockets, heartbeat, HTTP estático       ← periferia imperativa (servidor)
        │  push(evento)  ───────────────────────────────┐
        ▼                                                │ deliver(destinatarios, mensaje)
 Pipeline RxJS (src/server/pipeline.js)  ────────────────┘
        │  scan(step) · share · filter · groupBy · throttleTime · scan(métricas)
        ▼
 Núcleo funcional (src/core/*)   funciones puras: Result, validación, decide/evolve, sesiones
```

**Regla de oro:** el núcleo no importa `ws`, `http`, `fs`, `Date` ni el DOM. Recibe datos (incluido el reloj: `now`) y devuelve datos.

| Capa | Archivos | Contenido |
|---|---|---|
| **Núcleo funcional** | `src/core/result.js` `fp.js` `validation.js` `board.js` `protocol.js` `session.js` `metrics.js` | Validaciones, reglas del dominio, transformaciones **inmutables**, errores explícitos (`Result`). |
| **Pipeline reactivo** | `src/server/pipeline.js` | Conecta el núcleo con la red mediante observables. |
| **Periferia servidor** | `src/server/app.js` `main.js` `static.js` | Conexiones WebSocket, HTTP estático, heartbeat, límites de tasa, reloj. |
| **Periferia cliente** | `public/js/app.js` `net.js` `render.js` | DOM, Canvas, WebSocket del navegador, reconexión. |
| **Lógica pura del cliente** | `public/js/geometry.js` | Geometría y *hit-testing* (probada desde Node). |

### Núcleo: `decide` / `evolve`

```js
decide(board, op, actor, now) -> Result<event>   // valida y decide; NO cambia estado
evolve(board, event)          -> board'          // aplica un evento ya aceptado; total, puro e idempotente
applyOperation = decide + evolve                 // composición con chain()
```

* El **servidor** usa `decide` + `evolve`: asigna `version` consecutiva, `rev` por elemento, autor y hora.
* El **cliente importa el mismo `evolve`** (se sirve en `/core/board.js`) para reproducir los eventos ya aceptados. Servidor y clientes **no pueden divergir en las reglas**.
* `session.step(hub, evento) -> { hub, outputs, tags }`: todo el comportamiento de salas es una función pura. `outputs` son *descripciones* de mensajes a enviar (`{recipients, message, channel}`); la periferia los entrega.

### Qué es asíncrono y qué es síncrono

| Asíncrono (eventos / I/O, event loop) | Síncrono (transformaciones puras del dominio) |
|---|---|
| Aceptar conexiones y mensajes WebSocket (`ws.on('message')`) | `parseClientMessage`, `validate*` |
| Entregar mensajes (`ws.send` con callback) | `decide`, `evolve`, `applyOperation` |
| Heartbeat (`setInterval` + ping/pong) y cierre ordenado | `session.step`, `metricsReducer` |
| Servir archivos (`stat`, `createReadStream`) | `geometry.*` (hit-test, simplificación, ajuste de texto) |
| **Espera de confirmación con límite de tiempo** (`sendOp`: ack / reject / timeout) | |
| Reconexión con *backoff* exponencial (`setTimeout`) | |
| Ventanas de tiempo de `throttleTime` / `debounceTime` | |

Un único hilo atiende a todos los clientes: no hay operaciones bloqueantes en el camino de un mensaje (el núcleo es CPU-ligero y los límites de tamaño evitan trabajo desmedido).

## 3. Programación reactiva (RxJS)

```
inbound$ (Subject)      ← la periferia hace push({type:'message'|'disconnect', ...})
   │ scan(safeStep)     ← estado del hub + step() puro; un fallo se aísla en 'internal.error'
   │ share()            ← un solo cálculo, varios consumidores
   ├── Consumidor 1 · SINCRONIZACIÓN
   │     mergeMap(outputs) → filter(canal)
   │       edit / control ──────────────────────────► deliver()        (sin throttle: nunca se pierde una operación)
   │       presence ─ groupBy(sala) → throttleTime(150ms, leading+trailing) ─► deliver()
   │       cursor   ─ groupBy(cliente) → throttleTime(40ms, leading+trailing) ► deliver()
   ├── Consumidor 2 · MÉTRICAS   map(tags) → filter → scan(metricsReducer) → BehaviorSubject
   └── Consumidor 3 · LOG        metrics$ → sampleTime(10s) → distinctUntilChanged → console   (main.js)
```

| Operador | Dónde | Por qué |
|---|---|---|
| `scan` | pipeline | Es el “reductor” del servidor: `(estado, evento) → estado`. Mantiene el hub inmutable. |
| `share` | pipeline | Un solo cómputo del núcleo, compartido por sincronización y métricas. |
| `filter` / `map` / `mergeMap` | pipeline | Separar canales, extraer etiquetas y aplanar la lista de salidas. |
| `groupBy` (+ `duration`) | pipeline | Throttle **por sala** / **por cliente**; el grupo se cierra tras 5 s de inactividad (sin fugas). |
| `throttleTime(leading+trailing)` | presencia y cursor | Controla ráfagas. `trailing:true` garantiza que **el último valor siempre se entrega** (el intermedio sí puede descartarse porque el siguiente lo reemplaza). |
| `catchError` | cada consumidor | Un error no tumba el flujo; se informa y continúa. |
| `Subscription` + `dispose()` | pipeline / cliente | Se **liberan todas las suscripciones** al cerrar el servidor o salir de la sala. |
| `merge`, `take(1)`, `timeout`, `firstValueFrom` | cliente `net.js` | Esperar el `ack` de una operación **con límite de tiempo** (5 s) como una `Promise`. |
| `fromEvent` + `throttleTime` | cliente `app.js` | Los movimientos del puntero se envían como máximo cada 50 ms. |

**Garantía clave:** las operaciones de edición viajan por el canal `edit`, que **no pasa por ningún throttle**. La prueba `NO se pierde ninguna operación confirmada aunque haya ráfagas de cursor y presencia` lo verifica (200 cursores + 50 operaciones → 50 operaciones entregadas, en orden y con versiones 1…50).

## 4. Protocolo de eventos (JSON sobre WebSocket)

### Cliente → servidor

| Mensaje | Campos | Notas |
|---|---|---|
| `join` | `room`, `name` | Obligatorio antes de operar. Sala: `[A-Za-z0-9_-]{3,24}` (se pasa a mayúsculas). Nombre: 1–24 caracteres. |
| `op` | `opId`, `op` | `op.kind` ∈ `add` · `update` · `delete`. `opId` lo genera el cliente para correlacionar la respuesta. |
| `cursor` | `x`, `y` | Coordenadas del mundo (1600×1000). Efímero. |

Operaciones (`op`):

```jsonc
{ "kind": "add",    "element": { "id": "el7f3k…", "type": "rect", "x": 10, "y": 20, "w": 100, "h": 50, "color": "#e4572e", "fill": null, "width": 4 } }
{ "kind": "update", "id": "el7f3k…", "patch": { "x": 300, "y": 120 }, "baseRev": 2 }   // baseRev = revisión que el cliente vio
{ "kind": "delete", "id": "el7f3k…", "baseRev": 2 }
```

Tipos de elemento: `stroke` (`points` relativos a `x,y`), `rect`, `ellipse` (`w,h,fill,width`), `note` (`w,h,text`).

### Servidor → cliente

| Mensaje | Destinatarios | Contenido |
|---|---|---|
| `joined` | solo quien entra | `room`, `you {id,name,color}`, `snapshot {version, elements[], history[]}`, `users[]` |
| `presence` | resto de la sala | `users[]` (limitado con throttle; el último estado siempre llega) |
| `op` | **toda** la sala (incluye al autor) | `event {version, kind, id, elementType, rev, by{id,name}, at, conflict, element\|patch}` |
| `ack` | solo el autor | `opId`, `version`, `rev`, `conflict` |
| `reject` | solo el autor | `opId`, `code`, `message` (el estado no cambia) |
| `cursor` | resto de la sala | `id`, `x`, `y` (limitado con throttle) |
| `error` | quien lo causó | `code`, `message` (mensaje inválido, sala inválida…) |

Orden garantizado: `op` (a todos) y luego `ack` (al autor). `event.version` es consecutivo por sala; si un cliente detecta un hueco, se **resincroniza** reconectando.

Códigos de error: `BAD_JSON` `BAD_MESSAGE` `TOO_LARGE` `UNKNOWN_TYPE` `INVALID_ROOM` `INVALID_NAME` `INVALID_OP_ID` `UNKNOWN_OP` `INVALID_ELEMENT` `INVALID_PATCH` `INVALID_ID` `DUPLICATE_ID` `NOT_FOUND` `BOARD_FULL` `ROOM_FULL` `ROOM_LIMIT` `ALREADY_JOINED` `NOT_JOINED`.

## 5. Estado compartido y versionado

* El servidor mantiene un `board` por sala: `{ version, elements, order, history }`.
* Cada operación aceptada incrementa `version` (orden total por sala) y la `rev` del elemento afectado; queda registrada en `history` (últimas 200) con autor y hora.
* Los clientes **no** aplican cambios por su cuenta: solo los reflejan cuando llega el `op` del servidor. Mientras esperan el `ack` muestran una *vista previa* local (elemento semitransparente o arrastre) que se descarta al confirmarse.

## 6. Política de conflictos

**Política: _última operación aceptada gana_ (last-write-wins) por elemento, con detección explícita.**

* El servidor procesa las operaciones **una por una** en el orden en que llegan; ese orden es la verdad.
* Cada elemento tiene una `rev`. El cliente envía `baseRev` (la `rev` que vio al empezar a editar).
* Hay **conflicto** cuando `baseRev < rev vigente` **y** la última edición la hizo **otra persona**. La operación **igual se aplica** (gana la última aceptada) pero se marca en el evento (`conflict {baseRev, currentRev, overwrote, overwroteId, policy}`).
* Como los parches son parciales, cambios en **campos distintos** se combinan (p. ej. uno mueve una nota y otro edita su texto); si tocan el **mismo campo**, queda el de la última operación aceptada.
* Editar un elemento que otra persona ya **eliminó** devuelve `reject NOT_FOUND`: nadie “resucita” elementos.

**Por qué esta política:** es simple, determinista (un solo orden en el servidor), fácil de explicar y de probar, y suficiente para un lienzo donde editar es mover/estilizar. No requiere CRDT ni transformación operacional.

**Cómo se ve:**
1. Ana y Beto agarran el **mismo rectángulo** (rev 2) con la herramienta *Mover*.
2. Ana lo suelta primero → rev 3. Beto lo suelta después con `baseRev = 2`.
3. El servidor acepta a Beto (rev 4) y marca el conflicto. **Beto** ve “⚡ Conflicto: Ana modificó este elemento…”, **Ana** ve “⚡ Beto modificó el mismo elemento después que tú…”, y el historial muestra la entrada con ⚡.
4. **Todos** (y quien entre después) ven el mismo estado final, el de Beto: coherencia garantizada porque todos reproducen la misma secuencia de eventos.

La prueba `CONFLICTO: dos usuarios mueven el mismo elemento a la vez…` (integración) y `convergencia: reproducir los eventos…` (núcleo) lo verifican automáticamente.

## 7. Instalación y ejecución

Requisitos: **Node.js ≥ 18** (probado con 22).

```bash
npm install
npm start                 # http://localhost:3000
npm test                  # pruebas automatizadas
```

Variables opcionales: `PORT` (3000), `HOST` (`127.0.0.1`; usa `0.0.0.0` para probar con celulares en la misma red Wi-Fi), `VERBOSE=1` (log de conexiones).
Windows PowerShell: `$env:PORT=3000; npm start`

> **Windows:** si PowerShell muestra *"la ejecución de scripts está deshabilitada en este sistema"*, usa `npm.cmd` en lugar de `npm` (`npm.cmd install`, `npm.cmd start`, `npm.cmd test`). Para detener el servidor: `Ctrl+C` y responder `S`.

Endpoints útiles: `GET /healthz` y `GET /metrics` (contadores del consumidor de métricas).

### Uso

1. Abre la app, escribe un **código de sala** (o pulsa *Nueva*) y tu **nombre**.
2. Herramientas: **V** mover · **P** lápiz · **R** rectángulo · **E** elipse · **N** nota · **X** borrar · **Supr** elimina lo seleccionado · doble clic en una nota para editarla.
3. *Copiar enlace* da `https://…/#CODIGO`: quien lo abra solo escribe su nombre.
4. *Simular corte* cierra el socket para demostrar la **reconexión automática**.

## 8. Túnel (prueba remota)

Una persona ejecuta el servidor y expone **un solo origen** (interfaz + WebSocket) con HTTPS/WSS:

```bash
npm start
cloudflared tunnel --url http://localhost:3000      # imprime https://<algo>.trycloudflare.com
```

Instalar `cloudflared`: Windows `winget install --id Cloudflare.cloudflared` · macOS `brew install cloudflared` · Linux: ver la documentación de Cloudflare.

* El cliente deduce `wss://` automáticamente cuando la página se sirve por HTTPS.
* El servidor valida que el `Origin` del navegador coincida con el `Host` (evita que otra web se conecte a tu servidor).
* **Al terminar las pruebas, cierra el túnel (`Ctrl+C`).** La URL es temporal y cambia cada vez; el estado de las salas vive en memoria y se pierde si se reinicia el servidor.

## 9. Pruebas

### 9.1 Automatizadas (`npm test` — 72 pruebas, 0 fallos)

| Archivo | Qué verifica |
|---|---|
| `test/board.test.js` | Núcleo: add/update/delete, **inmutabilidad** (objetos congelados), versionado, **conflicto**, **convergencia** al reproducir eventos, idempotencia, snapshot, seguridad (`__proto__`), límites. |
| `test/validation.test.js` | `Result`/`chain`/`sequence`, `pipe`/`compose`, validación de sala, nombre, elementos, números; reductor de métricas. |
| `test/session.test.js` | Protocolo y salas puras: join, difusión, **aislamiento**, rechazos, reconexión, presencia, cursor, límites. |
| `test/pipeline.test.js` | RxJS: **ráfagas de cursor/presencia limitadas sin perder el último valor**, **ninguna operación perdida**, métricas, **errores aislados**, `dispose`. |
| `test/net.test.js` | Cliente: **espera con timeout** (ack, reject→`OpError`, `TimeoutError`, corte de conexión), **reconexión** con `join` repetido, `close()`. |
| `test/geometry.test.js` | Geometría pura del cliente: hit-test, simplificación, ajuste de texto, límites. |
| `test/integration.test.js` | Servidor real + clientes `ws`: dos usuarios, aislamiento, **reconexión con estado**, **conflicto**, mensajes inválidos, presencia, Origin, HTTP y *path traversal*. |

Además se hizo una verificación de extremo a extremo con **Chromium (Playwright)** y varios usuarios: sincronización, conflicto con avisos, reconexión con recuperación de estado y diseño móvil sin desbordes.

### 9.2 Colaborativas remotas (con túnel y dispositivos distintos)

**Fecha:** 06/12/2026 · **URL temporal usada:** `https://newman-engines-jill-monday.trycloudflare.com/` (ya cerrada) · **Sala:** `4HTP82` · **Dispositivos:** PC Windows + Celular Android

| # | Prueba | Pasos | Resultado esperado | Resultado obtenido | ✔/✘ |
|---|---|---|---|---|---|
| R1 | Acceso a la misma sala | Todos abren el enlace y entran con el mismo código | Todos aparecen en *Conectados* | Ambos dispositivos ingresaron a `4HTP82` y aparecieron en *Conectados* ([ver captura](docs/evidencias/R1-acceso-sala.jpeg)) | ✔ |
| R2 | Edición simultánea | Todos dibujan a la vez (figuras, trazos, notas) | Todos ven todo al instante | Trazos, figuras y nota adhesiva sincronizados al instante ([ver captura](docs/evidencias/R2-edicion-simultanea.jpeg)) | ✔ |
| R3 | Aislamiento | Una persona entra a otra sala y dibuja | Las salas no se ven entre sí | La segunda sala mantuvo su propio lienzo y miembros sin mezclarse ([ver captura](docs/evidencias/R3-aislamiento-salas.jpeg)) | ✔ |
| R4 | Conflicto | Dos personas mueven la **misma** figura a la vez | Aviso ⚡, historial marcado, **mismo estado final** en todos | Aviso visible y entrada marcada con ⚡ (*conflicto · sobrescribió*) con estado final idéntico ([ver captura](docs/evidencias/R4-conflicto-lww.jpeg)) | ✔ |
| R5 | Reconexión (*Simular corte*) | Una persona pulsa *Simular corte* | Pasa a “Reconectando…”, vuelve y recibe el estado | Mostró *Reconectando…* ([captura 1](docs/evidencias/R5a-simular-corte-reconectando.jpeg)) y recuperó `v63, 51 elementos` al volver a *En línea* ([captura 2](docs/evidencias/R5b-simular-corte-recuperado.jpeg)) | ✔ |
| R6 | Reconexión real | Una persona activa modo avión 10 s mientras otros dibujan, y lo desactiva | Al volver ve lo dibujado mientras no estaba | El celular recibió el snapshot vigente con los elementos dibujados durante el corte ([ver captura](docs/evidencias/R6-reconexion-real.jpeg)) | ✔ |
| R7 | Cursores y presencia | Mover el puntero y entrar/salir | Cursores con nombre; lista actualizada | Cursores remotos con nombre en tiempo real y lista *Conectados* actualizada ([ver captura](docs/evidencias/R7-cursores-presencia.jpeg)) | ✔ |
| R8 | Cierre | Cerrar el túnel (`Ctrl+C`) | El enlace deja de funcionar | Al detener `cloudflared`, la URL temporal dejó de responder ([ver captura](docs/evidencias/R8-cierre-tunel.jpeg)) | ✔ |

Captura de `GET /metrics` al final de la prueba ([ver captura](docs/evidencias/metrics.jpeg)):

```json
{
  "uptimeSeconds": 1017,
  "connections": 2,
  "messagesIn": 2028,
  "joins": 6,
  "leaves": 4,
  "opsAccepted": 66,
  "opsRejected": 0,
  "conflicts": 1,
  "cursors": 1956,
  "invalid": 0,
  "internalErrors": 0
}
```

## 10. Seguridad

* Todo mensaje se **valida en el servidor** (tipo, tamaño ≤ 128 KB, código de sala, nombre, campos y rangos de cada elemento). Se descartan campos desconocidos.
* Nombres y textos se muestran con `textContent` / `fillText`: **nunca** se interpretan como HTML.
* Límite de 120 mensajes/s por conexión, 20 usuarios por sala, 500 salas, 2000 elementos por lienzo; consumidores lentos se desconectan.
* Cabeceras de seguridad (CSP, `nosniff`), rutas estáticas protegidas contra *path traversal*, verificación de `Origin`.
* Sin credenciales ni secretos. Usar solo datos ficticios en las pruebas.
* **Limitaciones conocidas:** sin autenticación (cualquiera con el código entra), estado solo en memoria, un único servidor.

## 11. Declaración de uso de IA

Se usó **Claude (Anthropic)** como herramienta de ingeniería para: proponer la arquitectura FCIS, generar el código inicial del núcleo funcional, el pipeline RxJS, el servidor, el cliente y las pruebas, y redactar esta documentación; además de apoyo para depurar la liberación de listeners en el cliente y ampliar las pruebas de conflictos.

Cómo se verificó el trabajo generado:
- [x] Leímos y entendimos cada módulo; cada integrante puede explicar los suyos.
- [x] Ejecutamos `npm test` (72 pruebas, 0 fallos) tras corregir la liberación de listeners en el cliente y ampliar las pruebas de conflictos.
- [x] Probamos manualmente con varios dispositivos y el túnel (§9.2).
- [x] Adaptamos el diseño visual y las decisiones (política de conflictos, límites) a nuestro criterio.
- [x] Revisamos que no haya credenciales ni dependencias generadas (`node_modules`) en el repositorio.

## 12. Estructura del repositorio

```
├── src/
│   ├── core/            ← NÚCLEO FUNCIONAL (puro)
│   │   ├── result.js  fp.js  validation.js  board.js  protocol.js  session.js  metrics.js
│   └── server/          ← PERIFERIA + PIPELINE
│       ├── pipeline.js  app.js  static.js  main.js
├── public/              ← CLIENTE
│   ├── index.html  style.css
│   └── js/ app.js  net.js  render.js  geometry.js
├── test/                ← pruebas automatizadas (node:test)
├── docs/                ← evidencias de pruebas remotas
├── package.json  package-lock.json  .gitignore  README.md
```

No se versiona `node_modules/` (se genera con `npm install`).
