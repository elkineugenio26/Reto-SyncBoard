// Utilidades funcionales genéricas (puras).

export const pipe =
  (...fns) =>
  (x) =>
    fns.reduce((acc, fn) => fn(acc), x);

export const compose = (...fns) => pipe(...[...fns].reverse());

export const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

// Lectura segura: evita que ids como "constructor" o "__proto__" resuelvan a Object.prototype.
export const getOwn = (obj, key) => (Object.hasOwn(obj, key) ? obj[key] : undefined);

export const pick = (keys) => (obj) =>
  Object.fromEntries(keys.filter((k) => Object.hasOwn(obj, k)).map((k) => [k, obj[k]]));

export const omitKey = (obj, key) =>
  Object.fromEntries(Object.entries(obj).filter(([k]) => k !== key));

// appendCapped(max)(lista, item): agrega al final y conserva solo los últimos `max` (inmutable).
export const appendCapped = (max) => (list, item) => [...list, item].slice(-max);
