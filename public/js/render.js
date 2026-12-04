// Dibujado del lienzo (Canvas 2D). Solo "pinta": no conoce red ni reglas de negocio.
import { WORLD, elementBounds, textColorFor, wrapText } from './geometry.js';

const PAPER = '#fffdf8';
const DOT = '#e4dccb';
const INK = '#1b1a17';
const NOTE_FONT = '20px ui-rounded, "Segoe UI", system-ui, sans-serif';

const drawGrid = (ctx) => {
  ctx.fillStyle = PAPER;
  ctx.fillRect(0, 0, WORLD.w, WORLD.h);
  ctx.fillStyle = DOT;
  for (let x = 40; x < WORLD.w; x += 40) {
    for (let y = 40; y < WORLD.h; y += 40) ctx.fillRect(x - 1, y - 1, 2, 2);
  }
};

const setLine = (ctx, el) => {
  ctx.strokeStyle = el.color;
  ctx.lineWidth = el.width;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
};

const drawNote = (ctx, el) => {
  ctx.save();
  ctx.shadowColor = 'rgba(27,26,23,0.22)';
  ctx.shadowBlur = 14;
  ctx.shadowOffsetY = 6;
  ctx.fillStyle = el.color;
  ctx.fillRect(el.x, el.y, el.w, el.h);
  ctx.restore();
  ctx.fillStyle = textColorFor(el.color);
  ctx.font = NOTE_FONT;
  ctx.textBaseline = 'top';
  const pad = 14;
  const lineH = 26;
  const lines = wrapText((t) => ctx.measureText(t).width, el.text, el.w - pad * 2);
  const maxLines = Math.max(1, Math.floor((el.h - pad * 2) / lineH));
  lines.slice(0, maxLines).forEach((line, i) => ctx.fillText(line, el.x + pad, el.y + pad + i * lineH));
};

export const drawElement = (ctx, el, alpha = 1) => {
  ctx.save();
  ctx.globalAlpha = alpha;
  switch (el.type) {
    case 'stroke': {
      setLine(ctx, el);
      ctx.beginPath();
      el.points.forEach(([px, py], i) => (i ? ctx.lineTo(el.x + px, el.y + py) : ctx.moveTo(el.x + px, el.y + py)));
      if (el.points.length === 1) ctx.lineTo(el.x + el.points[0][0] + 0.01, el.y + el.points[0][1]);
      ctx.stroke();
      break;
    }
    case 'rect':
    case 'ellipse': {
      ctx.beginPath();
      if (el.type === 'rect') ctx.rect(el.x, el.y, el.w, el.h);
      else ctx.ellipse(el.x + el.w / 2, el.y + el.h / 2, el.w / 2, el.h / 2, 0, 0, Math.PI * 2);
      if (el.fill) {
        ctx.globalAlpha = alpha * 0.25;
        ctx.fillStyle = el.fill;
        ctx.fill();
        ctx.globalAlpha = alpha;
      }
      setLine(ctx, el);
      ctx.stroke();
      break;
    }
    case 'note':
      drawNote(ctx, el);
      break;
    default:
  }
  ctx.restore();
};

const label = (ctx, text, x, y, bg, fg, s) => {
  ctx.font = `600 ${13 * s}px ui-sans-serif, system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  const w = ctx.measureText(text).width + 14 * s;
  const h = 22 * s;
  ctx.fillStyle = bg;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, 6 * s);
  ctx.fill();
  ctx.fillStyle = fg;
  ctx.fillText(text, x + 7 * s, y + h / 2 + 0.5);
};

const drawSelection = (ctx, el, s) => {
  const b = elementBounds(el);
  const pad = 8 * s;
  ctx.save();
  ctx.strokeStyle = '#e4572e';
  ctx.lineWidth = 2 * s;
  ctx.setLineDash([8 * s, 6 * s]);
  ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
  ctx.restore();
  label(ctx, `${el.updatedBy} · rev ${el.rev}`, b.x - pad, b.y - pad - 28 * s, '#1b1a17', '#fffdf8', s);
};

const drawCursor = (ctx, c, user, s) => {
  const color = user?.color ?? '#457b9d';
  ctx.save();
  ctx.translate(c.x, c.y);
  ctx.scale(s, s);
  ctx.fillStyle = color;
  ctx.strokeStyle = '#fffdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(0, 20);
  ctx.lineTo(5.5, 15.5);
  ctx.lineTo(10, 24);
  ctx.lineTo(13.5, 22.3);
  ctx.lineTo(9.2, 14);
  ctx.lineTo(16, 14);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();
  ctx.restore();
  if (user) label(ctx, user.name, c.x + 16 * s, c.y + 22 * s, color, textColorFor(color), s);
};

const drawPreview = (ctx, preview) => {
  if (!preview) return;
  if (preview.kind === 'pen') {
    drawElement(ctx, { type: 'stroke', x: 0, y: 0, color: preview.color, width: preview.width, points: preview.pts.map((p) => [p.x, p.y]) }, 0.85);
  } else if (preview.kind === 'shape') {
    drawElement(ctx, { type: preview.shape, ...preview.rect, color: preview.color, fill: preview.fill, width: preview.width }, 0.7);
  }
};

// Escena completa. `resolve` aplica previsualizaciones locales (arrastres pendientes de confirmar).
export const drawScene = (ctx, { board, resolve, ghosts, selectedId, cursors, users, you, preview, now, scale, overlay = true }) => {
  drawGrid(ctx);
  board.order.forEach((id) => drawElement(ctx, resolve(board.elements[id])));
  ghosts.forEach((el) => drawElement(ctx, el, 0.55)); // creados por mí, aún sin confirmar
  drawPreview(ctx, preview);
  if (!overlay) return;
  const s = Math.min(2.4, Math.max(0.9, 1 / scale));
  const selected = selectedId && board.elements[selectedId];
  if (selected) drawSelection(ctx, resolve(selected), s);
  cursors.forEach((c, id) => {
    if (now - c.t > 10000 || id === you?.id) return;
    drawCursor(ctx, c, users.find((u) => u.id === id), s);
  });
};

export { INK };
