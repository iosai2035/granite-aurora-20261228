// Granite Aurora — curling physics engine.
//
// The model is phenomenological, fitted to published measurements of real
// stones on pebbled ice rather than to a constant-friction arcade slide:
//
//   * Ice friction is speed-dependent, mu(v) ~ a + b/sqrt(v): a stone glides
//     almost freely at delivery weight, then bites harder and harder as it
//     dies, which is why most of a draw's bend happens in its last metres.
//   * The lateral "guidance" force that curls the stone grows as speed falls
//     and saturates with handle rotation, so doubling the turn does not
//     double the curl — it mostly just spins the granite faster.
//   * Sweeping warms and polishes the pebble ahead of the stone: friction
//     drops (the stone runs farther) and guidance weakens (it runs
//     straighter), with late sweeping changing the line the most.
//   * Stone-on-stone contact is an equal-mass impulse with restitution plus
//     Coulomb tangential friction, so spin transfers through a hit and a
//     shooter can roll out after a tap-back instead of dying on contact.
//
// Coordinates are metres on the sheet: x runs from the hack toward the far
// house, y runs across the sheet with 0 on the centre line. Every public
// function is pure with respect to its inputs except stepStones /
// applyBoundaries, which advance the stone objects they are handed (the AI
// always works on clones, so planning never disturbs the live end).

export const SHEET = {
  length: 42.5,          // drawn sheet, hack end to back boards
  halfWidth: 2.375,      // a 4.75 m sheet, centre line to side line
  hackX: 2.0,            // delivery point
  hogX: 32.35,           // far hog line, 6.4 m in front of the tee
  teeX: 38.75,           // centre of the house
  backX: 40.65,          // back line, 1.9 m behind the tee
  houseR: 1.829,         // the 12-foot ring
  rings: [1.829, 1.219, 0.610, 0.152],
  stoneR: 0.146,         // a stone is about 29 cm across
};

export const TEAMS = [
  { id: 0, name: 'Aurora', short: 'AUR', handle: '#19c2d8', handleDark: '#0b7d8f', glow: 'rgba(25,194,216,.55)' },
  { id: 1, name: 'Ember', short: 'EMB', handle: '#f06423', handleDark: '#a53e0e', glow: 'rgba(240,100,35,.55)' },
];

// --- Calibration constants -------------------------------------------------
// Friction law: decel(v) = FRIC_A + FRIC_B / sqrt(v), in m/s^2. The pair is
// fitted so a tee-weight draw released at DRAW_SPEED from the hack dies on
// the button roughly 36.7 m later, and so the stopping distance is a smooth,
// monotone function of release speed (speedForDistance inverts it below).
export const DRAW_SPEED = 2.56;
const FRIC_A = 0.052;
const FRIC_B = 0.046;
// Sweeping can shave at most this fraction off friction at full intensity.
const SWEEP_FRICTION_GAIN = 0.20;

// Lateral guidance: a_curl = CURL_K * tanh(spin / SPIN_SCALE) / (v + CURL_V0)^1.6,
// hard-capped. A normal handle (spin ~1.15 rad/s) curls a draw about 1.05 m,
// almost all of it in the last third of the slide.
const CURL_K = 0.0295;
const CURL_V0 = 0.55;
const CURL_CAP = 0.16;
const SPIN_SCALE = 0.85;
// Sweeping straightens more than it extends: it can kill nearly half the curl.
const SWEEP_CURL_GAIN = 0.48;

export const RESTITUTION = 0.94;  // granite on granite is lively, not elastic
const TANGENTIAL = 0.30;          // Coulomb coefficient at stone contact
const STOP_V = 0.018;             // below this the running band grabs and holds
const SPIN_DECAY = 0.045;         // 1/s exponential bleed of handle rotation

const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));

/** Longitudinal deceleration (m/s^2) at speed v; sweep is 0..1 intensity. */
export function frictionDecel(v, sweep = 0) {
  const base = FRIC_A + FRIC_B / Math.sqrt(Math.max(v, 0.04));
  return base * (1 - SWEEP_FRICTION_GAIN * clamp(sweep, 0, 1));
}

/**
 * Lateral guidance acceleration (m/s^2), signed by the handle direction.
 * spin is the signed rotation in rad/s; the tanh saturation is the whole
 * point — beyond about 1.2 rad/s extra turn buys almost no extra curl.
 */
export function curlAccel(v, spin, sweep = 0) {
  const handle = Math.tanh(spin / SPIN_SCALE);
  const raw = CURL_K * handle / Math.pow(v + CURL_V0, 1.6);
  const capped = clamp(raw, -CURL_CAP, CURL_CAP);
  return capped * (1 - SWEEP_CURL_GAIN * clamp(sweep, 0, 1));
}

// --- Stones ----------------------------------------------------------------

let nextStoneId = 1;

export function makeStone(team, x, y) {
  return {
    id: nextStoneId++,
    team,
    x, y,
    vx: 0, vy: 0,
    angle: Math.random() * Math.PI * 2, // handle orientation, for rendering
    spin: 0,
    inPlay: true,
    delivered: false,
    moving: false,
  };
}

export function cloneStones(stones) {
  return stones.map((s) => ({ ...s }));
}

export function speedOf(s) {
  return Math.hypot(s.vx, s.vy);
}

export function allStopped(stones) {
  return stones.every((s) => !s.inPlay || speedOf(s) === 0);
}

// --- Integration -----------------------------------------------------------

/**
 * Advance one stone through a single substep h: apply friction against the
 * direction of travel, guidance perpendicular to it (toward the handle side),
 * then move. A stone that falls under STOP_V while already creeping is
 * parked exactly, so ends terminate instead of jittering forever.
 */
function integrateStone(s, h, sweep) {
  const v = speedOf(s);
  if (v === 0) { s.moving = false; return; }
  const ux = s.vx / v;
  const uy = s.vy / v;
  const decel = frictionDecel(v, sweep);
  const lat = curlAccel(v, s.spin, sweep);
  s.vx += (-decel * ux - lat * uy) * h;
  s.vy += (-decel * uy + lat * ux) * h;
  const nv = speedOf(s);
  if (nv < STOP_V && v < 0.09) { s.vx = 0; s.vy = 0; }
  s.x += s.vx * h;
  s.y += s.vy * h;
  s.angle += s.spin * h;
  s.spin *= Math.exp(-SPIN_DECAY * h);
  if (Math.abs(s.spin) < 0.02 && nv < 0.05) s.spin = 0;
  s.moving = speedOf(s) > 0;
}

/**
 * Resolve one pair of overlapping stones. Equal masses, so the normal
 * impulse splits evenly; tangential friction is Coulomb-clamped and kicks
 * spin into both stones. Returns a collision event, or null when the pair
 * is merely touching and already separating.
 */
function collidePair(A, B) {
  const dx = B.x - A.x;
  const dy = B.y - A.y;
  const minD = SHEET.stoneR * 2;
  const d2 = dx * dx + dy * dy;
  if (d2 >= minD * minD || d2 === 0) return null;
  const d = Math.sqrt(d2);
  const nx = dx / d;
  const ny = dy / d;
  // Positional separation first, split evenly, so stones never interpenetrate
  // into the next substep and tunnel through each other at takeout weight.
  const push = (minD - d) / 2;
  A.x -= nx * push; A.y -= ny * push;
  B.x += nx * push; B.y += ny * push;

  const rvx = B.vx - A.vx;
  const rvy = B.vy - A.vy;
  const vn = rvx * nx + rvy * ny; // closing speed along the line of centres
  if (vn >= 0) return null;       // already separating: separation was enough

  const jn = -(1 + RESTITUTION) * vn / 2;
  A.vx -= jn * nx; A.vy -= jn * ny;
  B.vx += jn * nx; B.vy += jn * ny;

  // Tangential exchange: a slice of the sideways relative motion, clamped by
  // the normal impulse, with the remainder going into handle rotation.
  const tx = -ny;
  const ty = nx;
  const vt = rvx * tx + rvy * ty;
  const jt = clamp(-vt / 2, -TANGENTIAL * Math.abs(jn), TANGENTIAL * Math.abs(jn));
  A.vx -= jt * tx; A.vy -= jt * ty;
  B.vx += jt * tx; B.vy += jt * ty;
  const spinKick = jt * 2.4;
  A.spin += spinKick;
  B.spin -= spinKick;

  return {
    a: A.id, b: B.id,
    impact: Math.abs(vn),
    x: (A.x + B.x) / 2,
    y: (A.y + B.y) / 2,
  };
}

/**
 * Advance every stone by dt seconds. `sweep` is 0..1 brushing intensity
 * applied only to `sweepStoneId` (the stone being delivered). The step is
 * subdivided to at most 1/240 s so collisions stay stable at any frame rate.
 * Returns collision events [{a, b, impact, x, y}] for sound and sparks.
 */
export function stepStones(stones, dt, sweep = 0, sweepStoneId = -1) {
  const events = [];
  const sub = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / sub;
  for (let i = 0; i < sub; i++) {
    for (const s of stones) {
      if (s.inPlay) integrateStone(s, h, s.id === sweepStoneId ? sweep : 0);
    }
    // At most sixteen stones are ever live, so the exact O(n^2) pair loop is
    // cheaper than any spatial index and cannot miss a contact.
    for (let a = 0; a < stones.length; a++) {
      const A = stones[a];
      if (!A.inPlay) continue;
      for (let b = a + 1; b < stones.length; b++) {
        const B = stones[b];
        if (!B.inPlay) continue;
        const event = collidePair(A, B);
        if (event) events.push(event);
      }
    }
  }
  return events;
}

// --- Rules geometry --------------------------------------------------------

/** Remove stones that have left the playing surface. Returns the removed. */
export function applyBoundaries(stones) {
  const removed = [];
  for (const s of stones) {
    if (!s.inPlay) continue;
    const outSide = Math.abs(s.y) - SHEET.stoneR > SHEET.halfWidth;
    const outBack = s.x - SHEET.stoneR > SHEET.backX;
    const outFront = s.x + SHEET.stoneR < 0;
    if (outSide || outBack || outFront) {
      s.inPlay = false;
      s.vx = 0; s.vy = 0;
      s.moving = false;
      removed.push(s);
    }
  }
  return removed;
}

/**
 * Hog-line rule: a delivered stone must come to rest fully past the far hog
 * line, unless it struck another stone on the way in.
 */
export function hogViolation(stone, struckSomething) {
  if (struckSomething || !stone.inPlay) return false;
  return stone.x - SHEET.stoneR <= SHEET.hogX;
}

export function inHouse(s) {
  return Math.hypot(s.x - SHEET.teeX, s.y) - SHEET.stoneR <= SHEET.houseR;
}

/** Distance from the tee to the stone's edge; 0 when it covers the pin. */
export function distToTee(s) {
  return Math.max(0, Math.hypot(s.x - SHEET.teeX, s.y) - SHEET.stoneR);
}

/** Free-guard zone: between hog and tee lines, outside the house. */
export function inFreeGuardZone(s) {
  return s.inPlay && s.x > SHEET.hogX && s.x < SHEET.teeX && !inHouse(s);
}

export function onCentreLine(s) {
  return Math.abs(s.y) <= SHEET.stoneR;
}

/**
 * Every stone counting in the house, closest to the tee first. This single
 * ranking backs scoring, shot-stone queries and the AI's evaluation, so the
 * three can never disagree about who is shot.
 */
export function houseRanking(stones) {
  return stones
    .filter((s) => s.inPlay && inHouse(s))
    .sort((a, b) => distToTee(a) - distToTee(b));
}

/**
 * Score an end. Only one team scores: one point per stone in the house
 * closer to the tee than the opponent's best. Returns
 * {team, points, counting:[ids]} with team = -1 for a blank end.
 */
export function scoreEnd(stones) {
  const ranked = houseRanking(stones);
  if (!ranked.length) return { team: -1, points: 0, counting: [] };
  const winner = ranked[0].team;
  const counting = [];
  for (const s of ranked) {
    if (s.team !== winner) break;
    counting.push(s.id);
  }
  return { team: winner, points: counting.length, counting };
}

/** Who holds shot stone right now, and by how much daylight. */
export function shotStone(stones) {
  const ranked = houseRanking(stones);
  if (!ranked.length) return { team: -1, stone: null, margin: Infinity };
  const best = ranked[0];
  const opp = ranked.find((s) => s.team !== best.team);
  return {
    team: best.team,
    stone: best,
    margin: opp ? distToTee(opp) - distToTee(best) : Infinity,
  };
}

// --- Whole-shot simulation -------------------------------------------------

/**
 * Simulate a delivery on a clone of `stones` until everything stops.
 * shot = {angle (rad from +x), speed, spin, sweepPlan?: (t, stone) => 0..1}.
 * The hog rule is applied inside the simulation so the player's forecast and
 * the AI's planning both see the truth. Returns
 * {stones, path, struck, seconds, deliveredId, delivered}.
 */
export function simulateShot(stones, team, shot, recordPath = false) {
  const sim = cloneStones(stones);
  const stone = makeStone(team, SHEET.hackX, 0);
  stone.delivered = true;
  stone.vx = Math.cos(shot.angle) * shot.speed;
  stone.vy = Math.sin(shot.angle) * shot.speed;
  stone.spin = shot.spin;
  sim.push(stone);

  const path = recordPath ? [{ x: stone.x, y: stone.y }] : null;
  let struck = false;
  let t = 0;
  const dt = 1 / 120;
  let step = 0;
  while (!allStopped(sim) && t < 90) {
    const sweep = shot.sweepPlan ? shot.sweepPlan(t, stone) : 0;
    const events = stepStones(sim, dt, sweep, stone.id);
    if (!struck && events.some((e) => e.a === stone.id || e.b === stone.id)) {
      struck = true;
    }
    applyBoundaries(sim);
    t += dt;
    step++;
    if (recordPath && step % 6 === 0) path.push({ x: stone.x, y: stone.y });
  }
  if (recordPath) path.push({ x: stone.x, y: stone.y });
  if (hogViolation(stone, struck)) stone.inPlay = false;
  return { stones: sim, path, struck, seconds: t, deliveredId: stone.id, delivered: stone };
}

// speedForDistance is called for every AI candidate and every aim preview,
// and its bisection integrates the friction law thousands of times. The
// answer depends only on the distance, so memoise it on a centimetre grid:
// candidates that target the same spot then cost one lookup, not one solve.
const speedCache = new Map();

/** Release speed for a stone to stop `dist` metres from the hack. */
export function speedForDistance(dist) {
  const key = Math.round(dist * 100);
  const cached = speedCache.get(key);
  if (cached !== undefined) return cached;
  // Invert the friction law numerically; stopping distance is monotone in
  // release speed, so bisection converges to the exact weight.
  let lo = 0.5;
  let hi = 7;
  for (let i = 0; i < 42; i++) {
    const mid = (lo + hi) / 2;
    let v = mid;
    let d = 0;
    const dt = 1 / 240;
    while (v > STOP_V && d < dist + 4) {
      v = Math.max(0, v - frictionDecel(v) * dt);
      d += v * dt;
    }
    if (d < dist) lo = mid; else hi = mid;
  }
  const speed = (lo + hi) / 2;
  if (speedCache.size > 512) speedCache.clear(); // bound memory on long matches
  speedCache.set(key, speed);
  return speed;
}
