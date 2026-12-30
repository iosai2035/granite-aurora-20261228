// Granite Aurora — the opposing skip.
// The AI does not pick from canned animations: it generates candidate shots
// (draws, guards, freezes, takeouts, peels, raises), simulates each one with
// the exact physics the player faces, and scores the resulting position the
// way a skip reads an end — counting stones first, then guard cover, then
// hammer context (protect a steal, chase two with hammer, blank late).
// Difficulty is execution error added to the chosen shot, never a dumber plan
// at the top level, so the championship skip genuinely out-thinks you.

import {
  SHEET, simulateShot, scoreEnd, shotStone, inHouse, distToTee,
  inFreeGuardZone, speedForDistance,
} from './physics.js';

export const DIFFICULTY = {
  club: { label: 'Club', angleErr: 0.0038, speedErr: 0.045, planNoise: 0.55 },
  provincial: { label: 'Provincial', angleErr: 0.0021, speedErr: 0.026, planNoise: 0.22 },
  championship: { label: 'Championship', angleErr: 0.0011, speedErr: 0.014, planNoise: 0.05 },
};

const SPIN = 1.15; // a normal handle, rad/s

/**
 * Value of a position for `team`. Positive is good for team.
 * ctx: {stonesLeft (per team, after this shot), hammerTeam, end, totalEnds,
 *       scoreDiff (team - opp in the match)}
 */
export function evaluate(stones, team, ctx) {
  const opp = 1 - team;
  const score = scoreEnd(stones);
  let value = 0;
  if (score.team === team) value += 2.1 * score.points;
  else if (score.team === opp) value -= 2.1 * score.points;

  const shot = shotStone(stones);
  // Second shot and buried stones matter beyond the raw count.
  const ranked = stones.filter((s) => s.inPlay && inHouse(s))
    .sort((a, b) => distToTee(a) - distToTee(b));
  ranked.forEach((s, i) => {
    const w = [0.85, 0.5, 0.32, 0.2][i] ?? 0.1;
    value += (s.team === team ? w : -w) * (1 - Math.min(1, distToTee(s) / SHEET.houseR) * 0.45);
  });
  if (shot.team === team && shot.margin > 0.45) value += 0.35; // buried / frozen out

  // Guards: centre guards protect shot stone; corner guards build a deuce.
  // Their value decays once the free-guard window closes and they can be peeled.
  for (const s of stones) {
    if (!s.inPlay || !inFreeGuardZone(s)) continue;
    const centre = 1 - Math.min(1, Math.abs(s.y) / 1.6);
    const depth = 1 - Math.min(1, (SHEET.teeX - s.x) / 6.4);
    let g = (0.16 + 0.30 * centre + 0.18 * depth) * ((ctx.shotNumber ?? 0) < 5 ? 1 : 0.72);
    // A guard in front of our shot stone is worth much more.
    if (shot.stone && shot.team === s.team && Math.abs(s.y - shot.stone.y) < 0.42 && s.x < shot.stone.x) g += 0.55;
    value += s.team === team ? g : -g;
  }

  // Stones sitting in the open in front of the house are takeout bait.
  for (const s of stones) {
    if (!s.inPlay || inHouse(s) || inFreeGuardZone(s)) continue;
    if (s.x > SHEET.hogX) value += s.team === team ? 0.05 : -0.05;
  }

  // Hammer context: with hammer, one point is a failure late; without it,
  // holding the opponent to one (or stealing) is the whole job.
  const late = ctx.end >= ctx.totalEnds - 1;
  if (ctx.stonesLeft === 0) {
    if (ctx.hammerTeam === team && score.team === team && score.points === 1 && late) value -= 0.7;
    if (ctx.hammerTeam !== team && score.team === team) value += 0.8; // the steal
    if (score.team === -1 && ctx.hammerTeam === team) value += late ? 0.25 : 0.05; // blank keeps hammer
  }
  // Protect a lead late: prefer clean, empty houses.
  if (late && ctx.scoreDiff > 0 && ranked.length <= 1) value += 0.3;
  return value;
}

function aimAngle(targetY, targetX, spinSign, speed) {
  // The stone curls toward its handle, so the broom sits on the other side.
  // Curl shrinks with weight: a takeout barely bends, a draw bends ~1 m.
  const curl = Math.min(1.15, 5.8 / (speed * speed)) * spinSign;
  const broomY = targetY - curl;
  return Math.atan2(broomY, targetX - SHEET.hackX);
}

function candidateShots(stones, team, ctx) {
  const opp = 1 - team;
  const out = [];
  const add = (kind, tx, ty, speedMul, label) => {
    for (const sign of [1, -1]) {
      const dist = Math.hypot(tx - SHEET.hackX, ty);
      const speed = speedForDistance(dist) * speedMul;
      out.push({
        kind, label, spin: sign * SPIN,
        angle: aimAngle(ty, tx, sign, speed), speed,
        target: { x: tx, y: ty },
      });
    }
  };

  const shot = shotStone(stones);
  const oppStones = stones.filter((s) => s.inPlay && s.team === opp);
  const myStones = stones.filter((s) => s.inPlay && s.team === team);
  const guards = stones.filter((s) => s.inPlay && inFreeGuardZone(s));

  // Draws: button, top of the four-foot, behind cover, around a guard.
  add('draw', SHEET.teeX, 0, 1.0, 'Draw to the button');
  add('draw', SHEET.teeX - 0.55, 0.35, 1.0, 'Draw top four-foot');
  add('draw', SHEET.teeX - 0.55, -0.35, 1.0, 'Draw top four-foot');
  add('draw', SHEET.teeX + 0.45, 0.55, 1.01, 'Draw back house');
  add('draw', SHEET.teeX + 0.45, -0.55, 1.01, 'Draw back house');
  for (const g of guards) {
    add('draw', g.x + 1.15, g.y, 1.0, 'Draw behind the guard');
    add('draw', SHEET.teeX - 0.2, g.y * 0.8, 1.0, 'Draw around the guard');
  }
  // Guards: centre (protect / set up a steal) and corner (build two).
  add('guard', SHEET.hogX + 2.6, 0, 1.0, 'Centre guard');
  add('guard', SHEET.hogX + 3.6, 0.15, 1.0, 'Centre guard');
  add('guard', SHEET.hogX + 3.1, 1.15, 1.0, 'Corner guard');
  add('guard', SHEET.hogX + 3.1, -1.15, 1.0, 'Corner guard');
  // Takeouts and peels on anything of theirs that matters.
  for (const s of oppStones) {
    if (s.x < SHEET.hogX) continue;
    const weight = inHouse(s) ? 1.16 : 1.22;
    add('takeout', s.x, s.y, weight, inHouse(s) ? 'Takeout' : 'Peel the guard');
    add('takeout', s.x, s.y, weight * 1.05, 'Hit and roll');
    // Freeze: stop touching their shot stone.
    if (shot.stone && s.id === shot.stone.id) {
      add('freeze', s.x - SHEET.stoneR * 2 + 0.03, s.y, 1.0, 'Freeze to shot stone');
    }
  }
  // Raise one of ours into the house / onto shot stone.
  for (const s of myStones) {
    if (s.x > SHEET.hogX && !inHouse(s)) add('raise', s.x, s.y, 1.10, 'Raise our stone in');
  }
  // Late with hammer and nothing to gain: clear the house and blank.
  if (ctx.hammerTeam === team && ctx.stonesLeft <= 1) {
    for (const s of oppStones) if (inHouse(s)) add('takeout', s.x, s.y, 1.30, 'Clear it out — blank the end');
  }
  return out;
}

/**
 * Choose the AI's shot. Returns {angle, speed, spin, kind, label, value,
 * sweepNeed} where sweepNeed 0..1 says how hard the sweepers should work
 * (set when the planned stone finishes a touch short of its target).
 */
export function chooseShot(stones, team, ctx, difficulty = 'provincial', rng = Math.random) {
  const diff = DIFFICULTY[difficulty] ?? DIFFICULTY.provincial;
  const candidates = candidateShots(stones, team, ctx);
  let best = null;
  for (const c of candidates) {
    const sim = simulateShot(stones, team, c);
    // Respect the free-guard rule in planning: a shot that would be restored
    // is worthless, so score it as the position before the shot minus a stone.
    let value = evaluate(sim.stones, team, ctx);
    if (ctx.shotNumber < 5 && violatesFreeGuard(stones, sim.stones, team)) {
      value = evaluate(stones, team, ctx) - 1.4;
    }
    value += (rng() - 0.5) * diff.planNoise;
    if (!best || value > best.value) best = { ...c, value, sim };
  }
  // Execution error: the plan is championship, the arm is human.
  const gauss = () => (rng() + rng() + rng() - 1.5) / 1.5;
  best.angle += gauss() * diff.angleErr;
  best.speed *= 1 + gauss() * diff.speedErr;
  // Sweepers judge weight: if the delivered stone stops short of the rings on
  // a draw, they will be on it hard; on a takeout they mostly watch.
  const d = best.sim.delivered;
  best.sweepNeed = best.kind === 'draw' || best.kind === 'guard' || best.kind === 'freeze'
    ? Math.max(0, Math.min(1, (best.target.x - d.x) / 1.4 + 0.35))
    : 0.15;
  delete best.sim;
  return best;
}

/** Would this result break the free-guard / no-tick rule? (first five stones) */
export function violatesFreeGuard(before, after, team) {
  const opp = 1 - team;
  for (const b of before) {
    if (!b.inPlay || b.team !== opp || !inFreeGuardZone(b)) continue;
    const a = after.find((s) => s.id === b.id);
    if (!a || !a.inPlay) return true;
    if (Math.abs(b.y) <= SHEET.stoneR && Math.abs(a.y) > SHEET.stoneR && inFreeGuardZone(a)) return true;
  }
  return false;
}

/** A short skip's call for the commentary line. */
export function skipCall(shot, teamName) {
  const calls = {
    draw: ['“Draw weight, right to the broom.”', '“Nice and quiet — draw it in.”', '“Top of the house, please.”'],
    guard: ['“Guard the centre, keep it clean.”', '“Corner guard — we build from here.”'],
    takeout: ['“Peel it. Hit it hard.”', '“Takeout weight — no roll.”', '“Clear the house.”'],
    freeze: ['“Freeze right onto it.”', '“Tap it and sit.”'],
    raise: ['“Raise ours in — gentle.”'],
  };
  const list = calls[shot.kind] ?? calls.draw;
  return `${teamName} skip: ${list[Math.floor(Math.random() * list.length)]}`;
}
