// Geometría del lienzo: funciones puras (sin DOM), reutilizables y probables desde Node.
// Los trazos guardan sus puntos RELATIVOS a (x, y), de modo que mover un trazo = cambiar x, y.

export const WORLD = Object.freeze({ w: 1600, h: 1000 });

export const round1 = (n) => Math.round(n * 10) / 10;
export const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

export const normRect = (a, b) => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x),
  h: Math.abs(a.y - b.y),
});

// Reduce puntos muy cercanos (y limita el total) para que el mensaje sea pequeño.
export const simplifyPoints = (pts, minDist = 2, maxPoints = 1500) => {
  const kept = pts.reduce((acc, p, i) => {
    const last = acc.at(-1);
    const far = !last || Math.hypot(p.x - last.x, p.y - last.y) >= minDist;
    return far || i === pts.length - 1 ? [...acc, p] : acc;
  }, []);
  if (kept.length <= maxPoints) return kept;
  const step = Math.ceil(kept.length / maxPoints);
  return kept.filter((_, i) => i % step === 0 || i === kept.length - 1).slice(0, maxPoints);
};

// Construye el elemento "stroke" (sin id) a partir de puntos absolutos.
export const makeStroke = (pts, { color, width }) => {
  const minX = Math.min(...pts.map((p) => p.x));
  const minY = Math.min(...pts.map((p) => p.y));
  return {
    type: 'stroke',
    x: round1(minX),
    y: round1(minY),
    color,
    width,
    points: pts.map((p) => [round1(p.x - minX), round1(p.y - minY)]),
  };
};

export const elementBounds = (el) => {
  if (el.type !== 'stroke') return { x: el.x, y: el.y, w: el.w, h: el.h };
  const xs = el.points.map((p) => p[0]);
  const ys = el.points.map((p) => p[1]);
  return { x: el.x + Math.min(...xs), y: el.y + Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

export const distToSegment = (p, a, b) => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : clamp(((p.x - a.x) * dx + (p.y - a.y) * dy) / len2, 0, 1);
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

const inRect = (p, r, pad = 0) => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;

export const hitTest = (el, p, tolerance = 6) => {
  switch (el.type) {
    case 'stroke': {
      const pts = el.points.map(([px, py]) => ({ x: el.x + px, y: el.y + py }));
      const reach = el.width / 2 + tolerance;
      if (pts.length === 1) return Math.hypot(p.x - pts[0].x, p.y - pts[0].y) <= reach;
      return pts.some((q, i) => i > 0 && distToSegment(p, pts[i - 1], q) <= reach);
    }
    case 'ellipse': {
      const rx = el.w / 2 + tolerance;
      const ry = el.h / 2 + tolerance;
      const nx = (p.x - (el.x + el.w / 2)) / rx;
      const ny = (p.y - (el.y + el.h / 2)) / ry;
      return nx * nx + ny * ny <= 1;
    }
    default:
      return inRect(p, el, tolerance);
  }
};

// Elemento más alto (último dibujado) bajo el punto. `resolve` permite aplicar previsualizaciones locales.
export const topHit = (board, p, resolve = (e) => e) => {
  for (let i = board.order.length - 1; i >= 0; i--) {
    const el = resolve(board.elements[board.order[i]]);
    if (hitTest(el, p)) return el;
  }
  return null;
};

// Color de texto legible sobre un fondo hexadecimal (luminancia relativa).
export const textColorFor = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.299 * r + 0.587 * g + 0.114 * b > 0.6 ? '#1b1a17' : '#ffffff';
};

// Parte un texto en líneas según un ancho máximo. `measure` se inyecta (orden superior): en el navegador
// usa ctx.measureText; en pruebas, una función falsa.
export const wrapText = (measure, text, maxWidth) =>
  text.split('\n').flatMap((paragraph) => {
    const words = paragraph.split(/\s+/).filter(Boolean);
    if (words.length === 0) return [''];
    return words.reduce(
      (lines, word) => {
        const current = lines.at(-1);
        const candidate = current ? `${current} ${word}` : word;
        return measure(candidate) <= maxWidth || !current ? [...lines.slice(0, -1), candidate] : [...lines, word];
      },
      [''],
    );
  });

export const clampMove = (el, dx, dy) => {
  const b = elementBounds({ ...el, x: el.x + dx, y: el.y + dy });
  const shiftX = b.x < 0 ? -b.x : b.x + b.w > WORLD.w ? WORLD.w - (b.x + b.w) : 0;
  const shiftY = b.y < 0 ? -b.y : b.y + b.h > WORLD.h ? WORLD.h - (b.y + b.h) : 0;
  return { x: round1(el.x + dx + shiftX), y: round1(el.y + dy + shiftY) };
};
