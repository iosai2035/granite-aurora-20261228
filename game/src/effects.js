// Granite Aurora — ambient arena effects.
//
// A self-contained layer of broadcast atmosphere that sits on top of the
// sheet but under the glass UI: drifting snow motes in the arena air,
// aurora sparkle along the top of the frame, a fine ice-spray plume
// behind a running stone, frost breath at the boards, and a restrained
// celebration burst when an end is scored or the match is decided.
//
// Everything here is a pure function of (state, time): no game state is
// mutated, no assets are loaded, and every random-looking value comes
// from a seeded hash, so a screenshot at a given seed and time renders
// identically on every machine.  The layer is deliberately cheap — a
// few hundred primitive shapes at most — so it never threatens the
// frame budget of the physics or the AI search.

const TAU = Math.PI * 2;

// ---------------------------------------------------------------------
// Deterministic pseudo-random helpers
// ---------------------------------------------------------------------

// Integer hash -> [0, 1).  Stable across engines because it only uses
// 32-bit integer arithmetic (Math.imul), never floating-point tricks.
function hash01(n) {
  let x = (n | 0) + 0x9e3779b9;
  x = Math.imul(x ^ (x >>> 16), 0x21f0aaad);
  x = Math.imul(x ^ (x >>> 15), 0x735a2d97);
  x ^= x >>> 15;
  return (x >>> 0) / 4294967296;
}

// A small seeded generator for building static tables once at load.
function makeRng(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const lerp = (a, b, k) => a + (b - a) * k;

// Smooth 0->1->0 pulse over a phase in [0, 1).
function pulse(phase) {
  const p = phase - Math.floor(phase);
  return Math.sin(p * Math.PI);
}

// ---------------------------------------------------------------------
// Snow motes: three depth layers drifting through the arena air.
// Near motes are larger, faster and softer; far motes are pinpoints.
// ---------------------------------------------------------------------

const SNOW_LAYERS = [
  { count: 90, size: 0.9, speed: 7, sway: 6, alpha: 0.35 },
  { count: 60, size: 1.6, speed: 13, sway: 11, alpha: 0.5 },
  { count: 34, size: 2.6, speed: 22, sway: 17, alpha: 0.65 },
];

const snowSeeds = (() => {
  const rng = makeRng(0x51ab3);
  return SNOW_LAYERS.map((layer) => {
    const motes = [];
    for (let i = 0; i < layer.count; i++) {
      motes.push({
        x: rng(),
        y: rng(),
        drift: 0.6 + rng() * 0.8,
        phase: rng() * TAU,
        twinkle: 0.5 + rng() * 1.6,
      });
    }
    return motes;
  });
})();

function drawSnow(ctx, t, w, h) {
  ctx.save();
  for (let li = 0; li < SNOW_LAYERS.length; li++) {
    const layer = SNOW_LAYERS[li];
    const motes = snowSeeds[li];
    ctx.fillStyle = '#eaf6ff';
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      const fall = (m.y + (t * layer.speed * m.drift) / h) % 1;
      const px = m.x * w + Math.sin(t * 0.35 * m.drift + m.phase) * layer.sway;
      const py = fall * (h + 24) - 12;
      const tw = 0.55 + 0.45 * Math.sin(t * m.twinkle + m.phase * 3);
      ctx.globalAlpha = layer.alpha * tw;
      ctx.beginPath();
      ctx.arc(px, py, layer.size, 0, TAU);
      ctx.fill();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------
// Aurora sparkle: short-lived glints riding two sine ribbons across
// the top of the arena, echoing the painted aurora in the backdrop.
// ---------------------------------------------------------------------

const RIBBONS = [
  { baseY: 26, amp: 13, freq: 0.0042, speed: 0.11, hue: '94,234,212' },
  { baseY: 52, amp: 18, freq: 0.0031, speed: -0.07, hue: '125,211,252' },
  { baseY: 12, amp: 8, freq: 0.0058, speed: 0.16, hue: '196,181,253' },
];

function ribbonY(ribbon, x, t) {
  return ribbon.baseY
    + Math.sin(x * ribbon.freq * TAU + t * ribbon.speed * TAU) * ribbon.amp
    + Math.sin(x * ribbon.freq * 2.7 * TAU - t * ribbon.speed * 1.6 * TAU) * ribbon.amp * 0.35;
}

function drawAuroraSparkle(ctx, t, w) {
  ctx.save();
  ctx.lineCap = 'round';
  for (let ri = 0; ri < RIBBONS.length; ri++) {
    const ribbon = RIBBONS[ri];
    // Soft ribbon body.
    ctx.beginPath();
    for (let x = -20; x <= w + 20; x += 16) {
      const y = ribbonY(ribbon, x, t);
      if (x === -20) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = `rgba(${ribbon.hue},0.10)`;
    ctx.lineWidth = 15;
    ctx.stroke();
    ctx.strokeStyle = `rgba(${ribbon.hue},0.16)`;
    ctx.lineWidth = 5;
    ctx.stroke();
    // Glints: each lives for about two seconds at a hashed position.
    const slot = Math.floor(t / 2);
    for (let k = 0; k < 26; k++) {
      const seed = ri * 100003 + slot * 131 + k * 17;
      const life = (t / 2) - slot;
      const gx = hash01(seed) * w;
      const gy = ribbonY(ribbon, gx, t) + (hash01(seed + 7) - 0.5) * 22;
      const a = pulse(life) * 0.85;
      if (a <= 0.02) continue;
      const r = 1 + hash01(seed + 13) * 1.8;
      ctx.globalAlpha = a;
      ctx.fillStyle = `rgba(${ribbon.hue},1)`;
      ctx.beginPath();
      ctx.arc(gx, gy, r, 0, TAU);
      ctx.fill();
      // Cross flare on the brightest glints.
      if (a > 0.55) {
        ctx.globalAlpha = (a - 0.55) * 1.4;
        ctx.strokeStyle = `rgba(${ribbon.hue},1)`;
        ctx.lineWidth = 1;
        const arm = r * 4.2;
        ctx.beginPath();
        ctx.moveTo(gx - arm, gy);
        ctx.lineTo(gx + arm, gy);
        ctx.moveTo(gx, gy - arm * 0.7);
        ctx.lineTo(gx, gy + arm * 0.7);
        ctx.stroke();
      }
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------
// Ice spray: a fine plume of shaved ice kicked up behind the running
// stone.  Emission is hashed by time slice, so the plume is continuous
// without storing particle state between frames.  Sweeping widens the
// plume and throws it sideways, the way a real brush does.
// ---------------------------------------------------------------------

const SPRAY_SLICE = 1 / 60; // one emission slice per 60fps frame
const SPRAY_LIFE = 0.55; // seconds a grain stays airborne

function sprayGrain(seed, age, origin, heading, spread, power) {
  const a = heading + (hash01(seed) - 0.5) * spread;
  const v = power * (0.35 + hash01(seed + 3) * 0.9);
  const drag = 1 - Math.exp(-age * 5.5);
  const dist = (v * drag) / 5.5;
  const lift = Math.sin(clamp01(age / SPRAY_LIFE) * Math.PI);
  return {
    x: origin.px + Math.cos(a) * dist,
    y: origin.py + Math.sin(a) * dist * 0.55 - lift * (3 + hash01(seed + 5) * 7),
    r: 0.7 + hash01(seed + 9) * 1.5,
    alpha: (1 - age / SPRAY_LIFE) * 0.75,
  };
}

export function drawIceSpray(ctx, t, origin, velocity, sweeping) {
  if (!origin || !velocity) return;
  const speed = Math.hypot(velocity.vx, velocity.vy);
  if (speed < 0.12) return;
  const heading = Math.atan2(velocity.vy, velocity.vx) + Math.PI;
  const power = 46 + speed * 55 + (sweeping ? 34 : 0);
  const spread = sweeping ? 1.5 : 0.85;
  const perSlice = sweeping ? 7 : 4;
  const nowSlice = Math.floor(t / SPRAY_SLICE);
  const slices = Math.ceil(SPRAY_LIFE / SPRAY_SLICE);
  ctx.save();
  ctx.fillStyle = '#f4fbff';
  for (let s = 0; s < slices; s++) {
    const slice = nowSlice - s;
    const age = t - slice * SPRAY_SLICE;
    if (age < 0 || age > SPRAY_LIFE) continue;
    for (let k = 0; k < perSlice; k++) {
      const seed = slice * 977 + k * 37;
      const g = sprayGrain(seed, age, origin, heading, spread, power);
      if (g.alpha <= 0.02) continue;
      ctx.globalAlpha = g.alpha;
      ctx.beginPath();
      ctx.arc(g.x, g.y, g.r, 0, TAU);
      ctx.fill();
    }
  }
  // A soft rooster-tail sheen directly behind the stone.
  const tail = 26 + speed * 30;
  const grad = ctx.createLinearGradient(
    origin.px, origin.py,
    origin.px + Math.cos(heading) * tail,
    origin.py + Math.sin(heading) * tail * 0.55,
  );
  grad.addColorStop(0, 'rgba(240,250,255,0.20)');
  grad.addColorStop(1, 'rgba(240,250,255,0)');
  ctx.globalAlpha = 1;
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(origin.px, origin.py, tail, 7 + speed * 3, heading, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------
// Frost breath: slow puffs of cold vapour rolling along the boards at
// the far end of the sheet, denser while a stone is running.
// ---------------------------------------------------------------------

const BREATH_PUFFS = 22;

function drawFrostBreath(ctx, t, w, h, intensity) {
  ctx.save();
  for (let i = 0; i < BREATH_PUFFS; i++) {
    const seed = 700001 + i * 61;
    const cycle = 9 + hash01(seed) * 7;
    const phase = ((t / cycle) + hash01(seed + 2)) % 1;
    const px = w * (0.3 + hash01(seed + 4) * 0.4)
      + Math.sin(t * 0.22 + i * 1.7) * 26;
    const py = h * (0.06 + hash01(seed + 6) * 0.1) + phase * 46;
    const r = 18 + phase * 54;
    const a = pulse(phase) * 0.05 * intensity;
    if (a <= 0.004) continue;
    const grad = ctx.createRadialGradient(px, py, 0, px, py, r);
    grad.addColorStop(0, `rgba(214,238,255,${a.toFixed(3)})`);
    grad.addColorStop(1, 'rgba(214,238,255,0)');
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(px, py, r, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------
// House halo: a breathing ring of light over the house while the shot
// stone is being decided — subtle, and only while stones are live.
// ---------------------------------------------------------------------

export function drawHouseHalo(ctx, t, centre, radius, strength) {
  if (!centre || strength <= 0) return;
  const breathe = 0.5 + 0.5 * Math.sin(t * 1.7);
  const r = radius * (1.04 + breathe * 0.05);
  ctx.save();
  const grad = ctx.createRadialGradient(
    centre.px, centre.py, radius * 0.55,
    centre.px, centre.py, r * 1.25,
  );
  const a = (0.05 + breathe * 0.05) * strength;
  grad.addColorStop(0, 'rgba(165,243,252,0)');
  grad.addColorStop(0.78, `rgba(165,243,252,${a.toFixed(3)})`);
  grad.addColorStop(1, 'rgba(165,243,252,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(centre.px, centre.py, r * 1.25, r * 1.25, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------
// Celebration burst: granite-chip confetti in the scoring team's
// colours, fired from the house when an end is scored and in a wider
// double volley when the match is decided.  Pieces tumble (their
// drawn height oscillates), drift under light gravity and fade out.
// The burst is anchored to a start time the caller supplies, so it
// plays once per scoring moment instead of looping forever.
// ---------------------------------------------------------------------

const CONFETTI_COLOURS = {
  aurora: ['#22d3ee', '#0ea5b7', '#a5f3fc', '#e0fbff', '#fbbf24'],
  ember: ['#fb923c', '#ea580c', '#fed7aa', '#fff7ed', '#fbbf24'],
  neutral: ['#e2e8f0', '#94a3b8', '#f8fafc', '#fbbf24', '#7dd3fc'],
};

function confettiPiece(seed, age, origin, power) {
  const angle = -Math.PI / 2 + (hash01(seed) - 0.5) * 1.9;
  const speed = power * (0.45 + hash01(seed + 3) * 0.85);
  const vx = Math.cos(angle) * speed;
  const vy = Math.sin(angle) * speed;
  const gravity = 300;
  const flutter = Math.sin(age * (5 + hash01(seed + 5) * 6) + seed) * 14;
  return {
    x: origin.px + vx * age + flutter * age,
    y: origin.py + vy * age + 0.5 * gravity * age * age,
    w: 4 + hash01(seed + 7) * 5,
    h: 2.5 + hash01(seed + 11) * 3.5,
    rot: hash01(seed + 13) * TAU + age * (2 + hash01(seed + 17) * 7),
    tumble: Math.abs(Math.sin(age * (4 + hash01(seed + 19) * 8) + seed * 0.7)),
    colour: Math.floor(hash01(seed + 23) * 5),
  };
}

export function drawCelebration(ctx, t, startedAt, origin, teamKey, volleys = 1) {
  if (!origin || startedAt == null) return;
  const colours = CONFETTI_COLOURS[teamKey] || CONFETTI_COLOURS.neutral;
  ctx.save();
  for (let v = 0; v < volleys; v++) {
    const age = t - startedAt - v * 0.45;
    if (age < 0 || age > 2.6) continue;
    const count = v === 0 ? 90 : 60;
    const power = v === 0 ? 330 : 260;
    const fade = age < 1.7 ? 1 : clamp01((2.6 - age) / 0.9);
    for (let i = 0; i < count; i++) {
      const seed = 910001 + v * 100003 + i * 41;
      const p = confettiPiece(seed, age, origin, power);
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(p.rot);
      ctx.globalAlpha = fade * (0.35 + 0.65 * p.tumble);
      ctx.fillStyle = colours[p.colour];
      const hh = Math.max(0.6, p.h * p.tumble);
      ctx.fillRect(-p.w / 2, -hh / 2, p.w, hh);
      ctx.restore();
    }
    // Expanding shockwave ring under the burst.
    if (age < 0.9) {
      const rr = 24 + age * 260;
      ctx.globalAlpha = (1 - age / 0.9) * 0.35;
      ctx.strokeStyle = colours[0];
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.ellipse(origin.px, origin.py, rr, rr * 0.62, 0, 0, TAU);
      ctx.stroke();
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------
// Vignette pulse: a barely-there darkening at the frame edges that
// deepens while a stone runs, pulling the eye to the sheet the way a
// broadcast camera iris does.  Cached gradient, rebuilt only when the
// canvas size changes.
// ---------------------------------------------------------------------

let vignetteCache = { w: 0, h: 0, grad: null };

function vignetteGradient(ctx, w, h) {
  if (vignetteCache.w === w && vignetteCache.h === h && vignetteCache.grad) {
    return vignetteCache.grad;
  }
  const grad = ctx.createRadialGradient(
    w / 2, h / 2, Math.min(w, h) * 0.42,
    w / 2, h / 2, Math.max(w, h) * 0.72,
  );
  grad.addColorStop(0, 'rgba(2,8,20,0)');
  grad.addColorStop(1, 'rgba(2,8,20,0.55)');
  vignetteCache = { w, h, grad };
  return grad;
}

export function drawVignette(ctx, w, h, depth) {
  if (depth <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = clamp01(depth);
  ctx.fillStyle = vignetteGradient(ctx, w, h);
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

// ---------------------------------------------------------------------
// Crowd shimmer: rows of tiny phone-light dots in the dark stands on
// either side of the sheet, twinkling out of phase.  Kept outside the
// UI panels' usual footprint by hugging the extreme frame edges.
// ---------------------------------------------------------------------

const CROWD_ROWS = 9;
const CROWD_COLS = 7;

function drawCrowdShimmer(ctx, t, w, h, excitement) {
  ctx.save();
  for (const side of [0, 1]) {
    for (let row = 0; row < CROWD_ROWS; row++) {
      for (let col = 0; col < CROWD_COLS; col++) {
        const seed = 550001 + side * 10007 + row * 101 + col * 13;
        if (hash01(seed) < 0.42) continue; // empty seats
        const edge = 6 + col * 7 + hash01(seed + 2) * 4;
        const px = side === 0 ? edge : w - edge;
        const py = 90 + row * ((h - 180) / CROWD_ROWS) + hash01(seed + 4) * 22;
        const wave = 0.5 + 0.5 * Math.sin(t * (1.2 + excitement * 2.4) + row * 0.8 + col);
        const a = 0.10 + wave * (0.16 + excitement * 0.4);
        ctx.globalAlpha = a;
        ctx.fillStyle = hash01(seed + 6) > 0.82 ? '#fde68a' : '#cfe9ff';
        ctx.beginPath();
        ctx.arc(px, py, 1.15, 0, TAU);
        ctx.fill();
      }
    }
  }
  ctx.restore();
}

// ---------------------------------------------------------------------
// Sweep heat shimmer: when the brushes are working hard, the ice in
// front of the stone glistens — a short-lived wet sheen streak that
// follows the sweepers and fades as the stone slows.
// ---------------------------------------------------------------------

export function drawSweepSheen(ctx, t, origin, heading, intensity) {
  if (!origin || intensity <= 0.02) return;
  const len = 34 + intensity * 46;
  const wobble = Math.sin(t * 23) * 2.2;
  ctx.save();
  ctx.translate(origin.px, origin.py);
  ctx.rotate(heading);
  const grad = ctx.createLinearGradient(0, 0, len, 0);
  grad.addColorStop(0, `rgba(186,240,253,${(0.28 * intensity).toFixed(3)})`);
  grad.addColorStop(0.6, `rgba(186,240,253,${(0.12 * intensity).toFixed(3)})`);
  grad.addColorStop(1, 'rgba(186,240,253,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(len / 2, wobble, len / 2, 5.5 + intensity * 3.5, 0, 0, TAU);
  ctx.fill();
  // Sparkle grains inside the sheen.
  ctx.fillStyle = '#ffffff';
  const slot = Math.floor(t * 24);
  for (let i = 0; i < 14; i++) {
    const seed = slot * 331 + i * 19;
    const gx = hash01(seed) * len;
    const gy = (hash01(seed + 3) - 0.5) * 11 + wobble;
    ctx.globalAlpha = intensity * pulse(hash01(seed + 5) + t * 3) * 0.8;
    ctx.beginPath();
    ctx.arc(gx, gy, 0.9, 0, TAU);
    ctx.fill();
  }
  ctx.restore();
}

// ---------------------------------------------------------------------
// Score flash: when the counting stones change, a soft gold wash
// blooms over the house and settles.  Anchored by the caller to the
// moment the count changed; purely decorative.
// ---------------------------------------------------------------------

export function drawScoreFlash(ctx, t, changedAt, centre, radius) {
  if (!centre || changedAt == null) return;
  const age = t - changedAt;
  if (age < 0 || age > 1.4) return;
  const k = age / 1.4;
  const r = radius * (0.7 + k * 0.75);
  ctx.save();
  const grad = ctx.createRadialGradient(
    centre.px, centre.py, 0,
    centre.px, centre.py, r,
  );
  const a = (1 - k) * 0.22;
  grad.addColorStop(0, `rgba(251,191,36,${a.toFixed(3)})`);
  grad.addColorStop(0.7, `rgba(251,191,36,${(a * 0.4).toFixed(3)})`);
  grad.addColorStop(1, 'rgba(251,191,36,0)');
  ctx.fillStyle = grad;
  ctx.beginPath();
  ctx.ellipse(centre.px, centre.py, r, r, 0, 0, TAU);
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------------
// Ambient composition: the one call the renderer makes each frame.
// `state` is read, never written.  `anchors` carries the screen-space
// points the renderer already computed (house centre, live stone), so
// this module stays ignorant of sheet geometry.
// ---------------------------------------------------------------------

export function drawAmbientEffects(ctx, state, anchors) {
  const t = state.t || 0;
  const w = anchors.width;
  const h = anchors.height;
  const running = state.phase === 'slide';
  const decided = state.phase === 'endScore' || state.phase === 'matchOver';

  drawCrowdShimmer(ctx, t, w, h, decided ? 1 : running ? 0.45 : 0.15);
  drawAuroraSparkle(ctx, t, w);
  drawFrostBreath(ctx, t, w, h, running ? 1.5 : 0.8);

  if (anchors.house) {
    drawHouseHalo(ctx, t, anchors.house, anchors.houseRadius || 190,
      running ? 1 : decided ? 0.7 : 0.35);
    if (state.countChangedAt != null) {
      drawScoreFlash(ctx, t, state.countChangedAt, anchors.house,
        anchors.houseRadius || 190);
    }
  }

  if (running && anchors.liveStone) {
    drawIceSpray(ctx, t, anchors.liveStone, anchors.liveVelocity,
      Boolean(state.sweeping));
    if (state.sweeping && anchors.liveVelocity) {
      const heading = Math.atan2(anchors.liveVelocity.vy, anchors.liveVelocity.vx);
      drawSweepSheen(ctx, t, anchors.liveStone, heading,
        clamp01((state.sweepHeat || 0.6)));
    }
  }

  drawSnow(ctx, t, w, h);
  drawVignette(ctx, w, h, running ? 0.5 : 0.32);

  if (decided && anchors.house) {
    const teamKey = state.lastScorer === 0 ? 'aurora'
      : state.lastScorer === 1 ? 'ember' : 'neutral';
    drawCelebration(
      ctx, t,
      state.celebrationAt != null ? state.celebrationAt : t,
      anchors.house, teamKey,
      state.phase === 'matchOver' ? 2 : 1,
    );
  }
}

// Small pure helpers exported for the headless tests: they pin the
// determinism contract (same seed, same value, always in range).
export const __effectsInternals = { hash01, pulse, lerp, clamp01, ribbonY };
