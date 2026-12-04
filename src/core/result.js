// Resultado explícito: toda operación del núcleo devuelve ok(valor) o err(código, mensaje).
// Así los errores son datos (no excepciones) y se pueden componer con `chain`.

export const ok = (value) => ({ ok: true, value });

export const err = (code, message, extra = {}) => ({
  ok: false,
  error: { code, message, ...extra },
});

// chain: aplica `fn` solo si el resultado fue exitoso (cortocircuita en el primer error).
export const chain = (result, fn) => (result.ok ? fn(result.value) : result);

// map: transforma el valor de un resultado exitoso.
export const map = (result, fn) => (result.ok ? ok(fn(result.value)) : result);

// sequence: compone pasos (valor -> Result) en un solo paso. Función de orden superior.
export const sequence =
  (...steps) =>
  (input) =>
    steps.reduce((acc, step) => chain(acc, step), ok(input));
