// Granite Aurora — curling physics.
// A phenomenological model calibrated to published measurements, not a constant-
// friction arcade slide:
//   * ice friction rises as the stone slows, mu(v) ~ a + b/sqrt(v), so a draw
//     holds its line early and does most of its bending late;
//   * lateral "guidance" acceleration grows at low speed and saturates with
//     spin rate (doubling the handle does not double the curl);
//   * sweeping lowers friction AND weakens guidance, so a swept stone runs
//     farther and straighter — late sweeping changes the line most;
//   * collisions are equal-mass impulses with restitution and tangential
//     friction, so spin transfers and a shooter can roll after a tap-back.
// Coordinates are metres: x runs hack -> far house, y is across the sheet.

export const SHEET = {
  length: 42.5,          // drawn sheet, hack end to back boards
  halfWidth: 2.375,      // 4.75 m sheet
  hackX: 2.0,            // delivery point
  hogX: 32.35,           // far hog line (6.4 m in front of the tee)
  teeX: 38.75,           // centre of the house
  backX: 40.65,          // back line, 1.9 m behind the tee
  houseR: 1.829,         // 12-foot ring
  rings: [1.829, 1.219, 0.610, 0.152],
  stoneR: 0.146,
};

export const TEAMS = [
  { id: 0, name: 'Aurora', short: 'AUR', handle: '#19c2d8', handleDark: '#0b7d8f', glow: 'rgba(25,194,216,.55)' },
  { id: 1, name: 'Ember', short: 'EMB', handle: '#f06423', handleDark: '#a53e0e', glow: 'rgba(240,100,35,.55)' },
];

const G = 9.81;
// Friction law: decel(v) = A + B/sqrt(v). Calibrated so a tee-weight draw
// (v0 = DRAW_SPEED at the hack) stops on the button after ~36.7 m.
export const DRAW_SPEED = 2.56;
const FRIC_A = 0.052;
const FRIC_B = 0.046;
// Lateral guidance: a_curl = CURL_K * spinFactor / (v + CURL_V0)^1.6, capped.
// A normal draw curls ~1.05 m, almost all of it in the last third.
const CURL_K = 0.0295;
const CURL_V0 = 0.55;
const CURL_CAP = 0.16;
export const RESTITUTION = 0.94;
const TANGENTIAL = 0.30;   // Coulomb coefficient at stone contact
const STOP_V = 0.018;

export function frictionDecel(v, sweep = 0) {
  const base = FRIC_A + FRIC_B / Math.sqrt(Math.max(v, 0.04));
  return base * (1 - 0.20 * sweep);
}

export function curlAccel(v, spin, sweep = 0) {
  // spin: signed handle rotation, rad/s. Saturates: |spin| beyond ~1.2 adds little.
  const sat = Math.tanh(spin / 0.85);
  const raw = CURL_K * sat / Math.pow(v + CURL_V0, 1.6);
  const capped = Math.max(-CURL_CAP, Math.min(CURL_CAP, raw));
  return capped * (1 - 0.48 * sweep);
}

let nextStoneId = 1;
export function makeStone(team, x, y) {
  return {
    id: nextStoneId++, team, x, y, vx: 0, vy: 0,
    angle: Math.random() * Math.PI * 2, spin: 0,
    inPlay: true, delivered: false, moving: false,
  };
}

export function cloneStones(stones) {
  return stones.map((s) => ({ ...s }));
}

export function speedOf(s) { return Math.hypot(s.vx, s.vy); }

/**
 * Advance every stone by dt seconds. `sweep` is 0..1 brushing intensity applied
 * to `sweepStoneId` (the delivered stone). Returns collision events
 * [{a, b, impact}] so the caller can play sound / sparks.
 */
export function stepStones(stones, dt, sweep = 0, sweepStoneId = -1) {
  const events = [];
  const sub = Math.max(1, Math.ceil(dt / (1 / 240)));
  const h = dt / sub;
  for (let i = 0; i < sub; i++) {
    for (const s of stones) {
      if (!s.inPlay) continue;
      const v = speedOf(s);
      if (v > 0) {
        const sw = s.id === sweepStoneId ? sweep : 0;
        const decel = frictionDecel(v, sw);
        const ux = s.vx / v, uy = s.vy / v;
        // Guidance acts perpendicular to travel, in the handle's direction.
        const lat = curlAccel(v, s.spin, sw);
        s.vx += (-decel * ux - lat * uy) * h;
        s.vy += (-decel * uy + lat * ux) * h;
        const nv = speedOf(s);
        if (nv < STOP_V && v < 0.09) { s.vx = 0; s.vy = 0; }
        s.x += s.vx * h;
        s.y += s.vy * h;
        s.angle += s.spin * h;
        // Spin bleeds off slowly through the running band.
        s.spin *= Math.exp(-0.045 * h);
        if (Math.abs(s.spin) < 0.02 && nv < 0.05) s.spin = 0;
      }
      s.moving = speedOf(s) > 0;
    }
    // Pairwise collisions (at most 16 stones: O(n^2) is exact and cheap).
    for (let a = 0; a < stones.length; a++) {
      const A = stones[a];
      if (!A.inPlay) continue;
      for (let b = a + 1; b < stones.length; b++) {
        const B = stones[b];
        if (!B.inPlay) continue;
        const dx = B.x - A.x, dy = B.y - A.y;
        const minD = SHEET.stoneR * 2;
        const d2 = dx * dx + dy * dy;
        if (d2 >= minD * minD || d2 === 0) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d, ny = dy / d;
        // Separate the overlap evenly (equal masses).
        const push = (minD - d) / 2;
        A.x -= nx * push; A.y -= ny * push;
        B.x += nx * push; B.y += ny * push;
        const rvx = B.vx - A.vx, rvy = B.vy - A.vy;
        const vn = rvx * nx + rvy * ny;
        if (vn >= 0) continue;
        const jn = -(1 + RESTITUTION) * vn / 2;
        A.vx -= jn * nx; A.vy -= jn * ny;
        B.vx += jn * nx; B.vy += jn * ny;
        // Tangential friction: exchanges a slice of sideways motion and spin.
        const tx = -ny, ty = nx;
        const vt = rvx * tx + rvy * ty;
        const jt = Math.max(-TANGENTIAL * Math.abs(jn), Math.min(TANGENTIAL * Math.abs(jn), -vt / 2));
        A.vx -= jt * tx; A.vy -= jt * ty;
        B.vx += jt * tx; B.vy += jt * ty;
        const spinKick = jt * 2.4;
        A.spin += spinKick; B.spin -= spinKick;
        events.push({ a: A.id, b: B.id, impact: Math.abs(vn), x: (A.x + B.x) / 2, y: (A.y + B.y) / 2 });
      }
    }
  }
  return events;
}

export function allStopped(stones) {
  return stones.every((s) => !s.inPlay || speedOf(s) === 0);
}

/** Remove stones that have left the playing surface. Returns removed stones. */
export function applyBoundaries(stones) {
  const removed = [];
  for (const s of stones) {
    if (!s.inPlay) continue;
    const outSide = Math.abs(s.y) - SHEET.stoneR > SHEET.halfWidth;
    const outBack = s.x - SHEET.stoneR > SHEET.backX;
    const outFront = s.x + SHEET.stoneR < 0;
    if (outSide || outBack || outFront) {
      s.inPlay = false; s.vx = 0; s.vy = 0; s.moving = false;
      removed.push(s);
    }
  }
  return removed;
}

/**
 * Hog-line rule for the delivered stone: it must come to rest fully past the
 * far hog line, unless it struck another stone on the way.
 */
export function hogViolation(stone, struckSomething) {
  if (struckSomething || !stone.inPlay) return false;
  return stone.x - SHEET.stoneR <= SHEET.hogX;
}

export function inHouse(s) {
  return Math.hypot(s.x - SHEET.teeX, s.y) - SHEET.stoneR <= SHEET.houseR;
}

export function distToTee(s) {
  return Math.max(0, Math.hypot(s.x - SHEET.teeX, s.y) - SHEET.stoneR);
}

/** Free-guard-zone test: between hog and tee lines, outside the house. */
export function inFreeGuardZone(s) {
  return s.inPlay && s.x > SHEET.hogX && s.x < SHEET.teeX && !inHouse(s);
}

export function onCentreLine(s) {
  return Math.abs(s.y) <= SHEET.stoneR;
}

/**
 * Score an end. Only one team scores: one point per stone in the house closer
 * to the tee than the opponent's best. Returns {team, points, counting:[ids]}
 * with team = -1 for a blank end.
 */
export function scoreEnd(stones) {
  const ranked = stones
    .filter((s) => s.inPlay && inHouse(s))
    .sort((a, b) => distToTee(a) - distToTee(b));
  if (!ranked.length) return { team: -1, points: 0, counting: [] };
  const winner = ranked[0].team;
  const counting = [];
  for (const s of ranked) {
    if (s.team !== winner) break;
    counting.push(s.id);
  }
  return { team: winner, points: counting.length, counting };
}

/** Who holds shot stone right now, and by how much. */
export function shotStone(stones) {
  const ranked = stones
    .filter((s) => s.inPlay && inHouse(s))
    .sort((a, b) => distToTee(a) - distToTee(b));
  if (!ranked.length) return { team: -1, stone: null, margin: Infinity };
  const best = ranked[0];
  const opp = ranked.find((s) => s.team !== best.team);
  return { team: best.team, stone: best, margin: opp ? distToTee(opp) - distToTee(best) : Infinity };
}

/**
 * Simulate a delivery on a clone of `stones` until everything stops.
 * shot = {angle (rad from +x), speed, spin, sweepPlan?: (t, stone)=>0..1}
 * Returns {stones, path:[{x,y}], struck, seconds, deliveredId}.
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
  while (!allStopped(sim) && t < 90) {
    const sweep = shot.sweepPlan ? shot.sweepPlan(t, stone) : 0;
    const events = stepStones(sim, dt, sweep, stone.id);
    if (events.some((e) => e.a === stone.id || e.b === stone.id)) struck = true;
    applyBoundaries(sim);
    t += dt;
    if (recordPath && Math.round(t / dt) % 6 === 0) path.push({ x: stone.x, y: stone.y });
  }
  if (recordPath) path.push({ x: stone.x, y: stone.y });
  // Hog rule inside the simulation so forecasts and the AI see the truth.
  if (hogViolation(stone, struck)) { stone.inPlay = false; }
  return { stones: sim, path, struck, seconds: t, deliveredId: stone.id, delivered: stone };
}

/** Speed needed, roughly, for a stone to stop at distance `dist` from the hack. */
export function speedForDistance(dist) {
  // Invert the friction law numerically (monotone, so bisection is exact).
  let lo = 0.5, hi = 7;
  for (let i = 0; i < 42; i++) {
    const mid = (lo + hi) / 2;
    let v = mid, d = 0;
    const dt = 1 / 240;
    while (v > STOP_V && d < dist + 4) {
      v -= frictionDecel(v) * dt;
      if (v < 0) v = 0;
      d += v * dt;
    }
    if (d < dist) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
