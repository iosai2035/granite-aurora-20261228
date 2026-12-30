// Granite Aurora — broadcast-style top-down renderer.
// The whole sheet is always on screen: delivery at the bottom, house at the
// top, with a nonlinear length mapping that expands the house end (where the
// game is decided) and compresses the long glide — the way television
// overhead graphics read. Scoreboard, hammer and stone counts live in the
// left panel; shot controls in the right. Everything is drawn with canvas
// paths and gradients: no images, no fonts, no network.

import { SHEET, TEAMS, inHouse, distToTee } from './physics.js';

export const W = 1280, H = 720;
const CX = 640;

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

function rr(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function panel(ctx, x, y, w, h) {
  const g = ctx.createLinearGradient(x, y, x, y + h);
  g.addColorStop(0, 'rgba(13,26,48,.92)');
  g.addColorStop(1, 'rgba(7,14,30,.94)');
  rr(ctx, x, y, w, h, 14);
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(120,190,230,.28)'; ctx.lineWidth = 1; ctx.stroke();
}

function text(ctx, str, x, y, size, color, align = 'left', weight = 600, spacing = 0) {
  ctx.fillStyle = color;
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  ctx.textAlign = align; ctx.textBaseline = 'middle';
  if (spacing) {
    // Manual letter-spacing for broadcast labels.
    let cx = align === 'center' ? x - (ctx.measureText(str).width + spacing * (str.length - 1)) / 2 : x;
    ctx.textAlign = 'left';
    for (const ch of str) { ctx.fillText(ch, cx, y); cx += ctx.measureText(ch).width + spacing; }
  } else ctx.fillText(str, x, y);
}

// Deterministic pseudo-random for ice pebble / crowd so frames are stable.
function rand(seed) {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

function drawArena(ctx, t) {
  const g = ctx.createRadialGradient(CX, 300, 120, CX, 380, 900);
  g.addColorStop(0, '#12294d'); g.addColorStop(0.55, '#0a1832'); g.addColorStop(1, '#050b1a');
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  // Aurora ribbons over the arena roof.
  for (let band = 0; band < 3; band++) {
    ctx.beginPath();
    for (let x = 0; x <= W; x += 16) {
      const y = 26 + band * 22 + Math.sin(x / 210 + t * 0.25 + band * 1.7) * 15 + Math.sin(x / 67 - t * 0.4) * 4;
      x === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.strokeStyle = ['rgba(46,230,190,.20)', 'rgba(64,170,255,.16)', 'rgba(150,90,255,.12)'][band];
    ctx.lineWidth = 15 - band * 3.5;
    ctx.lineCap = 'round';
    ctx.stroke();
  }
  // Crowd sparkle in the dark stands.
  const r = rand(4242);
  for (let i = 0; i < 420; i++) {
    const x = r() * W, y = r() * H;
    if (x > 330 && x < 950) continue;
    ctx.fillStyle = `rgba(${170 + r() * 70},${200 + r() * 40},255,${0.05 + r() * 0.13})`;
    ctx.fillRect(x, y, 2, 2);
  }
}

function sheetPath(ctx, inset = 0) {
  ctx.beginPath();
  const steps = 42;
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

function drawSheet(ctx) {
  // Boards / apron shadow.
  ctx.save();
  ctx.translate(0, 7);
  sheetPath(ctx, -9);
  ctx.fillStyle = 'rgba(2,6,16,.65)'; ctx.fill();
  ctx.restore();
  sheetPath(ctx, -9);
  ctx.fillStyle = '#274b73'; ctx.fill();
  // Ice.
  const g = ctx.createLinearGradient(0, 90, 0, 712);
  g.addColorStop(0, '#eaf6ff'); g.addColorStop(0.45, '#d7ecfb'); g.addColorStop(1, '#c3dff4');
  sheetPath(ctx);
  ctx.fillStyle = g; ctx.fill();
  ctx.save();
  sheetPath(ctx); ctx.clip();
  // Pebble texture.
  const r = rand(99173);
  for (let i = 0; i < 2600; i++) {
    const x = r() * 42.5, y = (r() * 2 - 1) * SHEET.halfWidth;
    const p = mapPoint(x, y);
    ctx.fillStyle = r() > 0.5 ? 'rgba(255,255,255,.5)' : 'rgba(140,190,230,.35)';
    ctx.fillRect(p.px, p.py, 1.6, 1.6);
  }
  // Skate-polish streaks along the glide.
  for (let i = 0; i < 26; i++) {
    const y = (r() * 2 - 1) * 2.1;
    ctx.beginPath();
    for (let x = 2; x <= 40; x += 2) {
      const p = mapPoint(x, y + Math.sin(x / 6 + i) * 0.05);
      x === 2 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py);
    }
    ctx.strokeStyle = 'rgba(255,255,255,.16)'; ctx.lineWidth = 3; ctx.stroke();
  }
  ctx.restore();

  const line = (x, color, width, dash = []) => {
    const y = sheetY(x), hw = halfWidthPx(x);
    ctx.beginPath(); ctx.setLineDash(dash);
    ctx.moveTo(CX - hw, y); ctx.lineTo(CX + hw, y);
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.stroke();
    ctx.setLineDash([]);
  };
  // Centre line.
  ctx.beginPath();
  for (let x = 0; x <= 42.5; x += 1) {
    const p = mapPoint(x, 0);
    x === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py);
  }
  ctx.strokeStyle = 'rgba(70,130,190,.45)'; ctx.lineWidth = 2; ctx.stroke();

  // House rings (ellipses under the length mapping).
  const tee = mapPoint(SHEET.teeX, 0);
  const ringCols = ['#2b6cb0', '#f4f9ff', '#c53030', '#f4f9ff'];
  SHEET.rings.forEach((radius, i) => {
    const rx = radius * (halfWidthPx(SHEET.teeX) / SHEET.halfWidth);
    const ry = Math.abs(sheetY(SHEET.teeX - radius) - sheetY(SHEET.teeX + radius)) / 2;
    ctx.beginPath();
    ctx.ellipse(tee.px, tee.py, rx, Math.max(ry, 7), 0, 0, Math.PI * 2);
    ctx.fillStyle = ringCols[i]; ctx.fill();
    ctx.strokeStyle = 'rgba(20,50,90,.35)'; ctx.lineWidth = 1; ctx.stroke();
  });
  // Button.
  ctx.beginPath(); ctx.arc(tee.px, tee.py, 5, 0, Math.PI * 2);
  ctx.fillStyle = '#1a365d'; ctx.fill();

  line(SHEET.hogX, '#c53030', 7);                    // hog line
  line(SHEET.teeX, 'rgba(30,70,120,.55)', 2);        // tee line
  line(SHEET.backX, 'rgba(30,70,120,.7)', 3);        // back line
  line(8.4, 'rgba(197,48,48,.5)', 4);                // near hog (release)
  // Hacks.
  for (const dy of [-0.16, 0.16]) {
    const p = mapPoint(SHEET.hackX, dy);
    rr(ctx, p.px - 4, p.py - 3, 8, 16, 3);
    ctx.fillStyle = '#2d3748'; ctx.fill();
  }
  text(ctx, 'HOG LINE', CX + halfWidthPx(SHEET.hogX) - 6, sheetY(SHEET.hogX) - 13, 10, 'rgba(160,40,40,.85)', 'right', 700, 1.5);
  text(ctx, 'THE HOUSE', CX, sheetY(SHEET.backX) - 16, 11, 'rgba(30,70,120,.8)', 'center', 700, 2.5);
}

function drawStone(ctx, s, opts = {}) {
  const p = mapPoint(s.x, s.y);
  const r = stoneRadiusPx(s.x);
  const team = TEAMS[s.team];
  // Shadow.
  ctx.beginPath(); ctx.ellipse(p.px + 3, p.py + r * 0.55, r * 0.95, r * 0.42, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15,40,80,.30)'; ctx.fill();
  if (opts.glow) {
    ctx.beginPath(); ctx.arc(p.px, p.py, r + 7 + Math.sin(opts.t * 4) * 1.6, 0, Math.PI * 2);
    ctx.strokeStyle = team.glow; ctx.lineWidth = 3; ctx.stroke();
  }
  // Granite body.
  const g = ctx.createRadialGradient(p.px - r * 0.35, p.py - r * 0.4, r * 0.15, p.px, p.py, r);
  g.addColorStop(0, '#fdfefe'); g.addColorStop(0.55, '#c9d6e2'); g.addColorStop(1, '#7e93a8');
  ctx.beginPath(); ctx.arc(p.px, p.py, r, 0, Math.PI * 2);
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = 'rgba(40,65,95,.65)'; ctx.lineWidth = 1.2; ctx.stroke();
  // Running band + speckles.
  ctx.beginPath(); ctx.arc(p.px, p.py, r * 0.78, 0, Math.PI * 2);
  ctx.strokeStyle = 'rgba(90,115,140,.5)'; ctx.lineWidth = 1; ctx.stroke();
  const sr = rand(s.id * 7919);
  for (let i = 0; i < 14; i++) {
    const a = sr() * Math.PI * 2, d = sr() * r * 0.82;
    ctx.fillStyle = 'rgba(70,95,125,.45)';
    ctx.fillRect(p.px + Math.cos(a) * d, p.py + Math.sin(a) * d, 1.4, 1.4);
  }
  // Handle: coloured grip rotating with the stone's spin.
  ctx.save();
  ctx.translate(p.px, p.py); ctx.rotate(s.angle);
  rr(ctx, -r * 0.62, -r * 0.20, r * 1.24, r * 0.40, r * 0.18);
  const hg = ctx.createLinearGradient(0, -r * 0.2, 0, r * 0.2);
  hg.addColorStop(0, team.handle); hg.addColorStop(1, team.handleDark);
  ctx.fillStyle = hg; ctx.fill();
  ctx.beginPath(); ctx.arc(0, 0, r * 0.21, 0, Math.PI * 2);
  ctx.fillStyle = '#e8eef4'; ctx.fill();
  ctx.strokeStyle = 'rgba(40,65,95,.6)'; ctx.stroke();
  ctx.restore();
  if (opts.shot) {
    // Crown marker over shot stone.
    ctx.beginPath();
    const cy = p.py - r - 11;
    ctx.moveTo(p.px - 8, cy + 6); ctx.lineTo(p.px - 8, cy - 3); ctx.lineTo(p.px - 3, cy + 2);
    ctx.lineTo(p.px, cy - 6); ctx.lineTo(p.px + 3, cy + 2); ctx.lineTo(p.px + 8, cy - 3);
    ctx.lineTo(p.px + 8, cy + 6); ctx.closePath();
    ctx.fillStyle = '#f6c453'; ctx.fill();
    ctx.strokeStyle = 'rgba(120,80,10,.7)'; ctx.lineWidth = 1; ctx.stroke();
  }
}

function drawBrush(ctx, bx, by, angle, active, t) {
  // A curling brush: shaft, head and bristles, scrubbing side to side.
  const scrub = active ? Math.sin(t * 26) * 7 : 0;
  ctx.save();
  ctx.translate(bx + scrub, by);
  ctx.rotate(angle);
  ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(26, -64);
  ctx.strokeStyle = '#8a5a2b'; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.stroke();
  rr(ctx, -21, -9, 42, 13, 5);
  ctx.fillStyle = active ? '#e53e3e' : '#9b2c2c'; ctx.fill();
  ctx.strokeStyle = 'rgba(80,10,10,.6)'; ctx.lineWidth = 1; ctx.stroke();
  ctx.strokeStyle = 'rgba(240,220,170,.9)'; ctx.lineWidth = 1.6;
  for (let i = -18; i <= 18; i += 4) {
    ctx.beginPath(); ctx.moveTo(i, 4); ctx.lineTo(i + (active ? Math.sin(t * 26) * 3 : 0), 11); ctx.stroke();
  }
  ctx.restore();
}

function drawSweeper(ctx, px, py, team, flip, t, active) {
  // Stylised sweeper figure skating beside the stone.
  const bob = active ? Math.abs(Math.sin(t * 13)) * 3 : 0;
  ctx.save(); ctx.translate(px, py - bob); ctx.scale(flip, 1);
  ctx.beginPath(); ctx.ellipse(2, 16, 13, 5, 0, 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(15,40,80,.25)'; ctx.fill();
  // Legs in stride.
  ctx.strokeStyle = '#1c2f4a'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, 2); ctx.lineTo(-9, 15); ctx.moveTo(0, 2); ctx.lineTo(10, 14); ctx.stroke();
  // Torso in team colours, leaning into the brush.
  ctx.beginPath(); ctx.moveTo(0, 3); ctx.lineTo(7, -15);
  ctx.strokeStyle = TEAMS[team].handle; ctx.lineWidth = 10; ctx.stroke();
  ctx.beginPath(); ctx.arc(9, -20, 6, 0, Math.PI * 2);
  ctx.fillStyle = '#f2c9a0'; ctx.fill();
  ctx.beginPath(); ctx.arc(9, -22, 6, Math.PI, Math.PI * 2);
  ctx.fillStyle = TEAMS[team].handleDark; ctx.fill();
  ctx.restore();
}

function drawTrail(ctx, state) {
  // Melted brush trail + stone glide streak, fading behind the delivery.
  for (const seg of state.trail) {
    const p = mapPoint(seg.x, seg.y);
    const a = Math.max(0, seg.life) * 0.5;
    ctx.beginPath();
    ctx.ellipse(p.px, p.py, seg.w, seg.w * 0.42, 0, 0, Math.PI * 2);
    ctx.fillStyle = seg.brush ? `rgba(255,255,255,${a})` : `rgba(170,215,250,${a * 0.8})`;
    ctx.fill();
  }
}

function drawForecast(ctx, state) {
  if (!state.forecast || state.phase !== 'aim') return;
  const pts = state.forecast;
  ctx.save();
  ctx.beginPath();
  pts.forEach((pt, i) => {
    const p = mapPoint(pt.x, pt.y);
    i === 0 ? ctx.moveTo(p.px, p.py) : ctx.lineTo(p.px, p.py);
  });
  ctx.strokeStyle = 'rgba(255,255,255,.92)'; ctx.lineWidth = 3;
  ctx.setLineDash([2, 9]); ctx.lineCap = 'round'; ctx.stroke();
  ctx.setLineDash([]);
  // Ghost stone where it would stop, and the broom the skip is holding.
  const end = pts[pts.length - 1];
  const ep = mapPoint(end.x, end.y);
  const r = stoneRadiusPx(end.x);
  ctx.beginPath(); ctx.arc(ep.px, ep.py, r, 0, Math.PI * 2);
  ctx.strokeStyle = TEAMS[state.turnTeam].handle; ctx.lineWidth = 2.5; ctx.stroke();
  ctx.beginPath(); ctx.arc(ep.px, ep.py, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = TEAMS[state.turnTeam].handle; ctx.fill();
  const broom = mapPoint(state.aim.targetX, state.aim.targetY);
  drawBrush(ctx, broom.px, broom.py - 4, 0.5, false, state.t);
  ctx.restore();
}

function button(ctx, state, id, x, y, w, h, label, opts = {}) {
  const active = opts.active;
  rr(ctx, x, y, w, h, 9);
  const g = ctx.createLinearGradient(x, y, x, y + h);
  if (opts.primary) { g.addColorStop(0, '#1fb6cf'); g.addColorStop(1, '#0d7d99'); }
  else if (active) { g.addColorStop(0, '#2b5d8f'); g.addColorStop(1, '#1d4066'); }
  else { g.addColorStop(0, 'rgba(38,66,105,.9)'); g.addColorStop(1, 'rgba(24,44,74,.9)'); }
  ctx.fillStyle = g; ctx.fill();
  ctx.strokeStyle = active || opts.primary ? 'rgba(140,230,255,.8)' : 'rgba(120,190,230,.35)';
  ctx.lineWidth = active ? 2 : 1; ctx.stroke();
  text(ctx, label, x + w / 2, y + h / 2 + 1, opts.size ?? 15, opts.primary ? '#ffffff' : '#dceeff', 'center', 700);
  state._hits.push({ id, x, y, w, h });
}

function drawScoreboard(ctx, state) {
  const x = 18, y = 18, w = 292;
  panel(ctx, x, y, w, 356);
  text(ctx, 'GRANITE AURORA', x + 18, y + 30, 21, '#ffffff', 'left', 800, 1);
  text(ctx, 'CHAMPIONSHIP CURLING', x + 18, y + 54, 10.5, '#8fd8ef', 'left', 700, 2.6);
  // End / hammer banner.
  const endLabel = state.phase === 'matchOver' ? 'FINAL' :
    `END ${Math.min(state.end, state.totalEnds)} OF ${state.totalEnds}${state.end > state.totalEnds ? ' · EXTRA' : ''}`;
  rr(ctx, x + 16, y + 70, w - 32, 34, 8);
  ctx.fillStyle = 'rgba(25,194,216,.16)'; ctx.fill();
  text(ctx, endLabel, x + w / 2, y + 88, 16, '#bff1ff', 'center', 800, 1.6);
  // Team rows.
  TEAMS.forEach((team, i) => {
    const ry = y + 128 + i * 62;
    rr(ctx, x + 16, ry - 24, w - 32, 52, 10);
    ctx.fillStyle = state.turnTeam === i && state.phase !== 'menu' ? 'rgba(255,255,255,.10)' : 'rgba(255,255,255,.04)';
    ctx.fill();
    ctx.beginPath(); ctx.arc(x + 40, ry + 2, 13, 0, Math.PI * 2);
    ctx.fillStyle = team.handle; ctx.fill();
    ctx.beginPath(); ctx.arc(x + 40, ry + 2, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#eef6fc'; ctx.fill();
    text(ctx, team.name.toUpperCase(), x + 64, ry - 6, 17, '#ffffff', 'left', 800, 1);
    text(ctx, i === 0 ? state.teamLabels[0] : state.teamLabels[1], x + 64, ry + 14, 11, '#9fc6e8', 'left', 600);
    text(ctx, String(state.scores[i]), x + w - 34, ry + 2, 34, '#ffffff', 'center', 800);
    if (state.hammer === i) {
      // Hammer badge: last stone of the end.
      const hx = x + w - 78, hy = ry - 8;
      ctx.save(); ctx.translate(hx, hy); ctx.rotate(-0.6);
      ctx.fillStyle = '#f6c453'; ctx.fillRect(-3, -2, 6, 17);
      rr(ctx, -10, -11, 20, 10, 3); ctx.fillStyle = '#ffd97a'; ctx.fill();
      ctx.restore();
      text(ctx, 'HAMMER', hx, ry + 16, 8.5, '#f6c453', 'center', 800, 1);
    }
    // Stones remaining pips.
    for (let sIdx = 0; sIdx < 8; sIdx++) {
      ctx.beginPath();
      ctx.arc(x + 64 + sIdx * 17, ry + 36, 6, 0, Math.PI * 2);
      if (sIdx < state.stonesLeft[i]) {
        ctx.fillStyle = team.handle; ctx.fill();
        ctx.beginPath(); ctx.arc(x + 64 + sIdx * 17, ry + 36, 2.4, 0, Math.PI * 2);
        ctx.fillStyle = '#fff'; ctx.fill();
      } else {
        ctx.strokeStyle = 'rgba(160,200,235,.4)'; ctx.lineWidth = 1.4; ctx.stroke();
      }
    }
  });
  // End-by-end grid.
  const gy = y + 268;
  text(ctx, 'END', x + 24, gy, 10, '#8fb8d8', 'left', 700, 1);
  for (let e = 0; e < state.totalEnds; e++) {
    const gx = x + 58 + e * 27;
    text(ctx, String(e + 1), gx, gy, 10.5, e + 1 === state.end ? '#bff1ff' : '#8fb8d8', 'center', 700);
    TEAMS.forEach((team, i) => {
      const v = state.endScores[e]?.[i];
      rr(ctx, gx - 11, gy + 12 + i * 26, 22, 22, 5);
      ctx.fillStyle = v ? 'rgba(246,196,83,.22)' : 'rgba(255,255,255,.05)'; ctx.fill();
      if (v !== undefined) text(ctx, String(v), gx, gy + 24 + i * 26, 13, v ? '#ffd97a' : '#7d9fbd', 'center', 800);
    });
  }
  text(ctx, TEAMS[0].short, x + 24, gy + 24, 10, TEAMS[0].handle, 'left', 800);
  text(ctx, TEAMS[1].short, x + 24, gy + 50, 10, TEAMS[1].handle, 'left', 800);
}

function drawCommentary(ctx, state) {
  const x = 18, y = 388, w = 292, h = 314;
  panel(ctx, x, y, w, h);
  text(ctx, 'SKIP’S CALL', x + 18, y + 26, 11, '#8fd8ef', 'left', 800, 2.4);
  wrapText(ctx, state.commentary, x + 18, y + 54, w - 36, 17, 15, '#e6f3ff', 600);
  // Shot log.
  text(ctx, 'SHOT LOG', x + 18, y + 138, 11, '#8fd8ef', 'left', 800, 2.4);
  state.log.slice(-7).forEach((entry, i) => {
    const ly = y + 164 + i * 21;
    ctx.beginPath(); ctx.arc(x + 24, ly, 5, 0, Math.PI * 2);
    ctx.fillStyle = TEAMS[entry.team].handle; ctx.fill();
    text(ctx, entry.text, x + 38, ly, 12.5, '#c4dcf2', 'left', 600);
  });
  if (state.message) {
    rr(ctx, x + 14, y + h - 52, w - 28, 40, 9);
    ctx.fillStyle = 'rgba(246,196,83,.18)'; ctx.fill();
    ctx.strokeStyle = 'rgba(246,196,83,.55)'; ctx.stroke();
    wrapText(ctx, state.message, x + w / 2, y + h - 40, w - 44, 15, 13.5, '#ffe1a1', 700, 'center');
  }
}

function wrapText(ctx, str, x, y, maxW, lineH, size, color, weight, align = 'left') {
  ctx.font = `${weight} ${size}px "Segoe UI", system-ui, sans-serif`;
  const words = String(str).split(' ');
  let line = '', ly = y;
  for (const word of words) {
    const test = line ? `${line} ${word}` : word;
    if (ctx.measureText(test).width > maxW && line) {
      text(ctx, line, x, ly, size, color, align, weight);
      line = word; ly += lineH;
    } else line = test;
  }
  if (line) text(ctx, line, x, ly, size, color, align, weight);
  return ly;
}

function drawControls(ctx, state) {
  const x = 970, y = 18, w = 292, h = 684;
  panel(ctx, x, y, w, h);
  const team = TEAMS[state.turnTeam];
  text(ctx, state.phase === 'aim' ? `${team.name.toUpperCase()} TO PLAY` :
    state.phase === 'slide' ? 'STONE RUNNING' :
    state.phase === 'endScore' ? 'END COMPLETE' :
    state.phase === 'matchOver' ? 'MATCH COMPLETE' : 'MATCH SETUP',
    x + 18, y + 30, 16, '#ffffff', 'left', 800, 1);
  text(ctx, `Stone ${Math.min(state.shotNumber + 1, 16)} of 16 · ${state.stonesLeft[state.turnTeam]} left`,
    x + 18, y + 54, 12, '#9fc6e8', 'left', 600);

  if (state.phase === 'aim') {
    text(ctx, 'HANDLE (CURL)', x + 18, y + 92, 11, '#8fd8ef', 'left', 800, 2);
    button(ctx, state, 'turn-in', x + 18, y + 106, 124, 42, '⟲ In-turn', { active: state.aim.spinSign > 0, size: 14 });
    button(ctx, state, 'turn-out', x + 150, y + 106, 124, 42, 'Out-turn ⟳', { active: state.aim.spinSign < 0, size: 14 });
    text(ctx, state.aim.spinSign > 0 ? 'Curls right, late.' : 'Curls left, late.', x + w / 2, y + 164, 12, '#9fc6e8', 'center', 600);

    // Weight meter with named zones.
    text(ctx, 'WEIGHT', x + 18, y + 196, 11, '#8fd8ef', 'left', 800, 2);
    const mx = x + 18, my = y + 212, mw = w - 36, mh = 26;
    const zones = [[0, 0.25, '#2b6cb0', 'GUARD'], [0.25, 0.46, '#1fb6cf', 'DRAW'], [0.46, 0.72, '#38a169', 'HIT'], [0.72, 1, '#c53030', 'PEEL']];
    for (const [a, b, col, label] of zones) {
      ctx.fillStyle = col;
      ctx.fillRect(mx + a * mw, my, (b - a) * mw, mh);
      text(ctx, label, mx + (a + b) / 2 * mw, my + mh / 2 + 1, 10, 'rgba(255,255,255,.92)', 'center', 800, 0.5);
    }
    rr(ctx, mx, my, mw, mh, 6); ctx.strokeStyle = 'rgba(255,255,255,.5)'; ctx.stroke();
    const wx = mx + state.aim.weight * mw;
    ctx.beginPath();
    ctx.moveTo(wx, my + mh + 8); ctx.lineTo(wx - 7, my + mh + 19); ctx.lineTo(wx + 7, my + mh + 19); ctx.closePath();
    ctx.fillStyle = '#ffd97a'; ctx.fill();
    ctx.fillRect(wx - 1.5, my - 3, 3, mh + 6);
    state._hits.push({ id: 'weight', x: mx, y: my - 22, w: mw, h: mh + 34 });
    text(ctx, state.aim.weightLabel, x + w / 2, my + mh + 36, 13.5, '#ffe1a1', 'center', 700);

    button(ctx, state, 'deliver', x + 18, y + 300, w - 36, 54, '▶  DELIVER STONE', { primary: true, size: 18 });
    text(ctx, 'Move mouse on the sheet to place the broom.', x + w / 2, y + 376, 12, '#9fc6e8', 'center', 600);
    text(ctx, '←/→ fine aim · W/S weight · Q/E handle', x + w / 2, y + 396, 12, '#9fc6e8', 'center', 600);
    button(ctx, state, 'forecast', x + 18, y + 416, 124, 38, state.showForecast ? 'Forecast on' : 'Forecast off', { active: state.showForecast, size: 13 });
    button(ctx, state, 'help', x + 150, y + 416, 124, 38, 'How to play', { size: 13 });
  } else if (state.phase === 'slide') {
    text(ctx, 'SWEEPING', x + 18, y + 96, 11, '#8fd8ef', 'left', 800, 2);
    const mx = x + 18, my = y + 112, mw = w - 36;
    rr(ctx, mx, my, mw, 22, 8); ctx.fillStyle = 'rgba(255,255,255,.08)'; ctx.fill();
    rr(ctx, mx, my, mw * state.sweepStamina, 22, 8);
    ctx.fillStyle = state.sweeping ? '#f6c453' : '#38a169'; ctx.fill();
    text(ctx, state.sweeping ? 'SWEEP! SWEEP!' : 'Hold SPACE or mouse to sweep', x + w / 2, my + 46, 14, state.sweeping ? '#ffd97a' : '#c4dcf2', 'center', 800);
    wrapText(ctx, 'Brushing warms the ice: the stone runs farther and straighter. Sweep late to change the line; save the arms for when it matters.',
      x + 18, my + 84, w - 36, 18, 13, '#9fc6e8', 600);
    const sp = state.liveSpeed;
    text(ctx, `Stone speed ${sp.toFixed(2)} m/s`, x + 18, my + 168, 13, '#dceeff', 'left', 700);
    button(ctx, state, 'fast', x + 18, my + 196, w - 36, 42, state.fastForward ? 'Fast-forward on (F)' : 'Fast-forward (F)', { active: state.fastForward, size: 14 });
  } else if (state.phase === 'endScore' || state.phase === 'matchOver') {
    wrapText(ctx, state.endSummary, x + 18, y + 96, w - 36, 21, 16, '#e6f3ff', 700);
    button(ctx, state, state.phase === 'matchOver' ? 'again' : 'next-end',
      x + 18, y + 210, w - 36, 52, state.phase === 'matchOver' ? '▶  PLAY AGAIN' : '▶  NEXT END', { primary: true, size: 17 });
    button(ctx, state, 'menu', x + 18, y + 276, w - 36, 42, 'Back to menu', { size: 14 });
  }

  // Footer controls, always available.
  const fy = y + h - 118;
  button(ctx, state, 'mute', x + 18, fy, 124, 38, state.muted ? 'Sound off' : 'Sound on', { active: !state.muted, size: 13 });
  button(ctx, state, 'restart', x + 150, fy, 124, 38, 'New match', { size: 13 });
  text(ctx, 'Granite Aurora · offline · no assets', x + w / 2, fy + 62, 11, '#6f93b5', 'center', 600);
  text(ctx, 'Physics: speed-dependent friction,', x + w / 2, fy + 82, 11, '#6f93b5', 'center', 600);
  text(ctx, 'late curl, sweep guidance, spin transfer.', x + w / 2, fy + 98, 11, '#6f93b5', 'center', 600);
}

function drawMenu(ctx, state) {
  ctx.fillStyle = 'rgba(4,10,24,.55)'; ctx.fillRect(0, 0, W, H);
  const x = 390, y = 92, w = 500, h = 536;
  panel(ctx, x, y, w, h);
  text(ctx, 'GRANITE AURORA', CX, y + 58, 40, '#ffffff', 'center', 800, 2);
  text(ctx, 'CHAMPIONSHIP CURLING', CX, y + 96, 13, '#8fd8ef', 'center', 800, 4);
  wrapText(ctx, 'Eight stones an end. Guard, draw, freeze and peel against a skip who simulates every shot before calling it. Sweep late to bend the line — the last stone, the hammer, wins championships.',
    CX, y + 132, w - 80, 20, 14.5, '#c4dcf2', 600, 'center');

  const group = (label, gy, options, current, prefix) => {
    text(ctx, label, x + 44, gy, 11, '#8fd8ef', 'left', 800, 2.4);
    const bw = (w - 88 - (options.length - 1) * 10) / options.length;
    options.forEach(([value, label2], i) => {
      button(ctx, state, `${prefix}:${value}`, x + 44 + i * (bw + 10), gy + 14, bw, 42, label2,
        { active: String(current) === String(value), size: 14 });
    });
  };
  group('MODE', y + 206, [['ai', 'Vs AI skip'], ['2p', '2 players']], state.mode, 'mode');
  group('AI LEVEL', y + 282, [['club', 'Club'], ['provincial', 'Provincial'], ['championship', 'Championship']], state.difficulty, 'diff');
  group('ENDS', y + 358, [[4, '4 ends'], [6, '6 ends'], [8, '8 ends'], [10, '10 ends']], state.totalEnds, 'ends');
  button(ctx, state, 'start', x + 44, y + 448, w - 88, 56, '▶  START MATCH', { primary: true, size: 20 });
}

function drawHelp(ctx, state) {
  ctx.fillStyle = 'rgba(4,10,24,.62)'; ctx.fillRect(0, 0, W, H);
  const x = 330, y = 70, w = 620, h = 580;
  panel(ctx, x, y, w, h);
  text(ctx, 'HOW TO PLAY', CX, y + 44, 26, '#ffffff', 'center', 800, 2);
  const lines = [
    ['The aim', 'Finish each end with your stones closest to the button. Only one team scores per end — one point per counting stone.'],
    ['Deliver', 'Place the broom with the mouse, pick a handle (in-turn curls right, out-turn left — mostly late), set the weight, and deliver. The dotted line forecasts the run.'],
    ['Sweep', 'Hold SPACE or the mouse while your stone runs. Brushing makes it travel farther and straighter, but the sweepers tire.'],
    ['Hammer', 'The team throwing last has the hammer. Score and you give it away; blank the end (no stones in the house) and you keep it.'],
    ['Free guards', 'For the first five stones, an opponent guard in front of the house cannot be removed — and a centre guard cannot be ticked off the line. Break it and your stone is removed, theirs restored.'],
    ['Hog line', 'Your stone must cross the far hog line or strike another stone, or it is removed. Stones through the back or sides are gone.'],
    ['Keys', 'Arrows fine-aim · W/S weight · Q/E handle · Enter deliver · Space sweep · F fast-forward · M mute · H help.'],
  ];
  let ly = y + 84;
  for (const [head, body] of lines) {
    text(ctx, head.toUpperCase(), x + 36, ly, 12, '#8fd8ef', 'left', 800, 1.6);
    ly = wrapText(ctx, body, x + 36, ly + 20, w - 72, 18, 14, '#e6f3ff', 600) + 30;
  }
  button(ctx, state, 'close-help', CX - 90, y + h - 62, 180, 44, 'Close', { primary: true, size: 15 });
}

export function draw(ctx, state) {
  state._hits = [];
  drawArena(ctx, state.t);
  drawSheet(ctx);
  drawTrail(ctx, state);
  drawForecast(ctx, state);

  // Delivered stone + sweepers under the resting stones' highlights.
  const live = state.stones.find((s) => s.id === state.liveStoneId && s.inPlay);
  if (state.phase === 'slide' && live) {
    const p = mapPoint(live.x, live.y);
    const r = stoneRadiusPx(live.x);
    if (state.sweeping || state.sweepVisual > 0.05) {
      drawSweeper(ctx, p.px - r - 26, p.py + 6, live.team, 1, state.t, state.sweeping);
      drawSweeper(ctx, p.px + r + 26, p.py + 6, live.team, -1, state.t + 0.4, state.sweeping);
      drawBrush(ctx, p.px, p.py - r - 16, 0, state.sweeping, state.t);
    }
  }

  const ranked = state.stones.filter((s) => s.inPlay && inHouse(s))
    .sort((a, b) => distToTee(a) - distToTee(b));
  const shotId = ranked[0]?.id;
  const sorted = [...state.stones].filter((s) => s.inPlay).sort((a, b) => a.x - b.x);
  for (const s of sorted) {
    drawStone(ctx, s, {
      shot: s.id === shotId && state.phase !== 'menu',
      glow: state.counting.includes(s.id),
      t: state.t,
    });
  }

  // Aiming stone waiting at the hack.
  if (state.phase === 'aim') {
    drawStone(ctx, { id: 999, team: state.turnTeam, x: SHEET.hackX, y: 0, angle: state.t * 0.6 }, {});
    const p = mapPoint(SHEET.hackX, 0);
    text(ctx, TEAMS[state.turnTeam].name.toUpperCase(), p.px, p.py + 30, 11, '#dceeff', 'center', 800, 1.6);
  }

  drawScoreboard(ctx, state);
  drawCommentary(ctx, state);
  drawControls(ctx, state);
  if (state.phase === 'menu') drawMenu(ctx, state);
  if (state.showHelp) drawHelp(ctx, state);

  // Particles (ice spray on collisions).
  for (const pt of state.particles) {
    ctx.fillStyle = `rgba(230,248,255,${Math.max(0, pt.life)})`;
    ctx.fillRect(pt.px, pt.py, 2.4, 2.4);
  }
}
