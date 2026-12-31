// Granite Aurora — broadcast-style top-down renderer.
//
// The whole sheet is always on screen: delivery at the bottom, house at the
// top, with a nonlinear length mapping that expands the house end (where the
// game is decided) and compresses the long glide — the way television
// overhead graphics read. Scoreboard, hammer and stone counts live in the
// left panel; shot controls in the right. Everything is drawn with canvas
// paths and gradients: no images, no fonts, no network.
//
// Static layers (arena shell, pebbled ice, house, etched lines and labels,
// frosted glass panels) are painted once into offscreen canvases and blitted
// each frame; the animated parts (aurora, ice sheen, trail, sweepers,
// stones, forecast, ripples) are drawn live.

import { SHEET, TEAMS, inHouse, distToTee } from './physics.js';
import { drawAmbientEffects } from './effects.js';

export const W = 1280, H = 720;
const CX = 640;
const FONT = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", sans-serif';
const PANEL_PAD = 28;

// Length mapping control points: [metres from hack end, screen y]
// The glide is compressed hard so the house end gets a near-true scale:
// at the tee the vertical scale (~93 px/m) matches the horizontal scale
// (halfWidthPx/halfWidth ~95 px/m), so the house rings render as the
// circles they are instead of squashed ellipses, while the whole sheet
// still fits one frame. Stones, forecast and mouse aim all share this
// mapping, so play stays geometrically consistent with the picture.
const Y_POINTS = [
  [0, 698], [6, 678], [14, 648], [22, 618], [28, 592],
  [SHEET.hogX, 560], [34.5, 512], [36.9, 445], [SHEET.teeX, 270],
  [SHEET.backX, 95], [42.5, 58],
];
// Sheet half-width in pixels along its length (perspective widening).
const HW_POINTS = [[0, 132], [14, 156], [28, 186], [SHEET.hogX, 205], [SHEET.teeX, 225], [42.5, 232]];

// Monotone cubic (Fritsch–Butland) interpolation through the control
// points. A per-segment smoothstep would force zero slope at every control
// point — at the tee that locally squashes the inner house rings into
// ellipses and kinks the forecast line. Hermite slopes from neighbouring
// secants keep the scale continuous (and the mapping monotone, so the
// mouse inverse stays exact).
const slopeCache = new WeakMap();
function slopes(points) {
  let m = slopeCache.get(points);
  if (m) return m;
  const n = points.length, d = [];
  for (let i = 0; i < n - 1; i++) d.push((points[i + 1][1] - points[i][1]) / (points[i + 1][0] - points[i][0]));
  m = [d[0]];
  for (let i = 1; i < n - 1; i++) {
    if (d[i - 1] * d[i] <= 0) { m.push(0); continue; }
    const h0 = points[i][0] - points[i - 1][0], h1 = points[i + 1][0] - points[i][0];
    const w1 = 2 * h1 + h0, w2 = h1 + 2 * h0;
    m.push((w1 + w2) / (w1 / d[i - 1] + w2 / d[i]));
  }
  m.push(d[n - 2]);
  slopeCache.set(points, m);
  return m;
}
function interp(points, x) {
  if (x <= points[0][0]) return points[0][1];
  const m = slopes(points);
  for (let i = 1; i < points.length; i++) {
    if (x <= points[i][0]) {
      const [x0, y0] = points[i - 1], [x1, y1] = points[i];
      const h = x1 - x0, t = (x - x0) / h, t2 = t * t, t3 = t2 * t;
      return (2 * t3 - 3 * t2 + 1) * y0 + (t3 - 2 * t2 + t) * h * m[i - 1]
        + (-2 * t3 + 3 * t2) * y1 + (t3 - t2) * h * m[i];
    }
  }
  return points[points.length - 1][1];
}

export function sheetY(x) { return interp(Y_POINTS, x); }
export function halfWidthPx(x) { return interp(HW_POINTS, x); }
export function mapPoint(x, y) {
  return { px: CX + y * (halfWidthPx(x) / SHEET.halfWidth), py: sheetY(x) };
}
export function stoneRadiusPx(x) {
  return 8.5 + 6.5 * Math.min(1, Math.max(0, (x - 6) / 32));
}
/** Inverse mapping for mouse aim: screen -> sheet metres (approx, iterative). */
export function unmapPoint(px, py) {
  let lo = 0, hi = 42.5;
  for (let i = 0; i < 28; i++) {
    const mid = (lo + hi) / 2;
    if (sheetY(mid) > py) lo = mid; else hi = mid;
  }
  const x = (lo + hi) / 2;
  const y = (px - CX) / (halfWidthPx(x) / SHEET.halfWidth);
  return { x, y };
}

// ---------- small drawing utilities ----------

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

// Deterministic pseudo-random so ice pebble / crowd are stable frame to frame.
function rand(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function parseHex(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** Lighten (k > 0) toward white or darken (k < 0) toward black. */
function shade(hex, k) {
  const [r, g, b] = parseHex(hex);
  const t = k > 0 ? 255 : 0, a = Math.abs(k);
  const mix = (v) => Math.round(v + (t - v) * a);
  return `rgb(${mix(r)},${mix(g)},${mix(b)})`;
}
function hexA(hex, a) {
  const [r, g, b] = parseHex(hex);
  return `rgba(${r},${g},${b},${a})`;
}

function text(ctx, str, x, y, size, color, align = 'left', weight = 600, spacing = 0) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px ${FONT}`;
  ctx.textBaseline = 'middle';
  if (!spacing) {
    ctx.textAlign = align;
    ctx.fillText(str, x, y);
    return;
  }
  // Manual letter-spacing for broadcast labels; handles left/center/right.
  const chars = Array.from(String(str));
  const widths = chars.map((ch) => ctx.measureText(ch).width);
  let total = spacing * Math.max(0, chars.length - 1);
  for (const w of widths) total += w;
  let cx = align === 'center' ? x - total / 2 : align === 'right' ? x - total : x;
  ctx.textAlign = 'left';
  chars.forEach((ch, i) => { ctx.fillText(ch, cx, y); cx += widths[i] + spacing; });
}

/** Trim a single line with an ellipsis so it never overflows its slot. */
function fitText(ctx, str, maxW, size = 12, weight = 600) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  if (ctx.measureText(str).width <= maxW) return str;
  let s = String(str);
  while (s.length > 1 && ctx.measureText(s + '…').width > maxW) s = s.slice(0, -1);
  return s + '…';
}

/** Word-wrap into lines without drawing (used to measure overlays). */
function wrapLines(ctx, str, maxW, size, weight = 600) {
  ctx.font = `${weight} ${size}px ${FONT}`;
  const words = String(str).split(' ');
  const lines = [];
  let line = '';
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxW && line) {
      lines.push(line);
      line = word;
    } else line = test;
  }
  if (line) lines.push(line);
  return lines;
}

function wrapText(ctx, str, x, y, maxW, lineH, size, color, weight, align = 'left', maxLines = 0) {
  let lines = wrapLines(ctx, str, maxW, size, weight);
  if (maxLines > 0 && lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    lines[maxLines - 1] = fitText(ctx, `${lines[maxLines - 1]}…`, maxW, size, weight);
  }
  let ly = y;
  for (const line of lines) { text(ctx, line, x, ly, size, color, align, weight); ly += lineH; }
  return ly - lineH;
}

// ---------- cached static layers ----------

const layers = new Map();
const HAS_DOM = typeof document !== 'undefined' && typeof document.createElement === 'function';

function cachedLayer(key, w, h, paint) {
  if (!HAS_DOM) return null;
  let c = layers.get(key);
  if (!c) {
    c = document.createElement('canvas');
    c.width = w; c.height = h;
    paint(c.getContext('2d'));
    layers.set(key, c);
  }
  return c;
}

function blit(ctx, key, w, h, paint, x = 0, y = 0) {
  const c = cachedLayer(key, w, h, paint);
  if (c) { ctx.drawImage(c, x, y); return; }
  ctx.save(); ctx.translate(x, y); paint(ctx); ctx.restore();
}

// ---------- arena backdrop & aurora ----------

function paintArenaBase(c) {
  let g = c.createRadialGradient(CX, 210, 60, CX, 380, 900);
  g.addColorStop(0, '#17335c'); g.addColorStop(0.5, '#0b1d3a'); g.addColorStop(1, '#040915');
  c.fillStyle = g; c.fillRect(0, 0, W, H);

  // Crowd lights bokeh in the dark stands either side of the sheet.
  const rnd = rand(20261228);
  for (let i = 0; i < 240; i++) {
    const side = rnd() < 0.5 ? 0 : 1;
    const x = side === 0 ? 316 + rnd() * 92 : 872 + rnd() * 92;
    const y = 24 + rnd() * 672;
    const hue = rnd();
    const col = hue < 0.45 ? '150,205,255' : hue < 0.75 ? '255,205,140' : '150,255,225';
    const rad = 0.7 + rnd() * 2.3;
    c.fillStyle = `rgba(${col},${0.05 + rnd() * 0.15})`;
    c.beginPath(); c.arc(x, y, rad, 0, Math.PI * 2); c.fill();
  }

  // Arena roof light beams washing down toward the ice.
  c.save();
  c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < 4; i++) {
    const x0 = 380 + i * 170;
    const bg = c.createLinearGradient(x0, 0, x0 + 70, H);
    bg.addColorStop(0, 'rgba(120,190,255,.065)');
    bg.addColorStop(0.5, 'rgba(120,190,255,.014)');
    bg.addColorStop(1, 'rgba(120,190,255,0)');
    c.fillStyle = bg;
    c.beginPath();
    c.moveTo(x0 - 16, 0); c.lineTo(x0 + 96, 0); c.lineTo(x0 + 310, H); c.lineTo(x0 - 110, H);
    c.closePath(); c.fill();
  }
  c.restore();

  // Vignette so the sheet and the glass panels sit forward.
  g = c.createRadialGradient(CX, 360, 330, CX, 360, 880);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.5)');
  c.fillStyle = g; c.fillRect(0, 0, W, H);
}

/** Drifting northern-lights ribbons over the arena roof (additive). */
function drawAurora(ctx, t) {
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  const bands = [
    { y: 11, amp: 12, k: 0.014, sp: 0.22, col: '60,235,190', w: 30, a: 0.15 },
    { y: 25, amp: 15, k: 0.010, sp: -0.16, col: '70,160,255', w: 22, a: 0.12 },
    { y: 37, amp: 10, k: 0.020, sp: 0.30, col: '150,100,255', w: 16, a: 0.10 },
    { y: 5, amp: 9, k: 0.026, sp: -0.26, col: '110,245,170', w: 9, a: 0.11 },
  ];
  for (const b of bands) {
    const ribbonY = (x) => b.y + Math.sin(x * b.k + t * b.sp * 3) * b.amp
      + Math.sin(x * 0.041 - t * b.sp * 2) * 5;
    ctx.beginPath();
    for (let x = -24; x <= W + 24; x += 24) {
      const y = ribbonY(x);
      x === -24 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = `rgba(${b.col},${b.a * 0.35})`; ctx.lineWidth = b.w; ctx.stroke();
    ctx.strokeStyle = `rgba(${b.col},${b.a * 0.8})`; ctx.lineWidth = b.w * 0.45; ctx.stroke();
    ctx.strokeStyle = `rgba(${b.col},${Math.min(0.5, b.a * 1.6)})`; ctx.lineWidth = 2; ctx.stroke();
    // Hanging curtain rays flickering along the ribbon.
    ctx.lineWidth = 1.2;
    for (let x = 0; x <= W; x += 34) {
      const y = ribbonY(x);
      const len = 10 + 13 * (0.5 + 0.5 * Math.sin(x * 0.09 + t * 0.8));
      const a = b.a * 0.7 * (0.35 + 0.65 * Math.abs(Math.sin(x * 0.05 + t * 0.35)));
      ctx.strokeStyle = `rgba(${b.col},${a})`;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x + 3, y - len); ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------- ice sheet (static layer) ----------

function sheetPath(ctx, inset = 0, steps = 48) {
  ctx.beginPath();
  for (let i = 0; i <= steps; i++) {
    const x = (i / steps) * 42.5;
    const px = CX - halfWidthPx(x) + inset, py = sheetY(x);
    i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py);
  }
  for (let i = steps; i >= 0; i--) {
    const x = (i / steps) * 42.5;
    ctx.lineTo(CX + halfWidthPx(x) - inset, sheetY(x));
  }
  ctx.closePath();
}

/** House ring radius (metres) -> screen ellipse radii under the mapping. */
function ringMetrics(radius) {
  const rx = radius * (halfWidthPx(SHEET.teeX) / SHEET.halfWidth);
  const ry = Math.max(6, Math.abs(sheetY(SHEET.teeX - radius) - sheetY(SHEET.teeX + radius)) / 2);
  return { rx, ry };
}

function drawHouseRings(c) {
  const tee = mapPoint(SHEET.teeX, 0);
  const ringCols = ['#2b6cb0', '#f6fbff', '#c53030', '#f6fbff'];
  SHEET.rings.forEach((radius, i) => {
    const { rx, ry } = ringMetrics(radius);
    c.save();
    c.beginPath(); c.ellipse(tee.px, tee.py, rx, ry, 0, 0, Math.PI * 2); c.clip();
    c.fillStyle = ringCols[i];
    c.fillRect(tee.px - rx - 2, tee.py - ry - 2, rx * 2 + 4, ry * 2 + 4);
    // Inner shadow hugging the ring's outer boundary: a subtle bevel in the ice.
    c.beginPath(); c.ellipse(tee.px, tee.py, rx, ry, 0, 0, Math.PI * 2);
    c.strokeStyle = i === 0 ? 'rgba(8,36,78,.42)' : 'rgba(10,40,80,.22)';
    c.lineWidth = i === 0 ? 7 : 4; c.stroke();
    c.restore();
  });
  // The button pin.
  c.beginPath(); c.arc(tee.px, tee.py, 3.4, 0, Math.PI * 2);
  c.fillStyle = '#1c3f6e'; c.fill();
}

function drawHouseGlaze(c) {
  const tee = mapPoint(SHEET.teeX, 0);
  const outer = ringMetrics(SHEET.rings[0]);
  c.save();
  c.beginPath(); c.ellipse(tee.px, tee.py, outer.rx, outer.ry, 0, 0, Math.PI * 2); c.clip();
  // Glaze: light from upper-left, shade lower-right.
  let hg = c.createLinearGradient(tee.px - 170, tee.py - 175, tee.px + 150, tee.py + 175);
  hg.addColorStop(0, 'rgba(255,255,255,.24)');
  hg.addColorStop(0.45, 'rgba(255,255,255,0)');
  hg.addColorStop(0.62, 'rgba(8,30,70,0)');
  hg.addColorStop(1, 'rgba(8,30,70,.17)');
  c.fillStyle = hg;
  c.fillRect(tee.px - outer.rx - 2, tee.py - outer.ry - 2, outer.rx * 2 + 4, outer.ry * 2 + 4);
  // Frozen glaze arcs skimming the surface.
  c.lineCap = 'round';
  c.strokeStyle = 'rgba(255,255,255,.20)'; c.lineWidth = 10;
  c.beginPath(); c.ellipse(tee.px - 36, tee.py + 18, 152, 150, -0.5, -2.35, -0.85); c.stroke();
  c.strokeStyle = 'rgba(255,255,255,.11)'; c.lineWidth = 3.5;
  c.beginPath(); c.ellipse(tee.px + 26, tee.py - 26, 124, 122, 0.4, 0.15, 1.3); c.stroke();
  // Crisp ring outlines.
  SHEET.rings.forEach((radius) => {
    const m = ringMetrics(radius);
    c.beginPath(); c.ellipse(tee.px, tee.py, m.rx, m.ry, 0, 0, Math.PI * 2);
    c.strokeStyle = 'rgba(20,50,90,.30)'; c.lineWidth = 1; c.stroke();
  });
  c.restore();
}

function drawIceLabels(c) {
  // Etched typography inside the ice bounds (right-aligned labels are kept
  // clear of the sheet edge by inset margins).
  text(c, 'THE HOUSE', CX, sheetY(SHEET.backX) - 19, 10.5, 'rgba(30,70,120,.72)', 'center', 700, 2.6);
  text(c, 'BACK LINE', CX + halfWidthPx(SHEET.backX) - 14, sheetY(SHEET.backX) - 11, 8.5, 'rgba(30,70,120,.66)', 'right', 700, 1.2);
  text(c, 'HOG LINE', CX + halfWidthPx(SHEET.hogX) - 14, sheetY(SHEET.hogX) - 12, 10, 'rgba(170,42,42,.82)', 'right', 700, 1.5);
  text(c, 'TEE LINE', CX - ringMetrics(SHEET.rings[0]).rx - 4, sheetY(SHEET.teeX) + 12, 8, 'rgba(30,70,120,.66)', 'right', 700, 0.2);
}

function paintIceStatic(c) {
  // 1. Rink surround drop shadow and boards.
  c.save();
  c.shadowColor = 'rgba(0,0,0,.55)'; c.shadowBlur = 26; c.shadowOffsetY = 12;
  sheetPath(c, -15);
  c.fillStyle = '#2a4f78'; c.fill();
  c.restore();
  sheetPath(c, -15);
  let g = c.createLinearGradient(0, 40, 0, 720);
  g.addColorStop(0, '#3a6a9c'); g.addColorStop(0.5, '#28507a'); g.addColorStop(1, '#1b3a5e');
  c.fillStyle = g; c.fill();
  sheetPath(c, -10); c.strokeStyle = 'rgba(160,215,250,.28)'; c.lineWidth = 1.5; c.stroke();
  sheetPath(c, -5); c.strokeStyle = 'rgba(8,24,48,.45)'; c.lineWidth = 3; c.stroke();

  // 2. Ice base: cold bright at the house end, deeper toward the hack.
  sheetPath(c, 0);
  g = c.createLinearGradient(0, 54, 0, 706);
  g.addColorStop(0, '#f3faff'); g.addColorStop(0.3, '#e4f3fd');
  g.addColorStop(0.62, '#d4eafb'); g.addColorStop(1, '#bcd8f0');
  c.fillStyle = g; c.fill();

  c.save();
  sheetPath(c, 0); c.clip();

  // 3. Pebbled ice: thousands of tiny frozen specks.
  const rnd = rand(99173);
  for (let i = 0; i < 3400; i++) {
    const x = rnd() * 42.5, y = (rnd() * 2 - 1) * SHEET.halfWidth;
    const p = mapPoint(x, y);
    const k = rnd();
    const a = k > 0.55 ? 0.24 + rnd() * 0.42 : k > 0.2 ? 0.14 + rnd() * 0.2 : 0.07 + rnd() * 0.1;
    c.fillStyle = k > 0.55 ? `rgba(255,255,255,${a})` : k > 0.2 ? `rgba(120,170,215,${a})` : `rgba(70,120,170,${a})`;
    const s = 0.9 + rnd() * 1.1;
    c.fillRect(p.px, p.py, s, s);
  }

  // 4. Lengthwise lane frost: long, soft, cool bands along the run.
  c.lineCap = 'round';
  for (let i = 0; i < 22; i++) {
    const y0 = (rnd() * 2 - 1) * 2.12;
    const drift = (rnd() * 2 - 1) * 0.22;
    const wpx = 4 + rnd() * 15;
    const a = 0.04 + rnd() * 0.08;
    c.beginPath();
    for (let x = 1.5; x <= 42.3; x += 1.7) {
      const p = mapPoint(x, y0 + drift * Math.sin(x / 5 + i));
      x === 1.5 ? c.moveTo(p.px, p.py) : c.lineTo(p.px, p.py);
    }
    c.strokeStyle = `rgba(255,255,255,${a})`; c.lineWidth = wpx; c.stroke();
  }
  // Fine skate scratches clustered around the house.
  c.strokeStyle = 'rgba(255,255,255,.24)'; c.lineWidth = 1;
  for (let i = 0; i < 36; i++) {
    const x = 30 + rnd() * 12, y = (rnd() * 2 - 1) * 2.1;
    const p1 = mapPoint(x, y), p2 = mapPoint(x + 0.5 + rnd() * 1.4, y + (rnd() * 2 - 1) * 0.45);
    c.beginPath(); c.moveTo(p1.px, p1.py); c.lineTo(p2.px, p2.py); c.stroke();
  }

  // 5. Aurora glaze reflected across the top of the ice.
  let sg = c.createLinearGradient(0, 52, 0, 200);
  sg.addColorStop(0, 'rgba(150,255,235,.14)');
  sg.addColorStop(0.45, 'rgba(120,200,255,.05)');
  sg.addColorStop(1, 'rgba(120,200,255,0)');
  c.fillStyle = sg; c.fillRect(380, 50, 520, 160);

  // 6. Boards cast a soft inner shadow onto the ice edges.
  sheetPath(c, 0);
  c.strokeStyle = 'rgba(24,64,110,.30)'; c.lineWidth = 14; c.stroke();
  c.strokeStyle = 'rgba(24,64,110,.22)'; c.lineWidth = 5; c.stroke();

  // 7. House rings, then the centre and tee lines crossing them.
  drawHouseRings(c);
  c.beginPath();
  for (let x = 2; x <= SHEET.teeX; x += 0.8) {
    const p = mapPoint(x, 0);
    x === 2 ? c.moveTo(p.px, p.py) : c.lineTo(p.px, p.py);
  }
  c.strokeStyle = 'rgba(56,112,176,.42)'; c.lineWidth = 2; c.stroke();

  const rowLine = (x, color, width, alpha = 1) => {
    const y = sheetY(x), hw = halfWidthPx(x);
    c.save();
    c.globalAlpha = alpha;
    c.beginPath(); c.moveTo(CX - hw, y); c.lineTo(CX + hw, y);
    c.strokeStyle = color; c.lineWidth = width; c.lineCap = 'butt'; c.stroke();
    c.restore();
  };
  rowLine(SHEET.teeX, '#2f66a8', 2, 0.6);
  rowLine(SHEET.backX, '#2b5f9e', 3, 0.72);
  // Far hog line: saturated red with a soft glow under it.
  rowLine(SHEET.hogX + 0.18, 'rgba(197,48,48,.16)', 12, 1);
  rowLine(SHEET.hogX, '#c53030', 6.5, 0.95);
  rowLine(SHEET.hogX - 0.16, 'rgba(120,20,20,.35)', 1.4, 1);
  // Near (delivery) hog line.
  rowLine(8.4, '#c53030', 4, 0.5);
  drawHouseGlaze(c);

  // 8. Hacks.
  for (const dy of [-0.17, 0.17]) {
    const p = mapPoint(SHEET.hackX, dy);
    rr(c, p.px - 4, p.py - 3, 8, 15, 3);
    const hg = c.createLinearGradient(p.px - 4, 0, p.px + 4, 0);
    hg.addColorStop(0, '#465a75'); hg.addColorStop(0.5, '#2a3a50'); hg.addColorStop(1, '#16212f');
    c.fillStyle = hg; c.fill();
    c.strokeStyle = 'rgba(0,0,0,.4)'; c.lineWidth = 0.8; c.stroke();
  }

  // 9. Etched labels and the bright inner ice rim.
  drawIceLabels(c);
  sheetPath(c, 1.5); c.strokeStyle = 'rgba(255,255,255,.6)'; c.lineWidth = 1.5; c.stroke();
  c.restore();
}

/** Aurora colour bands gliding across the ice (additive, clipped to sheet). */
function drawIceSheen(ctx, t) {
  ctx.save();
  sheetPath(ctx, 0); ctx.clip();
  ctx.globalCompositeOperation = 'lighter';
  ctx.lineCap = 'round';
  const cols = ['80,235,200', '80,170,255', '150,110,255', '110,240,170'];
  for (let i = 0; i < 4; i++) {
    const baseY = -2.9 + i * 1.65;
    const amp = 0.45 + 0.2 * i;
    ctx.beginPath();
    for (let x = 4; x <= 42; x += 1.4) {
      const y = baseY + Math.sin(x * 0.35 + t * (0.18 + i * 0.05) + i * 1.9) * amp;
      const p = mapPoint(x, y);
      x === 4 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py);
    }
    const grad = ctx.createLinearGradient(380, 0, 900, 0);
    grad.addColorStop(0, `rgba(${cols[i]},0)`);
    grad.addColorStop(0.35, `rgba(${cols[i]},${0.085 - i * 0.013})`);
    grad.addColorStop(0.7, `rgba(${cols[i]},${0.05})`);
    grad.addColorStop(1, `rgba(${cols[i]},0)`);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 46 - i * 8; ctx.stroke();
    ctx.globalAlpha = 0.65;
    ctx.lineWidth = 16 - i * 3; ctx.stroke();
    ctx.globalAlpha = 1;
  }
  // One cool specular sweep sliding slowly across the house.
  const sweepX = 640 + Math.sin(t * 0.35) * 190;
  const sw = ctx.createLinearGradient(sweepX - 110, 0, sweepX + 110, 0);
  sw.addColorStop(0, 'rgba(255,255,255,0)');
  sw.addColorStop(0.5, 'rgba(255,255,255,.10)');
  sw.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = sw;
  ctx.beginPath();
  ctx.moveTo(sweepX - 90, 60); ctx.lineTo(sweepX + 50, 60);
  ctx.lineTo(sweepX - 40, 700); ctx.lineTo(sweepX - 180, 700);
  ctx.closePath(); ctx.fill();
  ctx.restore();
}

// ---------- stones ----------

function drawStone(ctx, s, opts = {}) {
  const p = mapPoint(s.x, s.y);
  const r = stoneRadiusPx(s.x);
  const team = TEAMS[s.team];
  const u = r / 15; // scale unit relative to a house stone

  // Soft directional contact shadow (light from the upper left).
  ctx.save();
  ctx.fillStyle = 'rgba(8,30,62,.15)';
  ctx.beginPath(); ctx.ellipse(p.px + r * 0.30, p.py + r * 0.42, r * 1.12, r * 0.94, 0, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(8,30,62,.30)';
  ctx.beginPath(); ctx.ellipse(p.px + r * 0.19, p.py + r * 0.30, r * 0.98, r * 0.84, 0, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  if (opts.glow) {
    // Counting-stone halo pulsing around the stone.
    const pulse = 0.5 + 0.5 * Math.sin((opts.t || 0) * 4);
    ctx.save();
    ctx.beginPath(); ctx.arc(p.px, p.py, r + 5 + pulse * 2.4, 0, Math.PI * 2);
    ctx.strokeStyle = team.glow; ctx.lineWidth = 3.4; ctx.stroke();
    ctx.beginPath(); ctx.arc(p.px, p.py, r + 10 + pulse * 3, 0, Math.PI * 2);
    ctx.strokeStyle = hexA(team.handle, 0.22); ctx.lineWidth = 2; ctx.stroke();
    ctx.restore();
  }

  // Granite disc.
  const body = ctx.createRadialGradient(p.px - r * 0.4, p.py - r * 0.44, r * 0.08, p.px, p.py, r * 1.04);
  body.addColorStop(0, '#ffffff');
  body.addColorStop(0.22, '#e6edf4');
  body.addColorStop(0.56, '#bccad8');
  body.addColorStop(0.84, '#8498ad');
  body.addColorStop(1, '#5c6f84');
  ctx.beginPath(); ctx.arc(p.px, p.py, r, 0, Math.PI * 2);
  ctx.fillStyle = body; ctx.fill();

  // Chamfered running edge: bright top-left rim, dark bottom-right rim.
  const rim = ctx.createLinearGradient(p.px - r, p.py - r, p.px + r, p.py + r);
  rim.addColorStop(0, 'rgba(255,255,255,.95)');
  rim.addColorStop(0.5, 'rgba(190,210,230,.35)');
  rim.addColorStop(1, 'rgba(30,50,78,.72)');
  ctx.beginPath(); ctx.arc(p.px, p.py, r - 0.7, 0, Math.PI * 2);
  ctx.strokeStyle = rim; ctx.lineWidth = Math.max(1.2, 1.6 * u); ctx.stroke();

  // Outer running band ring.
  const band = ctx.createLinearGradient(p.px - r, p.py - r, p.px + r, p.py + r);
  band.addColorStop(0, 'rgba(255,255,255,.78)');
  band.addColorStop(0.5, 'rgba(150,172,196,.30)');
  band.addColorStop(1, 'rgba(48,70,100,.62)');
  ctx.beginPath(); ctx.arc(p.px, p.py, r * 0.80, 0, Math.PI * 2);
  ctx.strokeStyle = band; ctx.lineWidth = Math.max(1.2, r * 0.14); ctx.stroke();
  ctx.beginPath(); ctx.arc(p.px, p.py, r * 0.70, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(38,60,90,.32)'; ctx.lineWidth = 0.8; ctx.stroke();

  // Speckled granite crystals across the face.
  const sr = rand(s.id * 7919 + 17);
  ctx.save();
  ctx.beginPath(); ctx.arc(p.px, p.py, r * 0.70, 0, Math.PI * 2); ctx.clip();
  for (let i = 0; i < 18; i++) {
    const a = sr() * Math.PI * 2, d = Math.sqrt(sr()) * r * 0.72;
    const kind = sr();
    ctx.fillStyle = kind > 0.62 ? 'rgba(255,255,255,.66)'
      : kind > 0.25 ? 'rgba(42,66,98,.52)' : 'rgba(96,130,166,.5)';
    const sz = (0.5 + sr() * 0.85) * u;
    ctx.fillRect(p.px + Math.cos(a) * d, p.py + Math.sin(a) * d, sz, sz);
  }
  ctx.restore();

  // Team band around the handle collar (glossy aurora cyan / ember amber).
  const rOuter = r * 0.60, rInner = r * 0.36;
  ctx.beginPath();
  ctx.arc(p.px, p.py, rOuter, 0, Math.PI * 2);
  ctx.arc(p.px, p.py, rInner, 0, Math.PI * 2, true);
  const tg = ctx.createLinearGradient(p.px - rOuter, p.py - rOuter, p.px + rOuter, p.py + rOuter);
  tg.addColorStop(0, shade(team.handle, 0.55));
  tg.addColorStop(0.45, team.handle);
  tg.addColorStop(1, team.handleDark);
  ctx.fillStyle = tg; ctx.fill('evenodd');
  ctx.beginPath(); ctx.arc(p.px, p.py, rOuter, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(6,22,40,.42)'; ctx.lineWidth = 0.8; ctx.stroke();
  ctx.beginPath(); ctx.arc(p.px, p.py, rInner, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(6,22,40,.42)'; ctx.lineWidth = 0.8; ctx.stroke();

  // Brushed-metal handle collar.
  const cap = ctx.createRadialGradient(p.px - r * 0.1, p.py - r * 0.12, 0.5, p.px, p.py, rInner);
  cap.addColorStop(0, '#ffffff');
  cap.addColorStop(0.55, '#c5d3e1');
  cap.addColorStop(1, '#8ea2b6');
  ctx.beginPath(); ctx.arc(p.px, p.py, rInner, 0, Math.PI * 2);
  ctx.fillStyle = cap; ctx.fill();

  // Rotating handle: coloured grip with a silver bolster and bolt.
  ctx.save();
  ctx.translate(p.px, p.py);
  ctx.rotate(s.angle);
  rr(ctx, -r * 0.67, -r * 0.15 + 1.3 * u, r * 1.34, r * 0.34, r * 0.17);
  ctx.fillStyle = 'rgba(10,30,60,.28)'; ctx.fill();
  rr(ctx, -r * 0.67, -r * 0.21, r * 1.34, r * 0.42, r * 0.21);
  const hg = ctx.createLinearGradient(0, -r * 0.21, 0, r * 0.21);
  hg.addColorStop(0, shade(team.handle, 0.62));
  hg.addColorStop(0.42, team.handle);
  hg.addColorStop(1, team.handleDark);
  ctx.fillStyle = hg; ctx.fill();
  ctx.strokeStyle = 'rgba(5,18,36,.6)'; ctx.lineWidth = 0.9; ctx.stroke();
  rr(ctx, -r * 0.56, -r * 0.15, r * 1.12, r * 0.09, r * 0.045);
  ctx.fillStyle = 'rgba(255,255,255,.58)'; ctx.fill();
  // Silver bolster ring at the grip centre.
  ctx.beginPath(); ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
  const bolt = ctx.createRadialGradient(-r * 0.06, -r * 0.07, 0.4, 0, 0, r * 0.22);
  bolt.addColorStop(0, '#ffffff'); bolt.addColorStop(0.6, '#c2d0de'); bolt.addColorStop(1, '#7f93a8');
  ctx.fillStyle = bolt; ctx.fill();
  ctx.strokeStyle = 'rgba(40,65,95,.6)'; ctx.lineWidth = 0.9; ctx.stroke();
  ctx.beginPath(); ctx.arc(0, 0, r * 0.07, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(30,50,78,.75)'; ctx.fill();
  ctx.restore();

  // Specular glare arc across the top-left of the granite.
  ctx.beginPath(); ctx.arc(p.px, p.py, r * 0.72, -2.55, -1.75);
  ctx.strokeStyle = 'rgba(255,255,255,.6)'; ctx.lineWidth = Math.max(0.9, 1.2 * u); ctx.lineCap = 'round'; ctx.stroke();
  ctx.beginPath(); ctx.arc(p.px - r * 0.5, p.py - r * 0.24, r * 0.1, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fill();

  if (opts.shot) {
    // Gold crown marker floating over the shot stone.
    const cy = p.py - r - 11;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 4; ctx.shadowOffsetY = 1.5;
    ctx.beginPath();
    ctx.moveTo(p.px - 8.5, cy + 6.5); ctx.lineTo(p.px - 8.5, cy - 3); ctx.lineTo(p.px - 3.2, cy + 1.8);
    ctx.lineTo(p.px, cy - 6); ctx.lineTo(p.px + 3.2, cy + 1.8); ctx.lineTo(p.px + 8.5, cy - 3);
    ctx.lineTo(p.px + 8.5, cy + 6.5); ctx.closePath();
    const cg = ctx.createLinearGradient(0, cy - 6, 0, cy + 7);
    cg.addColorStop(0, '#ffe9a3'); cg.addColorStop(1, '#e2a930');
    ctx.fillStyle = cg; ctx.fill();
    ctx.restore();
    ctx.strokeStyle = 'rgba(110,70,8,.75)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.arc(p.px - 5.2, cy - 1.2, 1.1, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(255,255,255,.9)'; ctx.fill();
  }
}

// ---------- trail, ripples, particles, forecast ----------

function drawTrail(ctx, state) {
  // Polished glide track (cool) and the warm melted-ice sheen where the
  // brushes have been (brush segments).
  for (const seg of state.trail) {
    const p = mapPoint(seg.x, seg.y);
    const a = Math.max(0, Math.min(1, seg.life));
    if (seg.brush) {
      ctx.fillStyle = `rgba(255,229,168,${a * 0.26})`;
      ctx.beginPath(); ctx.ellipse(p.px, p.py, seg.w * 0.62, seg.w * 0.29, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(255,250,236,${a * 0.36})`;
      ctx.beginPath(); ctx.ellipse(p.px, p.py, seg.w * 0.30, seg.w * 0.14, 0, 0, Math.PI * 2); ctx.fill();
    } else {
      ctx.fillStyle = `rgba(168,212,246,${a * 0.20})`;
      ctx.beginPath(); ctx.ellipse(p.px, p.py, seg.w * 0.42, seg.w * 0.19, 0, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = `rgba(235,248,255,${a * 0.18})`;
      ctx.beginPath(); ctx.ellipse(p.px, p.py, seg.w * 0.22, seg.w * 0.10, 0, 0, Math.PI * 2); ctx.fill();
    }
  }
}

function drawRipples(ctx, state) {
  if (!state.ripples) return;
  for (const rp of state.ripples) {
    const p = mapPoint(rp.x, rp.y);
    const pxPerM = halfWidthPx(rp.x) / SHEET.halfWidth;
    const rx = Math.max(2, rp.r * pxPerM);
    const ry = rx * 0.78;
    const a = Math.max(0, Math.min(1, rp.life));
    if (rp.kind === 'clink') {
      ctx.beginPath(); ctx.ellipse(p.px, p.py, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,224,150,${0.75 * a})`; ctx.lineWidth = 0.8 + 2.2 * a; ctx.stroke();
      ctx.beginPath(); ctx.ellipse(p.px, p.py, rx * 0.55, ry * 0.55, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(255,255,255,${0.5 * a})`; ctx.lineWidth = 1.2; ctx.stroke();
    } else {
      ctx.beginPath(); ctx.ellipse(p.px, p.py, rx, ry, 0, 0, Math.PI * 2);
      ctx.strokeStyle = `rgba(222,245,255,${0.6 * a})`; ctx.lineWidth = 1.3; ctx.stroke();
    }
  }
}

function drawParticles(ctx, state) {
  for (const pt of state.particles) {
    const a = Math.max(0, Math.min(1, pt.life));
    ctx.strokeStyle = pt.kind === 'spark' ? `rgba(255,238,190,${a})` : `rgba(232,248,255,${a})`;
    ctx.lineWidth = 1.4; ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(pt.px, pt.py);
    ctx.lineTo(pt.px - pt.vx * 0.04, pt.py - pt.vy * 0.04);
    ctx.stroke();
  }
}

function drawForecast(ctx, state) {
  if (!state.forecast || state.phase !== 'aim') return;
  const pts = state.forecast;
  const team = TEAMS[state.turnTeam];
  ctx.save();
  // Team-coloured glow underlay.
  ctx.beginPath();
  pts.forEach((pt, i) => {
    const p = mapPoint(pt.x, pt.y);
    i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py);
  });
  ctx.strokeStyle = team.glow; ctx.lineWidth = 6; ctx.lineCap = 'round'; ctx.stroke();
  // Crisp dotted run line.
  ctx.beginPath();
  pts.forEach((pt, i) => {
    const p = mapPoint(pt.x, pt.y);
    i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py);
  });
  ctx.strokeStyle = 'rgba(255,255,255,.96)'; ctx.lineWidth = 2.6;
  ctx.setLineDash([1, 9]); ctx.stroke();
  ctx.setLineDash([]);

  // Ghost stone where the run will stop.
  const end = pts[pts.length - 1];
  const ep = mapPoint(end.x, end.y);
  const r = stoneRadiusPx(end.x);
  ctx.beginPath(); ctx.arc(ep.px, ep.py, r + 1.5, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(255,255,255,.20)'; ctx.fill();
  ctx.strokeStyle = team.handle; ctx.lineWidth = 2.2; ctx.setLineDash([4, 3]); ctx.stroke();
  ctx.setLineDash([]);
  ctx.beginPath(); ctx.arc(ep.px, ep.py, 2.4, 0, Math.PI * 2); ctx.fillStyle = team.handle; ctx.fill();

  // Broom reticle at the aim point.
  const br = mapPoint(state.aim.targetX, state.aim.targetY);
  const pulse = 0.5 + 0.5 * Math.sin(state.t * 3.2);
  ctx.beginPath(); ctx.arc(br.px, br.py, 16 + pulse * 2.2, 0, Math.PI * 2);
  ctx.strokeStyle = team.handle; ctx.globalAlpha = 0.55; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.globalAlpha = 1;
  for (let k = 0; k < 4; k++) {
    const a = k * Math.PI / 2 + Math.PI / 4;
    ctx.beginPath();
    ctx.moveTo(br.px + Math.cos(a) * 19, br.py + Math.sin(a) * 19);
    ctx.lineTo(br.px + Math.cos(a) * 24, br.py + Math.sin(a) * 24);
    ctx.strokeStyle = 'rgba(255,255,255,.78)'; ctx.lineWidth = 1.5; ctx.stroke();
  }
  drawBrush(ctx, br.px - 2, br.py + 2, 0.5, false, state.t, 0.86, state.turnTeam);
  ctx.restore();
}

// ---------- brush & sweepers ----------

function drawBrush(ctx, bx, by, angle, active, t, scale = 1, teamIdx = 0) {
  const team = TEAMS[teamIdx];
  const scrub = active ? Math.sin(t * 28) * 8 * scale : 0;
  ctx.save();
  ctx.translate(bx + scrub, by);
  ctx.rotate(angle);
  ctx.scale(scale, scale);
  ctx.fillStyle = 'rgba(10,36,70,.18)';
  ctx.beginPath(); ctx.ellipse(2, 8, 24, 8, 0.1, 0, Math.PI * 2); ctx.fill();
  // Shaft: graphite with a bright edge.
  ctx.lineCap = 'round';
  ctx.strokeStyle = 'rgba(20,30,45,.55)'; ctx.lineWidth = 5.5;
  ctx.beginPath(); ctx.moveTo(0, -5); ctx.lineTo(30, -66); ctx.stroke();
  ctx.strokeStyle = '#d9e2ec'; ctx.lineWidth = 3;
  ctx.beginPath(); ctx.moveTo(0, -5); ctx.lineTo(30, -66); ctx.stroke();
  ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(1, -6); ctx.lineTo(31, -67); ctx.stroke();
  // Team-coloured grip.
  ctx.strokeStyle = team.handleDark; ctx.lineWidth = 6.5;
  ctx.beginPath(); ctx.moveTo(-2, 0); ctx.lineTo(5, -14); ctx.stroke();
  ctx.strokeStyle = team.handle; ctx.lineWidth = 4;
  ctx.beginPath(); ctx.moveTo(-2, 0); ctx.lineTo(5, -14); ctx.stroke();
  // Bristle fringe.
  ctx.strokeStyle = active ? 'rgba(255,246,214,.95)' : 'rgba(238,226,190,.85)';
  ctx.lineWidth = 1.5;
  for (let i = -18; i <= 18; i += 3.6) {
    ctx.beginPath(); ctx.moveTo(i, 5);
    ctx.lineTo(i + scrub * 0.25, 12 + (active ? Math.sin(t * 28 + i) * 1.5 : 0)); ctx.stroke();
  }
  // Brush head body.
  rr(ctx, -22, -10, 44, 15, 6);
  const hg = ctx.createLinearGradient(0, -10, 0, 5);
  hg.addColorStop(0, shade(team.handle, 0.35)); hg.addColorStop(0.55, team.handle); hg.addColorStop(1, team.handleDark);
  ctx.fillStyle = hg; ctx.fill();
  ctx.strokeStyle = 'rgba(6,20,38,.55)'; ctx.lineWidth = 1; ctx.stroke();
  rr(ctx, -18, -8, 36, 3.5, 2); ctx.fillStyle = 'rgba(255,255,255,.45)'; ctx.fill();
  ctx.fillStyle = 'rgba(30,45,65,.35)'; rr(ctx, -20, 4, 40, 4, 2); ctx.fill();
  ctx.restore();
}

/** One sweeper seen from the overhead camera: shoulders, head, arms, skates. */
function drawSweeperFigure(ctx, x, y, teamIdx, side, t, power) {
  const team = TEAMS[teamIdx];
  const lean = Math.sin(t * 26 + (side > 0 ? 0.4 : 0)) * 3.0 * power;
  const bob = Math.abs(Math.sin(t * 26)) * 1.6 * power;
  ctx.save();
  ctx.translate(x + lean, y - bob);
  ctx.rotate(side * 0.18 + Math.sin(t * 26) * 0.07 * power * side);
  // Contact shadow on the ice.
  ctx.fillStyle = 'rgba(8,30,62,.26)';
  ctx.beginPath(); ctx.ellipse(3, 9, 18, 13, 0, 0, Math.PI * 2); ctx.fill();
  // Legs and skate blades trailing behind the stride (top-down capsules).
  ctx.lineCap = 'round';
  ctx.strokeStyle = '#17273f'; ctx.lineWidth = 5.2;
  ctx.beginPath();
  ctx.moveTo(-6, 5); ctx.lineTo(-9 - side * 2.5, 19 + bob);
  ctx.moveTo(6, 5); ctx.lineTo(9 - side * 2.5, 17 - bob);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(214,238,255,.85)'; ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(-11 - side * 2.5, 21 + bob); ctx.lineTo(-12.5 - side * 2.5, 26 + bob);
  ctx.moveTo(8 - side * 2.5, 19 - bob); ctx.lineTo(10 - side * 2.5, 24 - bob);
  ctx.stroke();
  // Shoulders / torso in team colours, with a white shoulder stripe.
  rr(ctx, -13.5, -8, 27, 18, 8.5);
  const jersey = ctx.createLinearGradient(-13, -8, 13, 10);
  jersey.addColorStop(0, shade(team.handle, 0.3)); jersey.addColorStop(1, team.handleDark);
  ctx.fillStyle = jersey; ctx.fill();
  ctx.strokeStyle = 'rgba(4,16,32,.62)'; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.beginPath(); ctx.moveTo(-9, 1); ctx.lineTo(9, 1);
  ctx.strokeStyle = 'rgba(255,255,255,.68)'; ctx.lineWidth = 1.8; ctx.stroke();
  // Back number plate.
  ctx.fillStyle = 'rgba(255,255,255,.88)'; rr(ctx, -3.6, 4, 7.2, 5.4, 1.4); ctx.fill();
  // Head from above: hair crown, face peeking toward the brush, team headband.
  ctx.save();
  ctx.beginPath(); ctx.arc(0, -8.5, 7.4, 0, Math.PI * 2); ctx.clip();
  ctx.fillStyle = '#ecc8a2';
  ctx.fillRect(-8, -17, 16, 17);
  const hair = ctx.createRadialGradient(-2.4, -11.6, 0.6, 0, -7.4, 8.6);
  hair.addColorStop(0, '#5b4330'); hair.addColorStop(1, '#231810');
  ctx.beginPath(); ctx.ellipse(0, -7.4, 7.5, 7.4, 0, 0, Math.PI * 2); ctx.fillStyle = hair; ctx.fill();
  // Team headband across the crown.
  ctx.fillStyle = team.handle;
  rr(ctx, -7.6, -9.6, 15.2, 2.3, 1.1); ctx.fill();
  ctx.beginPath(); ctx.arc(-2.6, -11.8, 1.7, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,.4)'; ctx.fill();
  ctx.restore();
  // Arms reaching forward to the broom shaft.
  ctx.strokeStyle = shade(team.handle, 0.12); ctx.lineWidth = 4.6;
  ctx.beginPath();
  ctx.moveTo(-9, -5); ctx.lineTo(-5.5, -16);
  ctx.moveTo(9, -5); ctx.lineTo(5.5, -15.5);
  ctx.stroke();
  ctx.fillStyle = '#f1c9a3';
  ctx.beginPath(); ctx.arc(-5.5, -16.5, 2.6, 0, Math.PI * 2); ctx.arc(5.5, -16, 2.6, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}

/** Top-down broom head pressing on the ice in front of the stone. */
function drawBroomHead(ctx, bx, by, teamIdx, power, t) {
  const team = TEAMS[teamIdx];
  ctx.save();
  ctx.translate(bx, by);
  ctx.fillStyle = 'rgba(8,30,62,.18)';
  rr(ctx, -12, -3, 24, 12, 5.5); ctx.fill();
  // Fine bristle fringe along the leading edge.
  ctx.strokeStyle = power > 0.25 ? 'rgba(255,247,220,.8)' : 'rgba(240,230,200,.7)';
  ctx.lineWidth = 0.9; ctx.lineCap = 'round';
  for (let i = -10.5; i <= 10.5; i += 2.2) {
    const j = Math.sin(t * 36 + i * 0.9) * 1.3 * power;
    ctx.beginPath(); ctx.moveTo(i, 3); ctx.lineTo(i + j, 6.6 + power * 1.2); ctx.stroke();
  }
  rr(ctx, -12, -5.5, 24, 8.5, 4.2);
  const hg = ctx.createLinearGradient(0, -5.5, 0, 3);
  hg.addColorStop(0, shade(team.handle, 0.42)); hg.addColorStop(0.6, team.handle); hg.addColorStop(1, team.handleDark);
  ctx.fillStyle = hg; ctx.fill();
  ctx.strokeStyle = 'rgba(4,16,32,.58)'; ctx.lineWidth = 0.9; ctx.stroke();
  rr(ctx, -9.5, -4.2, 19, 2.4, 1.2); ctx.fillStyle = 'rgba(255,255,255,.52)'; ctx.fill();
  ctx.restore();
}

/** Compact sweep-energy pill shown beside the sweeping pair. */
function drawSweepEnergy(ctx, cx, cy, stamina, power) {
  const w = 66, h = 8;
  ctx.save();
  rr(ctx, cx - w / 2 - 2, cy - 2, w + 4, h + 4, 6);
  ctx.fillStyle = 'rgba(4,16,34,.62)'; ctx.fill();
  ctx.strokeStyle = 'rgba(140,220,250,.35)'; ctx.lineWidth = 1; ctx.stroke();
  const col = stamina > 0.55 ? '#33d69f' : stamina > 0.28 ? '#f6c453' : '#ef5b4f';
  rr(ctx, cx - w / 2, cy, Math.max(4, w * stamina), h, 4);
  ctx.fillStyle = col; ctx.fill();
  text(ctx, 'SWEEP', cx - w / 2 - 7, cy + 4, 7.5, 'rgba(200,235,255,.88)', 'right', 800, 1.2);
  ctx.restore();
}

/** Both sweepers flanking the live stone, brushing in sync with intensity. */
function drawSweepers(ctx, state, live, p, r) {
  const power = state.sweeping ? Math.max(0.3, state.sweepVisual) : state.sweepVisual;
  if (power < 0.06) return;
  const t = state.t;
  const swing = Math.sin(t * 26) * 8.5 * power;
  for (const side of [-1, 1]) {
    // Two brush heads stroke side by side across the ice ahead of the stone.
    const bx = p.px + side * 15 + swing;
    const by = p.py - r - 11;
    const sx = p.px + side * (r + 24);
    const sy = p.py + 4;
    drawSweeperFigure(ctx, sx, sy, live.team, side, t + (side > 0 ? 0.35 : 0), power);
    // Shaft from the hands forward to the broom head, with a soft shadow.
    const hx = sx - side * 6 + swing * 0.5;
    const hy = sy - 17;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(14,26,42,.30)'; ctx.lineWidth = 4.4;
    ctx.beginPath(); ctx.moveTo(hx + 1.5, hy + 2.5); ctx.lineTo(bx + 1.5, by + 4.5); ctx.stroke();
    ctx.strokeStyle = '#e6edf4'; ctx.lineWidth = 2.8;
    ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(bx, by + 2); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(hx + 0.5, hy - 0.5); ctx.lineTo(bx + 0.5, by + 1.5); ctx.stroke();
    drawBroomHead(ctx, bx, by, live.team, power, t);
    // Frost spray flicking off the outer edge of each bristle head.
    ctx.save();
    ctx.strokeStyle = `rgba(238,251,255,${0.7 * power})`; ctx.lineWidth = 1.1; ctx.lineCap = 'round';
    for (let i = 0; i < 5; i++) {
      const a = -Math.PI / 2 + side * (0.38 + i * 0.26) + Math.sin(t * 31 + i * 2.1) * 0.2;
      const len = (3.5 + 6.5 * power) * (0.45 + 0.55 * Math.abs(Math.sin(t * 42 + i * 1.9)));
      const ox = bx + side * 7, oy = by + 1;
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(a) * 5, oy + Math.sin(a) * 5);
      ctx.lineTo(ox + Math.cos(a) * (6 + len), oy + Math.sin(a) * (6 + len));
      ctx.stroke();
    }
    ctx.restore();
  }
  drawSweepEnergy(ctx, p.px, p.py + r + 58, state.sweepStamina ?? 1, power);
}

// ---------- frosted glass panels ----------

function paintPanel(c, x, y, w, h, r) {
  c.save();
  c.shadowColor = 'rgba(0,0,0,.5)'; c.shadowBlur = 20; c.shadowOffsetY = 8;
  rr(c, x, y, w, h, r);
  const g = c.createLinearGradient(x, y, x + w * 0.35, y + h);
  g.addColorStop(0, 'rgba(18,36,64,.95)');
  g.addColorStop(0.45, 'rgba(10,22,44,.94)');
  g.addColorStop(1, 'rgba(5,12,26,.96)');
  c.fillStyle = g; c.fill();
  c.restore();
  // Rim highlight around the glass.
  rr(c, x + 0.5, y + 0.5, w - 1, h - 1, r);
  const rim = c.createLinearGradient(0, y, 0, y + h);
  rim.addColorStop(0, 'rgba(165,228,255,.5)');
  rim.addColorStop(0.18, 'rgba(120,190,235,.16)');
  rim.addColorStop(0.82, 'rgba(90,150,205,.14)');
  rim.addColorStop(1, 'rgba(60,110,160,.24)');
  c.strokeStyle = rim; c.lineWidth = 1; c.stroke();
  // Top inner edge light and a faint corner glow.
  c.beginPath(); c.moveTo(x + r + 3, y + 2); c.lineTo(x + w - r - 3, y + 2);
  c.strokeStyle = 'rgba(210,244,255,.25)'; c.lineWidth = 1; c.stroke();
  const cg = c.createRadialGradient(x + 34, y + 1, 0, x + 34, y + 1, 170);
  cg.addColorStop(0, 'rgba(70,220,220,.10)'); cg.addColorStop(1, 'rgba(70,220,220,0)');
  c.save(); rr(c, x, y, w, h, r); c.clip(); c.fillStyle = cg; c.fillRect(x, y, w, 120); c.restore();
}

function drawPanel(ctx, x, y, w, h, r = 14) {
  const pw = w + PANEL_PAD * 2, ph = h + PANEL_PAD * 2;
  blit(ctx, `panel:${w}|${h}|${r}`, pw, ph,
    (lc) => paintPanel(lc, PANEL_PAD, PANEL_PAD, w, h, r), x - PANEL_PAD, y - PANEL_PAD);
}

function button(ctx, state, id, x, y, w, h, label, opts = {}) {
  const active = !!opts.active;
  const hover = state.pointer && state.pointer.x >= x && state.pointer.x <= x + w
    && state.pointer.y >= y && state.pointer.y <= y + h && state.phase !== 'menu' ? true : false;
  rr(ctx, x, y, w, h, 9);
  const g = ctx.createLinearGradient(x, y, x, y + h);
  if (opts.primary) {
    g.addColorStop(0, hover ? '#38cbe0' : '#1fb6cf'); g.addColorStop(1, '#0d7d99');
  } else if (active) {
    g.addColorStop(0, hover ? '#356fa6' : '#2b5d8f'); g.addColorStop(1, '#1d4066');
  } else {
    g.addColorStop(0, hover ? 'rgba(50,86,132,.95)' : 'rgba(38,66,105,.9)');
    g.addColorStop(1, hover ? 'rgba(30,56,92,.95)' : 'rgba(24,44,74,.9)');
  }
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = active || opts.primary ? 'rgba(140,230,255,.8)' : 'rgba(120,190,230,.35)';
  ctx.lineWidth = active ? 2 : 1; ctx.stroke();
  // Top gloss line.
  ctx.beginPath(); ctx.moveTo(x + 8, y + 1.5); ctx.lineTo(x + w - 8, y + 1.5);
  ctx.strokeStyle = opts.primary ? 'rgba(255,255,255,.45)' : 'rgba(210,240,255,.18)';
  ctx.lineWidth = 1; ctx.stroke();
  if (opts.primary) {
    ctx.save();
    ctx.shadowColor = 'rgba(6,40,58,.55)'; ctx.shadowBlur = 3; ctx.shadowOffsetY = 1;
    text(ctx, label, x + w / 2, y + h / 2 + 1, opts.size ?? 15, '#ffffff', 'center', 800);
    ctx.restore();
  } else {
    text(ctx, label, x + w / 2, y + h / 2 + 1, opts.size ?? 15, active ? '#ffffff' : '#dceeff', 'center', 700);
  }
  state._hits.push({ id, x, y, w, h });
}

// ---------- left column: scoreboard + commentary ----------

function drawScoreboard(ctx, state) {
  const x = 16, y = 16, w = 296, h = 384;
  drawPanel(ctx, x, y, w, h, 14);
  text(ctx, 'GRANITE AURORA', x + 18, y + 30, 21, '#ffffff', 'left', 800, 1.1);
  text(ctx, 'CHAMPIONSHIP CURLING', x + 18, y + 54, 10.5, '#8fd8ef', 'left', 700, 2.6);
  // Thin aurora accent under the masthead.
  const lineG = ctx.createLinearGradient(x + 18, 0, x + w - 18, 0);
  lineG.addColorStop(0, 'rgba(60,230,200,.8)'); lineG.addColorStop(0.5, 'rgba(90,170,255,.35)');
  lineG.addColorStop(1, 'rgba(150,100,255,0)');
  ctx.fillStyle = lineG; ctx.fillRect(x + 18, y + 66, w - 36, 1.5);

  // End / hammer banner.
  const endLabel = state.phase === 'matchOver' ? 'FINAL'
    : state.end > state.totalEnds ? `EXTRA END ${state.end - state.totalEnds}`
    : `END ${Math.min(state.end, state.totalEnds)} OF ${state.totalEnds}`;
  rr(ctx, x + 16, y + 76, w - 32, 32, 8);
  const bg = ctx.createLinearGradient(x, y + 76, x, y + 108);
  bg.addColorStop(0, 'rgba(25,194,216,.22)'); bg.addColorStop(1, 'rgba(25,194,216,.06)');
  ctx.fillStyle = bg; ctx.fill();
  ctx.strokeStyle = 'rgba(120,225,250,.35)'; ctx.lineWidth = 1; ctx.stroke();
  text(ctx, endLabel, x + w / 2, y + 93, 15, '#c7f2ff', 'center', 800, 1.6);

  // Team cards.
  TEAMS.forEach((team, i) => {
    const cy = y + 116 + i * 84;
    const active = state.turnTeam === i && (state.phase === 'aim' || state.phase === 'slide');
    rr(ctx, x + 14, cy, w - 28, 78, 10);
    const cg = ctx.createLinearGradient(x, cy, x, cy + 78);
    if (active) { cg.addColorStop(0, 'rgba(80,140,205,.30)'); cg.addColorStop(1, 'rgba(30,64,110,.22)'); }
    else { cg.addColorStop(0, 'rgba(255,255,255,.06)'); cg.addColorStop(1, 'rgba(255,255,255,.025)'); }
    ctx.fillStyle = cg; ctx.fill();
    ctx.strokeStyle = active ? hexA(team.handle, 0.55) : 'rgba(120,180,225,.14)';
    ctx.lineWidth = active ? 1.4 : 1; ctx.stroke();
    if (active) { rr(ctx, x + 14, cy + 8, 3.5, 62, 2); ctx.fillStyle = team.handle; ctx.fill(); }

    // Emblem.
    const ex = x + 42, ey = cy + 26;
    const eg = ctx.createRadialGradient(ex - 4, ey - 5, 1, ex, ey, 13);
    eg.addColorStop(0, shade(team.handle, 0.45)); eg.addColorStop(1, team.handleDark);
    ctx.beginPath(); ctx.arc(ex, ey, 13, 0, Math.PI * 2); ctx.fillStyle = eg; ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,.35)'; ctx.lineWidth = 1; ctx.stroke();
    ctx.beginPath(); ctx.arc(ex, ey, 6, 0, Math.PI * 2); ctx.fillStyle = '#f0f7fd'; ctx.fill();
    ctx.beginPath(); ctx.arc(ex, ey, 2.6, 0, Math.PI * 2); ctx.fillStyle = team.handle; ctx.fill();

    text(ctx, team.name.toUpperCase(), x + 64, cy + 18, 16.5, '#ffffff', 'left', 800, 0.8);
    text(ctx, fitText(ctx, state.teamLabels[i], 118, 10, 600), x + 64, cy + 36, 10, '#9fc6e8', 'left', 600);
    text(ctx, String(state.scores[i]), x + w - 38, cy + 25, 33, '#ffffff', 'center', 800);

    if (state.hammer === i) {
      const hx = x + w - 88, hy = cy + 15;
      ctx.save(); ctx.translate(hx, hy); ctx.rotate(-0.55);
      rr(ctx, -3, -4, 6, 17, 2); ctx.fillStyle = '#c6922a'; ctx.fill();
      rr(ctx, -9, -10, 18, 9, 3); ctx.fillStyle = '#ffd97a'; ctx.fill();
      ctx.strokeStyle = 'rgba(120,80,10,.55)'; ctx.lineWidth = 0.8; ctx.stroke();
      ctx.restore();
      text(ctx, 'HAMMER', hx, cy + 36, 7.5, '#f6c453', 'center', 800, 1);
    }

    // Stones remaining pips.
    for (let k = 0; k < 8; k++) {
      const px2 = x + 66 + k * 17, py2 = cy + 61;
      ctx.beginPath(); ctx.arc(px2, py2, 5.2, 0, Math.PI * 2);
      if (k < state.stonesLeft[i]) {
        const pg = ctx.createRadialGradient(px2 - 1.5, py2 - 1.8, 0.4, px2, py2, 5.2);
        pg.addColorStop(0, shade(team.handle, 0.5)); pg.addColorStop(1, team.handle);
        ctx.fillStyle = pg; ctx.fill();
        ctx.beginPath(); ctx.arc(px2, py2, 1.9, 0, Math.PI * 2); ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fill();
      } else {
        ctx.fillStyle = 'rgba(10,22,42,.25)'; ctx.fill();
        ctx.strokeStyle = 'rgba(150,195,230,.32)'; ctx.lineWidth = 1.2; ctx.stroke();
      }
    }
    text(ctx, `${state.stonesLeft[i]} left`, x + w - 28, cy + 61, 10, '#7fa6c8', 'right', 600);
  });

  // End-by-end grid (fits up to a tenth column for an extra end).
  const gy = y + 294;
  const cols = Math.max(state.totalEnds, state.endScores.length);
  const gx0 = x + 58;
  const avail = x + w - 10 - gx0;
  const colW = Math.min(26, avail / cols);
  const bw = Math.min(22, colW - 3);
  text(ctx, 'END', x + 24, gy, 9.5, '#8fb8d8', 'left', 700, 1.2);
  for (let e = 0; e < cols; e++) {
    const bx = gx0 + e * colW + (colW - bw) / 2;
    const isCur = e + 1 === state.end;
    text(ctx, String(e + 1), bx + bw / 2, gy, 10, isCur ? '#bff1ff' : '#8fb8d8', 'center', 700);
    TEAMS.forEach((team, i) => {
      const by = gy + 10 + i * 25;
      const v = state.endScores[e]?.[i];
      rr(ctx, bx, by, bw, 20, 4.5);
      ctx.fillStyle = v ? 'rgba(246,196,83,.20)' : 'rgba(255,255,255,.045)';
      ctx.fill();
      if (isCur) { ctx.strokeStyle = 'rgba(120,220,250,.28)'; ctx.lineWidth = 1; ctx.stroke(); }
      if (v !== undefined) text(ctx, String(v), bx + bw / 2, by + 10.5, 12.5, v ? '#ffd97a' : '#7d9fbd', 'center', 800);
    });
  }
  text(ctx, TEAMS[0].short, x + 24, gy + 20, 9.5, TEAMS[0].handle, 'left', 800);
  text(ctx, TEAMS[1].short, x + 24, gy + 45, 9.5, TEAMS[1].handle, 'left', 800);
}

function drawCommentary(ctx, state) {
  const x = 16, y = 412, w = 296, h = 292;
  drawPanel(ctx, x, y, w, h, 14);
  text(ctx, 'SKIP’S CALL', x + 18, y + 24, 10.5, '#8fd8ef', 'left', 800, 2.4);
  wrapText(ctx, state.commentary, x + 18, y + 48, w - 36, 16.5, 13.5, '#e6f3ff', 600, 'left', 5);
  text(ctx, 'SHOT LOG', x + 18, y + 128, 10.5, '#8fd8ef', 'left', 800, 2.4);
  const maxEntries = state.message ? 5 : 7;
  const entries = state.log.slice(-maxEntries);
  entries.forEach((entry, i) => {
    const ly = y + 150 + i * 19;
    ctx.beginPath(); ctx.arc(x + 24, ly, 4.5, 0, Math.PI * 2);
    ctx.fillStyle = TEAMS[entry.team].handle; ctx.fill();
    text(ctx, fitText(ctx, entry.text, w - 62, 12, 600), x + 36, ly, 12, '#c4dcf2', 'left', 600);
  });
  if (!entries.length) {
    text(ctx, 'No stones yet — start a match.', x + 36, y + 150, 12, '#7fa6c8', 'left', 600);
  }
  if (state.message) {
    rr(ctx, x + 14, y + h - 52, w - 28, 40, 9);
    ctx.fillStyle = 'rgba(246,196,83,.16)'; ctx.fill();
    ctx.strokeStyle = 'rgba(246,196,83,.55)'; ctx.lineWidth = 1; ctx.stroke();
    wrapText(ctx, state.message, x + w / 2, y + h - 40, w - 46, 14, 12.5, '#ffe1a1', 700, 'center', 2);
  }
}

// ---------- right column: controls ----------

function drawControls(ctx, state) {
  const x = 968, y = 16, w = 296, h = 688;
  drawPanel(ctx, x, y, w, h, 14);
  const team = TEAMS[state.turnTeam];
  const head = state.phase === 'aim' ? `${team.name.toUpperCase()} TO PLAY`
    : state.phase === 'slide' ? 'STONE RUNNING'
    : state.phase === 'endScore' ? 'END COMPLETE'
    : state.phase === 'matchOver' ? 'MATCH COMPLETE' : 'MATCH SETUP';
  text(ctx, head, x + 18, y + 30, 15.5, '#ffffff', 'left', 800, 0.8);
  const sub = state.phase === 'menu' ? 'Choose your match, then take to the ice'
    : state.phase === 'matchOver' ? 'Final score'
    : state.phase === 'endScore' ? 'End summary'
    : `Stone ${Math.min(state.shotNumber + 1, 16)} of 16 · ${state.stonesLeft[state.turnTeam]} left`;
  text(ctx, sub, x + 18, y + 53, 11.5, '#9fc6e8', 'left', 600);

  if (state.phase === 'aim') {
    text(ctx, 'HANDLE (CURL)', x + 18, y + 86, 10.5, '#8fd8ef', 'left', 800, 2.2);
    button(ctx, state, 'turn-in', x + 18, y + 100, 125, 42, '⟲ In-turn', { active: state.aim.spinSign > 0, size: 14 });
    button(ctx, state, 'turn-out', x + 151, y + 100, 125, 42, 'Out-turn ⟳', { active: state.aim.spinSign < 0, size: 14 });
    text(ctx, state.aim.spinSign > 0 ? 'Curls right, late.' : 'Curls left, late.', x + w / 2, y + 158, 11.5, '#9fc6e8', 'center', 600);

    // Weight meter with named zones.
    text(ctx, 'WEIGHT', x + 18, y + 186, 10.5, '#8fd8ef', 'left', 800, 2.2);
    const mx = x + 18, my = y + 200, mw = w - 36, mh = 26;
    ctx.save();
    rr(ctx, mx, my, mw, mh, 7); ctx.clip();
    const zones = [[0, 0.25, '#2b6cb0', 'GUARD'], [0.25, 0.46, '#1fb6cf', 'DRAW'], [0.46, 0.72, '#2f9e5c', 'HIT'], [0.72, 1, '#c53030', 'PEEL']];
    for (const [a, b, col, label] of zones) {
      const zg = ctx.createLinearGradient(0, my, 0, my + mh);
      zg.addColorStop(0, col); zg.addColorStop(1, 'rgba(0,0,0,.28)');
      ctx.fillStyle = col; ctx.globalAlpha = 0.86;
      ctx.fillRect(mx + a * mw, my, (b - a) * mw, mh);
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(0,0,0,.16)';
      ctx.fillRect(mx + a * mw, my + mh - 7, (b - a) * mw, 7);
      text(ctx, label, mx + (a + b) / 2 * mw, my + mh / 2, 9.5, 'rgba(255,255,255,.95)', 'center', 800, 0.5);
    }
    ctx.restore();
    rr(ctx, mx, my, mw, mh, 7); ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.lineWidth = 1; ctx.stroke();
    const wx = mx + state.aim.weight * mw;
    ctx.beginPath();
    ctx.moveTo(wx, my + mh + 6); ctx.lineTo(wx - 7, my + mh + 17); ctx.lineTo(wx + 7, my + mh + 17); ctx.closePath();
    ctx.fillStyle = '#ffd97a'; ctx.fill();
    ctx.fillRect(wx - 1.5, my - 4, 3, mh + 8);
    ctx.beginPath(); ctx.arc(wx, my + mh / 2, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#fff3c4'; ctx.fill();
    state._hits.push({ id: 'weight', x: mx, y: my - 22, w: mw, h: mh + 34 });
    text(ctx, state.aim.weightLabel, x + w / 2, my + mh + 34, 13.5, '#ffe1a1', 'center', 700);

    button(ctx, state, 'deliver', x + 18, y + 278, w - 36, 54, '▶  DELIVER STONE', { primary: true, size: 18 });
    text(ctx, 'Move or drag on the sheet to place the broom.', x + w / 2, y + 352, 11.5, '#9fc6e8', 'center', 600);
    text(ctx, '←/→ fine aim · W/S weight · Q/E handle', x + w / 2, y + 370, 11.5, '#9fc6e8', 'center', 600);
    button(ctx, state, 'forecast', x + 18, y + 390, 125, 38, state.showForecast ? 'Forecast on' : 'Forecast off', { active: state.showForecast, size: 13 });
    button(ctx, state, 'help', x + 151, y + 390, 125, 38, 'How to play', { size: 13 });
    text(ctx, 'The dotted line is the un-swept run.', x + w / 2, y + 448, 11, '#6f93b5', 'center', 600);
  } else if (state.phase === 'slide') {
    text(ctx, 'SWEEPING', x + 18, y + 86, 10.5, '#8fd8ef', 'left', 800, 2.2);
    const mx = x + 18, my = y + 100, mw = w - 36;
    rr(ctx, mx, my, mw, 22, 8); ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fill();
    const stamina = state.sweepStamina ?? 1;
    const sg = ctx.createLinearGradient(mx, 0, mx + mw, 0);
    sg.addColorStop(0, '#2fbf8f'); sg.addColorStop(0.6, '#f6c453'); sg.addColorStop(1, '#ef5b4f');
    ctx.save(); rr(ctx, mx, my, mw, 22, 8); ctx.clip();
    ctx.fillStyle = state.sweeping ? '#f6c453' : '#38a169';
    ctx.fillRect(mx, my, mw * stamina, 22);
    ctx.restore();
    text(ctx, state.sweeping ? 'SWEEP! SWEEP!' : 'Hold SPACE, tap or hold the ice', x + w / 2, my + 42, 13.5, state.sweeping ? '#ffd97a' : '#c4dcf2', 'center', 800);
    wrapText(ctx, 'Brushing warms the pebble: the stone runs farther and straighter. Sweep late to bend the line — the arms tire.',
      x + 18, my + 66, w - 36, 17, 12.5, '#9fc6e8', 600, 'left', 4);
    button(ctx, state, 'sweep', x + 18, my + 128, w - 36, 48, 'HOLD TO SWEEP', { active: state.sweeping, size: 16 });
    text(ctx, `Stone speed ${state.liveSpeed.toFixed(2)} m/s`, x + 18, my + 204, 12.5, '#dceeff', 'left', 700);
    button(ctx, state, 'fast', x + 18, my + 224, w - 36, 42, state.fastForward ? 'Fast-forward on (F)' : 'Fast-forward (F)', { active: state.fastForward, size: 14 });
  } else if (state.phase === 'endScore' || state.phase === 'matchOver') {
    wrapText(ctx, state.endSummary, x + 18, y + 84, w - 36, 19, 14.5, '#e6f3ff', 700, 'left', 5);
    const nextHammer = state.nextHammer ?? state.hammer;
    ctx.fillStyle = 'rgba(120,190,230,.18)'; ctx.fillRect(x + 18, y + 196, w - 36, 1);
    text(ctx, state.phase === 'endScore' ? `Hammer next: ${TEAMS[nextHammer].name}` : `Final: ${TEAMS[0].name} ${state.scores[0]} — ${state.scores[1]} ${TEAMS[1].name}`,
      x + 18, y + 214, 12.5, '#9fc6e8', 'left', 600);
    const st = state.stats;
    if (st) {
      text(ctx, `Ends won ${st.endsWon[0]} — ${st.endsWon[1]}  ·  Blanks ${st.blanks}`, x + 18, y + 238, 12, '#9fc6e8', 'left', 600);
      text(ctx, `Steals ${st.steals[0]} — ${st.steals[1]}  ·  Hammer conv. ${st.hammerConv[0]} — ${st.hammerConv[1]}`, x + 18, y + 257, 12, '#9fc6e8', 'left', 600);
    }
    button(ctx, state, state.phase === 'matchOver' ? 'again' : 'next-end',
      x + 18, y + 284, w - 36, 52, state.phase === 'matchOver' ? '▶  PLAY AGAIN' : '▶  NEXT END', { primary: true, size: 17 });
    button(ctx, state, 'menu', x + 18, y + 350, w - 36, 42, 'Back to menu', { size: 14 });
  } else if (state.phase === 'menu') {
    const diffLabel = { club: 'Club', provincial: 'Provincial', championship: 'Championship' }[state.difficulty] ?? state.difficulty;
    text(ctx, 'SELECTED', x + 18, y + 86, 10.5, '#8fd8ef', 'left', 800, 2.2);
    const rows = [
      ['Mode', state.mode === 'ai' ? 'Vs AI skip' : '2 players'],
      ['Skip', state.mode === 'ai' ? diffLabel : 'Local duel'],
      ['Length', `${state.totalEnds} ends`],
    ];
    rows.forEach(([k, v], i) => {
      const ry = y + 98 + i * 32;
      rr(ctx, x + 18, ry, w - 36, 26, 7);
      ctx.fillStyle = 'rgba(255,255,255,.05)'; ctx.fill();
      text(ctx, k, x + 30, ry + 13.5, 11.5, '#9fc6e8', 'left', 600);
      text(ctx, v, x + w - 30, ry + 13.5, 12.5, '#e6f3ff', 'right', 700);
    });
    text(ctx, 'CONTROLS', x + 18, y + 212, 10.5, '#8fd8ef', 'left', 800, 2.2);
    const keys = [
      'Mouse / drag — place the broom',
      'W / S — weight    ·    Q / E — handle',
      '← / → — fine aim    ·    Enter — deliver',
      'Space, tap or hold — sweep',
      'F — fast-forward    ·    M — mute',
      'H — how to play',
    ];
    keys.forEach((k, i) => text(ctx, k, x + 20, y + 238 + i * 22, 11.5, '#c4dcf2', 'left', 600));
    text(ctx, 'Touch: drag the sheet to aim, hold to sweep.', x + 20, y + 376, 11, '#7fa6c8', 'left', 600);
  }

  // Footer controls, always available.
  const fy = y + h - 118;
  button(ctx, state, 'mute', x + 18, fy, 125, 38, state.muted ? 'Sound off' : 'Sound on', { active: !state.muted, size: 13 });
  button(ctx, state, 'restart', x + 151, fy, 125, 38, 'New match', { size: 13 });
  text(ctx, 'Granite Aurora · offline · no assets', x + w / 2, fy + 62, 10.5, '#6f93b5', 'center', 600);
  text(ctx, 'Speed-dependent friction · late curl · sweep guidance', x + w / 2, fy + 80, 9.5, '#6f93b5', 'center', 600);
}

// ---------- overlays: end banner, match winner, menu, help ----------

function drawEndBanner(ctx, state) {
  const x = 336, y = 604, w = 608, h = 92;
  drawPanel(ctx, x, y, w, h, 14);
  const le = state.lastEnd;
  const accent = le && le.team >= 0 ? TEAMS[le.team].handle : '#8fb8d8';
  rr(ctx, x + 1, y + 14, 4, h - 28, 2); ctx.fillStyle = accent; ctx.fill();
  const tag = state.end > state.totalEnds ? 'EXTRA END COMPLETE' : `END ${state.end} COMPLETE`;
  text(ctx, tag, x + 24, y + 24, 10, '#8fd8ef', 'left', 800, 2.2);
  let main = 'BLANK END';
  let mainCol = '#e6f3ff';
  if (le && le.team >= 0) {
    main = `${TEAMS[le.team].name.toUpperCase()} +${le.points}`;
    mainCol = shade(TEAMS[le.team].handle, 0.35);
  }
  text(ctx, main, x + 24, y + 54, 26, mainCol, 'left', 800, 0.8);
  if (le && le.steal) {
    ctx.font = `800 26px ${FONT}`;
    const mw = ctx.measureText(main).width;
    rr(ctx, x + 24 + mw + 12, y + 42, 54, 22, 6);
    ctx.fillStyle = 'rgba(246,196,83,.2)'; ctx.fill();
    ctx.strokeStyle = 'rgba(246,196,83,.6)'; ctx.lineWidth = 1; ctx.stroke();
    text(ctx, 'STEAL', x + 24 + mw + 39, y + 53.5, 10, '#ffd97a', 'center', 800, 1);
  }
  text(ctx, 'MATCH', x + w - 24, y + 24, 10, '#8fb8d8', 'right', 800, 2);
  text(ctx, `${TEAMS[0].name} ${state.scores[0]} — ${state.scores[1]} ${TEAMS[1].name}`, x + w - 24, y + 54, 17, '#ffffff', 'right', 800);
  const nextHammer = state.nextHammer ?? state.hammer;
  text(ctx, `Hammer next: ${TEAMS[nextHammer].name}`, x + w - 24, y + 76, 11, '#9fc6e8', 'right', 600);
  if (le && le.team >= 0) {
    const how = le.steal ? 'stolen' : 'hammer converted';
    text(ctx, `${le.points} counting stone${le.points === 1 ? '' : 's'} · ${how}`, x + 24, y + 76, 11, '#9fc6e8', 'left', 600);
  } else {
    text(ctx, 'No score · hammer kept', x + 24, y + 76, 11, '#9fc6e8', 'left', 600);
  }
}

function drawMatchOverlay(ctx, state) {
  ctx.fillStyle = 'rgba(3,8,20,.38)'; ctx.fillRect(0, 0, W, H);
  const x = 372, y = 104, w = 536, h = 470;
  drawPanel(ctx, x, y, w, h, 16);
  const winner = state.matchWinner ?? (state.scores[0] > state.scores[1] ? 0 : 1);
  const wt = TEAMS[winner];
  text(ctx, 'MATCH COMPLETE', CX, y + 30, 11, '#8fd8ef', 'center', 800, 3.2);
  text(ctx, `${wt.name.toUpperCase()} WINS`, CX, y + 70, 40, shade(wt.handle, 0.45), 'center', 800, 2);
  const sub = state.mode === 'ai'
    ? (winner === 0 ? 'You out-skipped the machine. Championship curling.' : 'The skip takes it this time. Run it back.')
    : 'Good curling, both of you.';
  text(ctx, sub, CX, y + 102, 12.5, '#c4dcf2', 'center', 600);

  // Final score line with team emblems.
  TEAMS.forEach((team, i) => {
    const sx = CX + (i === 0 ? -96 : 96);
    const sc = state.scores[i];
    text(ctx, team.name.toUpperCase(), sx, y + 130, 11.5, team.handle, 'center', 800, 1.6);
    text(ctx, String(sc), sx, y + 160, 38, i === winner ? '#ffffff' : '#b9cde0', 'center', 800);
    ctx.beginPath(); ctx.arc(sx - 32, y + 160, 5, 0, Math.PI * 2); ctx.fillStyle = team.handle; ctx.fill();
  });
  text(ctx, '—', CX, y + 160, 24, '#7fa6c8', 'center', 700);

  // Match statistics table.
  const st = state.stats || { endsWon: [0, 0], steals: [0, 0], hammerConv: [0, 0], blanks: 0, bestEnd: { team: -1, points: 0 } };
  const tx = x + 46, tw = w - 92;
  const colL = tx + tw - 176, colR = tx + tw - 88, colC = tx + tw - 132;
  text(ctx, 'STAT', tx, y + 192, 9.5, '#8fb8d8', 'left', 800, 1.8);
  text(ctx, TEAMS[0].short, colL, y + 192, 9.5, TEAMS[0].handle, 'center', 800, 1);
  text(ctx, TEAMS[1].short, colR, y + 192, 9.5, TEAMS[1].handle, 'center', 800, 1);
  ctx.fillStyle = 'rgba(120,190,230,.16)'; ctx.fillRect(tx, y + 203, tw, 1);
  const rows = [
    ['Ends won', st.endsWon[0], st.endsWon[1]],
    ['Steals', st.steals[0], st.steals[1]],
    ['Hammer converted', st.hammerConv[0], st.hammerConv[1]],
    ['Biggest end', st.bestEnd.team === 0 ? st.bestEnd.points : '—', st.bestEnd.team === 1 ? st.bestEnd.points : '—'],
  ];
  rows.forEach((row, i) => {
    const ry = y + 218 + i * 23;
    text(ctx, fitText(ctx, row[0], tw - 190, 12, 600), tx, ry, 12, '#9fc6e8', 'left', 600);
    text(ctx, String(row[1]), colL, ry, 13, '#ffffff', 'center', 800);
    text(ctx, String(row[2]), colR, ry, 13, '#ffffff', 'center', 800);
  });
  text(ctx, 'Blank ends', tx, y + 218 + 4 * 23, 12, '#9fc6e8', 'left', 600);
  text(ctx, String(st.blanks), colC, y + 218 + 4 * 23, 13, '#ffffff', 'center', 800);

  button(ctx, state, 'again', x + 34, y + 324, w - 68, 52, '▶  PLAY AGAIN — REMATCH', { primary: true, size: 17 });
  button(ctx, state, 'menu', x + 34, y + 388, w - 68, 42, 'Back to main menu', { size: 14 });
}

function drawMenu(ctx, state) {
  ctx.fillStyle = 'rgba(4,10,24,.5)'; ctx.fillRect(0, 0, W, H);
  const x = CX - 256, y = 78, w = 512, h = 520;
  drawPanel(ctx, x, y, w, h, 16);
  text(ctx, 'GRANITE AURORA', CX, y + 56, 40, '#ffffff', 'center', 800, 2);
  text(ctx, 'CHAMPIONSHIP CURLING', CX, y + 94, 13, '#8fd8ef', 'center', 800, 4);
  wrapText(ctx, 'Eight stones an end. Guard, draw, freeze and peel against a skip who simulates every shot before calling it. Sweep late to bend the line — the last stone, the hammer, wins championships.',
    CX, y + 126, w - 96, 19, 14, '#c4dcf2', 600, 'center', 4);

  const group = (label, gy, options, current, prefix) => {
    text(ctx, label, x + 44, gy, 10.5, '#8fd8ef', 'left', 800, 2.4);
    const bw = (w - 88 - (options.length - 1) * 10) / options.length;
    options.forEach(([value, label2], i) => {
      button(ctx, state, `${prefix}:${value}`, x + 44 + i * (bw + 10), gy + 13, bw, 42, label2,
        { active: String(current) === String(value), size: 14 });
    });
  };
  group('MODE', y + 214, [['ai', 'Vs AI skip'], ['2p', '2 players']], state.mode, 'mode');
  group('AI LEVEL', y + 286, [['club', 'Club'], ['provincial', 'Provincial'], ['championship', 'Championship']], state.difficulty, 'diff');
  group('ENDS', y + 358, [[4, '4 ends'], [6, '6 ends'], [8, '8 ends'], [10, '10 ends']], state.totalEnds, 'ends');
  button(ctx, state, 'start', x + 44, y + 436, w - 88, 56, '▶  START MATCH', { primary: true, size: 20 });
}

function drawHelp(ctx, state) {
  const items = [
    ['The aim', 'Finish each end with your stones closest to the button. Only one team scores per end — one point per counting stone.'],
    ['Deliver', 'Place the broom with the mouse or a drag, pick a handle (in-turn curls right, out-turn left — mostly late), set the weight, and deliver. The dotted line forecasts the un-swept run.'],
    ['Sweep', 'Hold SPACE, or tap and hold the ice on touch, while your stone runs. Brushing makes it travel farther and straighter, but the sweepers tire.'],
    ['Hammer', 'The team throwing last has the hammer. Score and you give it away; blank the end (no stones in the house) and you keep it.'],
    ['Free guards', 'For the first five stones, an opponent guard in front of the house cannot be removed — and a centre guard cannot be ticked off the line. Break it and your stone is removed, theirs restored.'],
    ['Hog line', 'Your stone must cross the far hog line or strike another stone, or it is removed. Stones through the back or sides are gone.'],
    ['Keys', 'Arrows fine-aim · W/S weight · Q/E handle · Enter deliver · Space sweep · F fast-forward · M mute · H help.'],
  ];
  const w = 620, x = CX - w / 2, innerW = w - 72;
  const wrapped = items.map(([head, body]) => ({ head, rows: wrapLines(ctx, body, innerW, 13.5, 600) }));
  let contentH = 0;
  for (const it of wrapped) contentH += 18 + it.rows.length * 17 + 14;
  const h = Math.min(H - 24, 74 + contentH + 76);
  const y = Math.round((H - h) / 2);
  ctx.fillStyle = 'rgba(4,10,24,.62)'; ctx.fillRect(0, 0, W, H);
  drawPanel(ctx, x, y, w, h, 16);
  text(ctx, 'HOW TO PLAY', CX, y + 40, 26, '#ffffff', 'center', 800, 2);
  let ly = y + 78;
  for (const it of wrapped) {
    text(ctx, it.head.toUpperCase(), x + 36, ly, 11.5, '#8fd8ef', 'left', 800, 1.6);
    ly += 18;
    for (const row of it.rows) {
      text(ctx, row, x + 36, ly - 5, 13.5, '#e6f3ff', 'left', 600);
      ly += 17;
    }
    ly += 14;
  }
  button(ctx, state, 'close-help', CX - 90, y + h - 58, 180, 42, 'Close', { primary: true, size: 15 });
}

// ---------- frame ----------

export function draw(ctx, state) {
  state._hits = [];
  ctx.clearRect(0, 0, W, H);

  // Micro camera shake on stone-to-stone impact (never on the UI).
  const sh = state.shake || 0;
  const ox = sh > 0.01 ? Math.sin(state.t * 93) * sh * 3.4 : 0;
  const oy = sh > 0.01 ? Math.cos(state.t * 71) * sh * 2.2 : 0;
  ctx.save();
  ctx.translate(ox, oy);
  blit(ctx, 'arena', W, H, paintArenaBase);
  drawAurora(ctx, state.t);
  blit(ctx, 'ice', W, H, paintIceStatic);
  drawIceSheen(ctx, state.t);
  drawTrail(ctx, state);
  drawRipples(ctx, state);
  drawForecast(ctx, state);

  const live = state.stones.find((s) => s.id === state.liveStoneId && s.inPlay);
  if (state.phase === 'slide' && live) {
    const p = mapPoint(live.x, live.y);
    const r = stoneRadiusPx(live.x);
    drawSweepers(ctx, state, live, p, r);
  }

  const ranked = state.stones.filter((s) => s.inPlay && inHouse(s))
    .sort((a, b) => distToTee(a) - distToTee(b));
  const shotId = ranked[0]?.id;
  const counting = state.counting || [];
  const sorted = [...state.stones].filter((s) => s.inPlay).sort((a, b) => a.x - b.x);
  for (const s of sorted) {
    drawStone(ctx, s, {
      shot: s.id === shotId && state.phase !== 'menu',
      glow: counting.includes(s.id),
      t: state.t,
    });
  }

  // Aiming stone waiting at the hack with a ready ring.
  if (state.phase === 'aim') {
    const p = mapPoint(SHEET.hackX, 0);
    const team = TEAMS[state.turnTeam];
    const pulse = 0.5 + 0.5 * Math.sin(state.t * 3);
    ctx.beginPath(); ctx.ellipse(p.px, p.py, 15 + pulse * 2.5, 9 + pulse * 1.5, 0, 0, Math.PI * 2);
    ctx.strokeStyle = team.glow; ctx.lineWidth = 1.6; ctx.stroke();
    drawStone(ctx, {
      id: 1000 + state.turnTeam, team: state.turnTeam, x: SHEET.hackX, y: 0,
      angle: state.t * 0.7 + state.aim.spinSign * 0.7,
    }, { t: state.t });
    text(ctx, `${team.name.toUpperCase()} · READY`, p.px + 20, p.py - 4, 9.5, shade(team.handle, 0.15), 'left', 800, 1.5);
  }

  drawParticles(ctx, state);
  drawAmbientEffects(ctx, state, {
    width: W,
    height: H,
    house: mapPoint(SHEET.teeX, 0),
    houseRadius: halfWidthPx(SHEET.teeX),
    liveStone: live ? mapPoint(live.x, live.y) : null,
    liveVelocity: live ? { vx: live.vy * 42, vy: -live.vx * 42 } : null,
  });
  ctx.restore();

  // Glass UI panels (never shaken).
  if (state.phase === 'endScore') drawEndBanner(ctx, state);
  if (state.phase === 'matchOver') drawMatchOverlay(ctx, state);
  drawScoreboard(ctx, state);
  drawCommentary(ctx, state);
  drawControls(ctx, state);
  if (state.phase === 'menu') drawMenu(ctx, state);
  if (state.showHelp) drawHelp(ctx, state);
}
