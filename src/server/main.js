// Punto de entrada: arranca el servidor y conecta un tercer consumidor reactivo (log de métricas).
import { sampleTime, distinctUntilChanged } from 'rxjs/operators';
import { createApp } from './app.js';

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1'; // usa HOST=0.0.0.0 para probar desde la red local
const verbose = process.env.VERBOSE === '1';

const app = createApp({
  port,
  host,
  log: (kind, detail) => verbose && console.log(`[${new Date().toISOString()}] ${kind} ${detail ?? ''}`),
});

// Consumidor 3: cada 10 s, si las métricas cambiaron, se imprime un resumen.
const metricsLog = app.pipeline.metrics$
  .pipe(
    sampleTime(10_000),
    distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
  )
  .subscribe((m) => console.log('[metrics]', JSON.stringify(m)));

const actualPort = await app.listen();
console.log(`SyncBoard escuchando en http://${host}:${actualPort}`);
console.log(`Túnel:  cloudflared tunnel --url http://localhost:${actualPort}`);

let closing = false;
const shutdown = async () => {
  if (closing) return;
  closing = true;
  console.log('\nCerrando SyncBoard…');
  metricsLog.unsubscribe();
  await app.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
