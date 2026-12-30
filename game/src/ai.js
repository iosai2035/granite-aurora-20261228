// Granite Aurora — the opposing skip.
//
// The AI never picks from canned animations. For every delivery it builds a
// menu of candidate shots a real skip would consider — draws to the button
// and the top of the four-foot, centre and corner guards, freezes, takeouts,
// peels, raises, and the late blank — simulates each one with the exact
// physics the player faces, and scores the resulting position the way a skip
// reads an end: counting stones first, then second shot and buried stones,
// then guard cover, then the hammer context (protect a steal, chase two with
// hammer, blank late rather than take one).
//
// Difficulty is execution error applied to the chosen shot, plus a little
// planning noise at the lower levels — never a deliberately dumber plan at
// championship level, so the top skip genuinely out-thinks you and the only
// thing beating it is your own shot-making.

import {
  SHEET, simulateShot, scoreEnd, shotStone, inHouse, distToTee,
  inFreeGuardZone, speedForDistance, houseRanking,
} from './physics.js';

export const DIFFICULTY = {
  club: { label: 'Club', angleErr: 0.0038, speedErr: 0.045, planNoise: 0.55 },
  provincial: { label: 'Provincial', angleErr: 0.0021, speedErr: 0.026, planNoise: 0.22 },
  championship: { label: 'Championship', angleErr: 0.0011, speedErr: 0.014, planNoise: 0.05 },
};

const SPIN = 1.15; // a normal handle, rad/s — both turns are always offered

// --- Position evaluation ---------------------------------------------------
// ctx: {stonesLeft (per team, after this shot), hammerTeam, end, totalEnds,
//       scoreDiff (team - opp in the match), shotNumber}

/** Counting stones and the quality of the stones behind shot. */
function houseValue(stones, team) {
  const opp = 1 - team;
  const score = scoreEnd(stones);
  let value = 0;
  if (score.team === team) value += 2.1 * score.points;
  else if (score.team === opp) value -= 2.1 * score.points;

  // Second and third shot matter beyond the raw count: they are what a
  // takeout has to beat, and what turns one point into two.
  const weights = [0.85, 0.5, 0.32, 0.2];
  houseRanking(stones).forEach((s, i) => {
    const w = weights[i] ?? 0.1;
    const closeness = 1 - Math.min(1, distToTee(s) / SHEET.houseR) * 0.45;
    value += (s.team === team ? w : -w) * closeness;
  });

  // A shot stone with daylight behind it is buried: hard to remove cleanly.
  const shot = shotStone(stones);
  if (shot.team === team && shot.margin > 0.45) value += 0.35;
  if (shot.team === opp && shot.margin > 0.45) value -= 0.35;
  return value;
}

/** Guards: centre guards protect shot stone, corner guards build a deuce. */
function guardValue(stones, team, ctx) {
  const shot = shotStone(stones);
  // Guard value decays once the free-guard window closes and they can be
  // peeled without consequence.
  const windowFactor = (ctx.shotNumber ?? 0) < 5 ? 1 : 0.72;
  let value = 0;
  for (const s of stones) {
    if (!s.inPlay || !inFreeGuardZone(s)) continue;
    const centre = 1 - Math.min(1, Math.abs(s.y) / 1.6);
    const depth = 1 - Math.min(1, (SHEET.teeX - s.x) / 6.4);
    let g = (0.16 + 0.30 * centre + 0.18 * depth) * windowFactor;
    // A guard parked directly in front of its own shot stone is worth far
    // more than the same stone guarding empty ice.
    if (shot.stone && shot.team === s.team && s.x < shot.stone.x
        && Math.abs(s.y - shot.stone.y) < 0.42) {
      g += 0.55;
    }
    value += s.team === team ? g : -g;
  }
  return value;
}

/** Hammer context and end-game scoreboard pressure. */
function contextValue(stones, team, ctx) {
  const score = scoreEnd(stones);
  const late = ctx.end >= ctx.totalEnds - 1;
  let value = 0;
  if (ctx.stonesLeft === 0) {
    // With hammer late, taking one is a failure: blanking keeps the hammer
    // and the deuce chance alive, so a lone point is priced down.
    if (ctx.hammerTeam === team && score.team === team && score.points === 1 && late) value -= 0.7;
    // Without hammer, any score is a steal and worth more than its points.
    if (ctx.hammerTeam !== team && score.team === team) value += 0.8;
    if (score.team === -1 && ctx.hammerTeam === team) value += late ? 0.25 : 0.05;
  }
  // Protecting a lead late: a clean, empty house is a good house.
  if (late && ctx.scoreDiff > 0 && houseRanking(stones).length <= 1) value += 0.3;
  // Chasing late without hammer, a crowded house is the only path back.
  if (late && ctx.scoreDiff < 0 && ctx.hammerTeam !== team
      && houseRanking(stones).length >= 3) value += 0.2;
  return value;
}

/** Value of a position for `team`. Positive is good for team. */
export function evaluate(stones, team, ctx) {
  let value = houseValue(stones, team)
    + guardValue(stones, team, ctx)
    + contextValue(stones, team, ctx);
  // Stones sitting in the open short of the house are takeout bait: a small
  // liability for their owner, a small asset for the other skip.
  for (const s of stones) {
    if (!s.inPlay || inHouse(s) || inFreeGuardZone(s)) continue;
    if (s.x > SHEET.hogX) value += s.team === team ? 0.05 : -0.05;
  }
  return value;
}

// --- Candidate generation --------------------------------------------------

function aimAngle(targetY, targetX, spinSign, speed) {
  // The stone curls toward its handle, so the broom sits on the other side
  // of the target. Curl shrinks with weight: a takeout barely bends, a draw
  // bends about a metre, and the aim point has to know the difference.
  const curl = Math.min(1.15, 5.8 / (speed * speed)) * spinSign;
  const broomY = targetY - curl;
  return Math.atan2(broomY, targetX - SHEET.hackX);
}

function candidateShots(stones, team, ctx) {
  const opp = 1 - team;
  const out = [];
  const seen = new Set();
  // Every target is offered with both turns. Near-identical candidates (two
  // guards a few centimetres apart generate the same draw) are deduplicated
  // on a coarse grid so simulation time goes on distinct ideas, not repeats.
  const add = (kind, tx, ty, speedMul, label) => {
    for (const sign of [1, -1]) {
      const key = [kind, Math.round(tx * 4), Math.round(ty * 4),
        Math.round(speedMul * 20), sign].join(':');
      if (seen.has(key)) continue;
      seen.add(key);
      const dist = Math.hypot(tx - SHEET.hackX, ty);
      const speed = speedForDistance(dist) * speedMul;
      out.push({
        kind, label,
        spin: sign * SPIN,
        angle: aimAngle(ty, tx, sign, speed),
        speed,
        target: { x: tx, y: ty },
      });
    }
  };

  const shot = shotStone(stones);
  const oppStones = stones.filter((s) => s.inPlay && s.team === opp);
  const myStones = stones.filter((s) => s.inPlay && s.team === team);
  const guards = stones.filter((s) => s.inPlay && inFreeGuardZone(s));

  // Draws: button, top of the four-foot both sides, back house, and the
  // bite of the house when the front is already crowded.
  add('draw', SHEET.teeX, 0, 1.0, 'Draw to the button');
  add('draw', SHEET.teeX - 0.55, 0.35, 1.0, 'Draw top four-foot');
  add('draw', SHEET.teeX - 0.55, -0.35, 1.0, 'Draw top four-foot');
  add('draw', SHEET.teeX + 0.45, 0.55, 1.01, 'Draw back house');
  add('draw', SHEET.teeX + 0.45, -0.55, 1.01, 'Draw back house');
  add('draw', SHEET.teeX - 1.15, 0, 1.0, 'Draw to the bite');
  // Using the guards that are already out there: behind them, or around.
  for (const g of guards) {
    add('draw', g.x + 1.15, g.y, 1.0, 'Draw behind the guard');
    add('draw', SHEET.teeX - 0.2, g.y * 0.8, 1.0, 'Draw around the guard');
  }
  // Guards of our own: centre to protect or set up a steal, corner to build
  // the deuce, and a tight centre guard when shot stone needs a roof.
  add('guard', SHEET.hogX + 2.6, 0, 1.0, 'Centre guard');
  add('guard', SHEET.hogX + 3.6, 0.15, 1.0, 'Centre guard');
  add('guard', SHEET.hogX + 3.1, 1.15, 1.0, 'Corner guard');
  add('guard', SHEET.hogX + 3.1, -1.15, 1.0, 'Corner guard');
  if (shot.stone && shot.team === team) {
    add('guard', shot.stone.x - 1.6, shot.stone.y, 1.0, 'Guard our shot stone');
  }
  // Hits on anything of theirs that matters: takeout weight in the house,
  // peel weight on guards, a heavier hit-and-roll, and the freeze onto shot.
  for (const s of oppStones) {
    if (s.x < SHEET.hogX) continue;
    const weight = inHouse(s) ? 1.16 : 1.22;
    add('takeout', s.x, s.y, weight, inHouse(s) ? 'Takeout' : 'Peel the guard');
    add('takeout', s.x, s.y, weight * 1.05, 'Hit and roll');
    if (shot.stone && s.id === shot.stone.id) {
      add('freeze', s.x - SHEET.stoneR * 2 + 0.03, s.y, 1.0, 'Freeze to shot stone');
    }
  }
  // Raise one of ours that stopped short into the house or onto shot stone.
  for (const s of myStones) {
    if (s.x > SHEET.hogX && !inHouse(s)) add('raise', s.x, s.y, 1.10, 'Raise our stone in');
  }
  // Last stone with hammer and nothing to gain: clear the house and blank.
  if (ctx.hammerTeam === team && ctx.stonesLeft <= 1) {
    for (const s of oppStones) {
      if (inHouse(s)) add('takeout', s.x, s.y, 1.30, 'Clear it out — blank the end');
    }
  }
  return out;
}

// --- Choosing --------------------------------------------------------------

/**
 * Choose the AI's shot. Returns {angle, speed, spin, kind, label, value,
 * sweepNeed} where sweepNeed 0..1 says how hard the sweepers should work —
 * set from how far short of its target the planned stone finished, so the
 * sweeping you see is the sweeping the plan actually asked for.
 */
export function chooseShot(stones, team, ctx, difficulty = 'provincial', rng = Math.random) {
  const diff = DIFFICULTY[difficulty] ?? DIFFICULTY.provincial;
  const before = evaluate(stones, team, ctx);
  let best = null;
  for (const candidate of candidateShots(stones, team, ctx)) {
    const sim = simulateShot(stones, team, candidate);
    let value = evaluate(sim.stones, team, ctx);
    // A shot that breaks the free-guard rule gets restored by the officials:
    // in planning terms it is the position before the shot, minus a stone.
    if (ctx.shotNumber < 5 && violatesFreeGuard(stones, sim.stones, team)) {
      value = before - 1.4;
    }
    value += (rng() - 0.5) * diff.planNoise;
    if (!best || value > best.value) best = { ...candidate, value, sim };
  }

  // Execution error: the plan is championship, the arm is human. A three-
  // uniform average gives a bell-shaped miss without a Box-Muller transform.
  const gauss = () => (rng() + rng() + rng() - 1.5) / 1.5;
  best.angle += gauss() * diff.angleErr;
  best.speed *= 1 + gauss() * diff.speedErr;

  const delivered = best.sim.delivered;
  const weightShot = best.kind === 'draw' || best.kind === 'guard' || best.kind === 'freeze';
  best.sweepNeed = weightShot
    ? Math.max(0, Math.min(1, (best.target.x - delivered.x) / 1.4 + 0.35))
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
    if (!a || !a.inPlay) return true; // removed outright
    // No-tick: a centre guard may not be nudged off the centre line while
    // it stays in the zone.
    if (Math.abs(b.y) <= SHEET.stoneR && Math.abs(a.y) > SHEET.stoneR
        && inFreeGuardZone(a)) return true;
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
