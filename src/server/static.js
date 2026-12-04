// Resolución segura de rutas estáticas (pura: no toca el disco).
import path from 'node:path';

export const CONTENT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

// Qué prefijo de URL se sirve desde qué carpeta/archivo.
export const buildRoutes = ({ publicDir, coreDir, rxjsFile }) => ({
  files: { '/vendor/rxjs.umd.min.js': rxjsFile },
  dirs: [
    { prefix: '/core/', dir: coreDir },
    { prefix: '/', dir: publicDir },
  ],
});

// Devuelve la ruta absoluta del archivo a servir, o null si la URL no es válida / intenta escapar.
export const resolveStatic = (urlPath, routes) => {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return null;
  }
  if (decoded.includes('\0') || decoded.includes('\\')) return null;
  const clean = decoded === '/' ? '/index.html' : decoded;
  if (Object.hasOwn(routes.files, clean)) return routes.files[clean];
  const match = routes.dirs.find((r) => clean.startsWith(r.prefix));
  if (!match) return null;
  const relative = clean.slice(match.prefix.length);
  const target = path.resolve(match.dir, relative);
  const root = path.resolve(match.dir);
  return target.startsWith(root + path.sep) ? target : null;
};

export const contentTypeFor = (file) => CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
