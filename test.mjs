// Granite Aurora — headless tests for the exact modules the browser loads.
// Run: node test.mjs
// Exits non-zero on the first failed invariant. The suite pins the physics
// calibration (draw weight, curl, sweeping), the rules geometry (hog line,
// free guards, scoring), and the AI's legality, so a tuning change that
// breaks the game fails here before it ever reaches a player.
import assert from 'node:assert';
import {
  SHEET, makeStone, simulateShot, scoreEnd, shotStone, houseRanking,
  speedForDistance, DRAW_SPEED, inFreeGuardZone, inHouse, distToTee,
  frictionDecel, curlAccel, applyBoundaries, stepStones, allStopped,
} from './game/src/physics.js';
import { chooseShot, evaluate, violatesFreeGuard } from './game/src/ai.js';
import { W, H, mapPoint, unmapPoint, sheetY, halfWidthPx, stoneRadiusPx } from './game/src/render.js';

let passed = 0;
const started = performance.now();
const check = (name, fn) => {
  fn();
  passed++;
  console.log(`ok ${passed} - ${name}`);
};
// A stone already delivered and at rest at (x, y).
const at = (team, x, y) => {
  const s = makeStone(team, x, y);
  s.delivered = true;
  return s;
};
// Deterministic rng so AI tests are reproducible run to run.
const seededRng = (seed) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};
const teeWeight = () => speedForDistance(SHEET.teeX - SHEET.hackX);

// --- Calibration -----------------------------------------------------------

check('tee-weight draw stops on the button', () => {
  const sim = simulateShot([], 0, { angle: 0, speed: teeWeight(), spin: 0 });
  assert.ok(Math.abs(sim.delivered.x - SHEET.teeX) < 0.35,
    `stopped at ${sim.delivered.x}`);
  assert.ok(sim.delivered.inPlay);
  assert.ok(Math.abs(sim.delivered.y) < 0.05, 'no handle, no curl');
});

check('draw curls ~1 m, in the handle direction, mostly late', () => {
  const sim = simulateShot([], 0, { angle: 0, speed: teeWeight(), spin: 1.15 }, true);
  const curl = sim.delivered.y;
  assert.ok(curl > 0.55 && curl < 1.7, `curl ${curl.toFixed(2)} m`);
  const mid = sim.path[Math.floor(sim.path.length / 2)];
  assert.ok(Math.abs(mid.y) < Math.abs(curl) * 0.45, 'bend must be back-loaded');
  const other = simulateShot([], 0, { angle: 0, speed: teeWeight(), spin: -1.15 });
  assert.ok(other.delivered.y < -0.55, 'out-turn curls the other way');
});

check('takeout weight barely curls', () => {
  const sim = simulateShot([], 0, { angle: 0, speed: DRAW_SPEED + 0.95, spin: 1.15 });
  assert.ok(Math.abs(sim.delivered.y) < 0.45,
    `takeout curl ${sim.delivered.y.toFixed(2)}`);
});

check('friction rises as the stone slows; curl saturates with spin', () => {
  assert.ok(frictionDecel(0.3) > frictionDecel(3) * 1.5);
  const a = curlAccel(1, 1.15);
  const b = curlAccel(1, 3.5);
  assert.ok(b / a < 1.45, 'doubling spin must not double curl');
  assert.ok(curlAccel(1, 1.15, 1) < a * 0.6, 'sweeping kills nearly half the curl');
  assert.ok(frictionDecel(2, 1) < frictionDecel(2, 0), 'sweeping lowers friction');
});

check('sweeping runs farther and straighter', () => {
  const plain = simulateShot([], 0, { angle: 0, speed: teeWeight(), spin: 1.15 });
  const swept = simulateShot([], 0, {
    angle: 0, speed: teeWeight(), spin: 1.15, sweepPlan: () => 1,
  });
  assert.ok(swept.delivered.x > plain.delivered.x + 0.8,
    'swept stone travels farther');
  assert.ok(Math.abs(swept.delivered.y) < Math.abs(plain.delivered.y),
    'swept stone runs straighter');
});

check('speedForDistance is monotone and repeatable', () => {
  const speeds = [10, 20, 30, 36.75, 40].map(speedForDistance);
  for (let i = 1; i < speeds.length; i++) {
    assert.ok(speeds[i] > speeds[i - 1], 'farther target needs more weight');
  }
  assert.equal(speedForDistance(36.75), speeds[3], 'cached answer is identical');
});

// --- Collisions and boundaries ---------------------------------------------

check('head-on takeout removes the target and the shooter rolls', () => {
  const target = at(1, SHEET.teeX, 0);
  const sim = simulateShot([target], 0, { angle: 0, speed: teeWeight() + 0.85, spin: 0 });
  const t = sim.stones.find((s) => s.id === target.id);
  assert.ok(!t.inPlay || t.x > SHEET.teeX + 1.2, 'target driven out');
  assert.ok(sim.struck);
});

check('an off-centre hit transfers sideways motion and spin', () => {
  const target = at(1, SHEET.teeX, 0.14); // half-stone contact
  const sim = simulateShot([target], 0, { angle: 0, speed: teeWeight() + 0.6, spin: 0 });
  const t = sim.stones.find((s) => s.id === target.id);
  assert.ok(Math.abs(t.y) > 0.2 || !t.inPlay, 'target deflects sideways');
  assert.ok(allStopped(sim.stones), 'everything comes to rest');
});

check('stones leaving the sheet are removed, stones on it are not', () => {
  const stones = [
    at(0, SHEET.teeX, SHEET.halfWidth + 0.5),       // out the side
    at(0, SHEET.backX + 0.5, 0),                    // through the house
    at(1, SHEET.teeX, 0),                           // on the button
    at(1, SHEET.hogX + 2, SHEET.halfWidth - 0.1),   // hugging the side line
  ];
  const removed = applyBoundaries(stones);
  assert.equal(removed.length, 2);
  assert.ok(stones[2].inPlay && stones[3].inPlay);
});

check('stepping an empty sheet and a parked stone is a no-op', () => {
  assert.deepEqual(stepStones([], 1 / 60), []);
  const parked = at(0, SHEET.teeX, 0);
  stepStones([parked], 1 / 60);
  assert.equal(parked.x, SHEET.teeX);
  assert.ok(allStopped([parked]));
});

// --- Rules -----------------------------------------------------------------

check('hog-line violation removes a short stone that hit nothing', () => {
  const sim = simulateShot([], 0, { angle: 0, speed: 2.7, spin: 0 });
  assert.ok(!sim.delivered.inPlay, 'short stone must be removed');
  // The same weight striking a guard is legal and stays.
  const guard = at(1, SHEET.hogX + 1.5, 0);
  const hit = simulateShot([guard], 0, { angle: 0, speed: 2.7, spin: 0 });
  assert.ok(hit.struck);
});

check('scoring: only the closest team counts, blank end scores nobody', () => {
  const stones = [
    at(0, SHEET.teeX - 0.2, 0.1), at(0, SHEET.teeX + 0.5, -0.4),
    at(1, SHEET.teeX - 0.9, 0.6), at(1, SHEET.hogX + 2, 0),
  ];
  const r = scoreEnd(stones);
  assert.equal(r.team, 0);
  assert.equal(r.points, 2);
  assert.equal(r.counting.length, 2);
  assert.equal(scoreEnd([at(0, SHEET.hogX + 2, 0)]).team, -1);
  // A stone merely touching the house counts.
  const touch = scoreEnd([at(1, SHEET.teeX - SHEET.houseR - 0.1, 0)]);
  assert.equal(touch.points, 1);
  assert.ok(inHouse(at(1, SHEET.teeX - SHEET.houseR - 0.1, 0)));
});

check('house ranking and shot stone agree with scoring', () => {
  const stones = [
    at(1, SHEET.teeX + 0.8, 0), at(0, SHEET.teeX - 0.3, 0.2),
    at(0, SHEET.hogX + 2, 0), at(1, SHEET.teeX - 0.1, -0.5),
  ];
  const ranked = houseRanking(stones);
  assert.equal(ranked.length, 3, 'the guard is not in the house');
  for (let i = 1; i < ranked.length; i++) {
    assert.ok(distToTee(ranked[i]) >= distToTee(ranked[i - 1]));
  }
  const shot = shotStone(stones);
  assert.equal(shot.stone.id, ranked[0].id);
  assert.ok(shot.margin > 0);
  assert.equal(shotStone([]).team, -1);
});

check('free-guard zone and violation detection', () => {
  const guard = at(1, SHEET.hogX + 3, 0.05);
  assert.ok(inFreeGuardZone(guard));
  assert.ok(violatesFreeGuard([guard], [{ ...guard, inPlay: false }], 0));
  assert.ok(violatesFreeGuard([guard], [{ ...guard, y: 0.6 }], 0), 'no-tick rule');
  assert.ok(!violatesFreeGuard([guard], [{ ...guard }], 0));
  // A corner guard may be moved; only centre guards are tick-protected.
  const corner = at(1, SHEET.hogX + 3, 1.1);
  assert.ok(!violatesFreeGuard([corner], [{ ...corner, y: 1.4 }], 0));
});

// --- The AI ----------------------------------------------------------------

check('evaluation is antisymmetric between the teams', () => {
  const stones = [at(0, SHEET.teeX - 0.2, 0.1), at(1, SHEET.hogX + 3, 0)];
  const ctx = {
    stonesLeft: 4, hammerTeam: 0, end: 3, totalEnds: 6, scoreDiff: 0, shotNumber: 8,
  };
  const mine = evaluate(stones, 0, ctx);
  const theirs = evaluate(stones, 1, { ...ctx, scoreDiff: 0 });
  assert.ok(mine > 0, 'shot stone plus their guard still favours shot');
  assert.ok(Math.abs(mine + theirs) < 0.9,
    'values roughly mirror (hammer context is the asymmetry)');
});

check('AI chooses a legal, sane shot and respects free guards', () => {
  const ctx = {
    stonesLeft: 7, hammerTeam: 0, end: 1, totalEnds: 6, scoreDiff: 0, shotNumber: 1,
  };
  const guard = at(0, SHEET.hogX + 3, 0);
  const shot = chooseShot([guard], 1, ctx, 'championship', seededRng(7));
  assert.ok(shot.speed > 2.4 && shot.speed < 5.6);
  assert.ok(shot.sweepNeed >= 0 && shot.sweepNeed <= 1);
  const sim = simulateShot([guard], 1, shot);
  assert.ok(!violatesFreeGuard([guard], sim.stones, 1),
    'AI must not break the free-guard rule');
});

check('AI takes out shot stone when it is there to be taken', () => {
  const ctx = {
    stonesLeft: 0, hammerTeam: 1, end: 6, totalEnds: 6, scoreDiff: 0, shotNumber: 15,
  };
  const theirs = at(0, SHEET.teeX - 0.1, 0.05);
  const mine = at(1, SHEET.teeX + 0.7, -0.6);
  const before = evaluate([theirs, mine], 1, ctx);
  const shot = chooseShot([theirs, mine], 1, ctx, 'championship', seededRng(99));
  const sim = simulateShot([theirs, mine], 1, shot);
  assert.ok(evaluate(sim.stones, 1, ctx) > before,
    'chosen shot improves the position');
});

check('a full simulated end terminates with a valid score', () => {
  const rng = seededRng(31337);
  let stones = [];
  for (let i = 0; i < 16; i++) {
    const team = i % 2;
    const ctx = {
      stonesLeft: 7 - Math.floor(i / 2), hammerTeam: 1,
      end: 3, totalEnds: 6, scoreDiff: 0, shotNumber: i,
    };
    const shot = chooseShot(stones, team, ctx, 'provincial', rng);
    const sim = simulateShot(stones, team, shot);
    stones = (i < 5 && violatesFreeGuard(stones, sim.stones, team))
      ? stones : sim.stones;
  }
  const r = scoreEnd(stones);
  assert.ok(r.points >= 0 && r.points <= 8);
  assert.ok(allStopped(stones));
  console.log(`   simulated end: team ${r.team} scores ${r.points}, `
    + `${stones.filter((s) => s.inPlay).length} stones remain`);
});

// --- Render geometry (pure helpers the browser renderer shares) -------------

check('screen mapping is monotone along the sheet and inverts its own aim', () => {
  let prevY = sheetY(0), prevHw = halfWidthPx(0);
  for (let x = 1; x <= 42.5; x += 0.5) {
    const y = sheetY(x), hw = halfWidthPx(x);
    assert.ok(y < prevY, `sheet y must decrease toward the house at x=${x}`);
    assert.ok(hw >= prevHw, `sheet half-width must widen toward the house at x=${x}`);
    prevY = y; prevHw = hw;
  }
  for (const [x, y] of [[38.75, 0], [36.5, -1.2], [40.2, 1.9], [30, 0.4]]) {
    const p = mapPoint(x, y);
    const back = unmapPoint(p.px, p.py);
    assert.ok(Math.abs(back.x - x) < 0.02 && Math.abs(back.y - y) < 0.02,
      `round trip at (${x}, ${y}) gave (${back.x.toFixed(3)}, ${back.y.toFixed(3)})`);
  }
});

check('every legal stone and the whole house render inside the canvas', () => {
  for (const x of [0, 2, 10, 32.35, 38.75, 40.65, 42.5]) {
    for (const y of [-SHEET.halfWidth, -1.2, 0, 1.2, SHEET.halfWidth]) {
      const p = mapPoint(x, y);
      const r = stoneRadiusPx(x);
      assert.ok(p.px - r >= 0 && p.px + r <= W, `stone off canvas at (${x}, ${y})`);
      assert.ok(p.py - r >= 0 && p.py + r <= H, `stone off canvas at (${x}, ${y})`);
    }
  }
  // The 12-foot ring around the tee stays between the back line and the hog line.
  const top = sheetY(SHEET.teeX + SHEET.houseR), bottom = sheetY(SHEET.teeX - SHEET.houseR);
  assert.ok(top > sheetY(SHEET.backX) - 12 && bottom < sheetY(SHEET.hogX), 'house ring fits on the sheet');
});

import { __effectsInternals } from './game/src/effects.js';

check('ambient effects hash is deterministic and in range', () => {
  const { hash01, pulse, clamp01 } = __effectsInternals;
  for (let i = 0; i < 500; i++) {
    const v = hash01(i * 37 + 11);
    assert.ok(v >= 0 && v < 1, `hash01 out of range: ${v}`);
    assert.strictEqual(v, hash01(i * 37 + 11), 'hash01 must be deterministic');
  }
  assert.ok(Math.abs(pulse(0.5) - 1) < 1e-9, 'pulse peaks mid-cycle');
  assert.strictEqual(clamp01(-2), 0);
  assert.strictEqual(clamp01(2), 1);
});

// --- Extended invariants (added with the ambient-effects layer) -------------

import {
  cloneStones, speedOf, hogViolation, onCentreLine, RESTITUTION, TEAMS,
} from './game/src/physics.js';
import { DIFFICULTY, skipCall } from './game/src/ai.js';

check('cloned stones are independent copies', () => {
  const original = [at(0, SHEET.teeX, 0.2), at(1, SHEET.hogX + 4, -0.3)];
  const copy = cloneStones(original);
  copy[0].x += 5;
  copy[0].inPlay = false;
  copy[1].vx = 3;
  assert.equal(original[0].x, SHEET.teeX, 'moving a clone must not move the stone');
  assert.ok(original[0].inPlay, 'removing a clone must not remove the stone');
  assert.equal(original[1].vx, 0, 'clone velocity must not leak back');
  assert.equal(copy.length, original.length);
  assert.equal(copy[1].id, original[1].id, 'identity survives cloning');
});

check('speedOf is the velocity magnitude and ignores direction', () => {
  const s = at(0, SHEET.teeX, 0);
  assert.equal(speedOf(s), 0, 'a parked stone has no speed');
  s.vx = 3;
  s.vy = 4;
  assert.equal(speedOf(s), 5, '3-4-5 triangle');
  s.vx = -3;
  s.vy = -4;
  assert.equal(speedOf(s), 5, 'sign must not matter');
  s.vx = 0;
  s.vy = -2.5;
  assert.equal(speedOf(s), 2.5);
});

check('hog violation needs a short stone that struck nothing', () => {
  const short = at(0, SHEET.hogX - 1, 0);
  assert.ok(hogViolation(short, false), 'short and clean is a violation');
  assert.ok(!hogViolation(short, true), 'striking a stone makes it legal');
  const across = at(0, SHEET.hogX + SHEET.stoneR + 0.01, 0);
  assert.ok(!hogViolation(across, false), 'fully across the hog line is legal');
  const removed = at(0, SHEET.hogX - 1, 0);
  removed.inPlay = false;
  assert.ok(!hogViolation(removed, false), 'already removed stones are not judged');
});

check('centre-line stones are the ones a tick can reach', () => {
  assert.ok(onCentreLine(at(0, SHEET.hogX + 3, 0)));
  assert.ok(onCentreLine(at(0, SHEET.hogX + 3, SHEET.stoneR)));
  assert.ok(onCentreLine(at(0, SHEET.hogX + 3, -SHEET.stoneR)));
  assert.ok(!onCentreLine(at(0, SHEET.hogX + 3, SHEET.stoneR + 0.01)));
  assert.ok(!onCentreLine(at(0, SHEET.hogX + 3, 1.4)), 'corner guards are off centre');
});

check('restitution and team definitions stay sane', () => {
  assert.ok(RESTITUTION > 0.85 && RESTITUTION < 1,
    'granite is lively but never elastic');
  assert.equal(TEAMS.length, 2, 'curling is a two-team game');
  for (const team of TEAMS) {
    assert.ok(team.name && team.name.length > 0, 'every team is named');
  }
  assert.notEqual(TEAMS[0].name, TEAMS[1].name, 'teams must be distinguishable');
});

check('distToTee measures to the stone edge, never below zero', () => {
  assert.equal(distToTee(at(0, SHEET.teeX, 0)), 0, 'covering the pin reads zero');
  const oneOut = at(0, SHEET.teeX - 1 - SHEET.stoneR, 0);
  assert.ok(Math.abs(distToTee(oneOut) - 1) < 1e-9, 'one metre of daylight');
  const diagonal = at(0, SHEET.teeX - 3, 4);
  assert.ok(Math.abs(distToTee(diagonal) - (5 - SHEET.stoneR)) < 1e-9);
});

check('a heavier draw always finishes farther than a lighter one', () => {
  const weights = [0.92, 0.97, 1.0, 1.03, 1.08];
  const finishes = weights.map((k) => simulateShot(
    [], 0, { angle: 0, speed: teeWeight() * k, spin: 0 },
  ).delivered.x);
  for (let i = 1; i < finishes.length; i++) {
    assert.ok(finishes[i] > finishes[i - 1],
      `weight ${weights[i]} must outrun weight ${weights[i - 1]}`);
  }
});

check('aim angle steers the finish sideways, symmetrically', () => {
  const left = simulateShot([], 0, { angle: 0.01, speed: teeWeight(), spin: 0 });
  const right = simulateShot([], 0, { angle: -0.01, speed: teeWeight(), spin: 0 });
  const straight = simulateShot([], 0, { angle: 0, speed: teeWeight(), spin: 0 });
  assert.ok(left.delivered.y > 0.15, 'aiming left finishes left');
  assert.ok(right.delivered.y < -0.15, 'aiming right finishes right');
  assert.ok(Math.abs(left.delivered.y + right.delivered.y) < 0.05,
    'equal and opposite aims mirror each other');
  assert.ok(Math.abs(straight.delivered.y) < 0.02, 'no aim, no drift');
});

check('more sweeping straightens the curl monotonically', () => {
  const base = { angle: 0, speed: teeWeight(), spin: 1.15 };
  const levels = [0, 0.25, 0.5, 0.75, 1];
  const finishes = levels.map((k) => simulateShot(
    [], 0, { ...base, sweepPlan: () => k },
  ).delivered);
  for (let i = 1; i < finishes.length; i++) {
    assert.ok(finishes[i].y < finishes[i - 1].y,
      `sweep level ${levels[i]} must curl less than ${levels[i - 1]}`);
    assert.ok(finishes[i].x > finishes[0].x,
      'any sweeping at all carries the stone farther');
  }
});

check('scoring counts a big end and caps at the stones thrown', () => {
  const stones = [];
  for (let i = 0; i < 8; i++) {
    stones.push(at(0, SHEET.teeX - 0.2 - i * 0.18, (i % 3 - 1) * 0.35));
  }
  stones.push(at(1, SHEET.hogX + 2, 0));
  const r = scoreEnd(stones);
  assert.equal(r.team, 0);
  assert.equal(r.points, 8, 'all eight count against a guard');
  assert.equal(r.counting.length, 8);
});

check('an opponent stone splitting the house caps the score', () => {
  const stones = [
    at(0, SHEET.teeX - 0.15, 0),
    at(0, SHEET.teeX - 0.6, 0.3),
    at(1, SHEET.teeX - 0.35, -0.2),
    at(0, SHEET.teeX + 0.9, 0.5),
  ];
  const r = scoreEnd(stones);
  assert.equal(r.team, 0, 'closest stone still wins the end');
  assert.ok(r.points < 3, 'stones behind the opponent best do not count');
});

check('difficulty tiers get strictly more precise', () => {
  const tiers = ['club', 'provincial', 'championship'];
  for (const key of tiers) {
    assert.ok(DIFFICULTY[key], `tier ${key} exists`);
    assert.ok(DIFFICULTY[key].label.length > 0);
  }
  for (let i = 1; i < tiers.length; i++) {
    const lower = DIFFICULTY[tiers[i - 1]];
    const higher = DIFFICULTY[tiers[i]];
    assert.ok(higher.angleErr < lower.angleErr, 'aim tightens with tier');
    assert.ok(higher.speedErr < lower.speedErr, 'weight tightens with tier');
    assert.ok(higher.planNoise < lower.planNoise, 'planning sharpens with tier');
  }
});

check('every difficulty throws a legal opening shot', () => {
  const ctx = {
    stonesLeft: 7, hammerTeam: 1, end: 1, totalEnds: 6, scoreDiff: 0, shotNumber: 0,
  };
  for (const key of Object.keys(DIFFICULTY)) {
    const shot = chooseShot([], 0, ctx, key, seededRng(42));
    assert.ok(Number.isFinite(shot.angle), `${key} angle is finite`);
    assert.ok(shot.speed > 2 && shot.speed < 6, `${key} speed is sane`);
    const sim = simulateShot([], 0, shot);
    assert.ok(allStopped(sim.stones), `${key} shot comes to rest`);
  }
});

check('skip calls name the team and cover every shot kind', () => {
  for (const kind of ['draw', 'guard', 'takeout', 'freeze', 'raise']) {
    const call = skipCall({ kind }, 'Aurora');
    assert.ok(call.startsWith('Aurora skip:'), `call for ${kind} names the team`);
    assert.ok(call.length > 'Aurora skip:'.length + 4, `call for ${kind} says something`);
  }
  const fallback = skipCall({ kind: 'unknown-kind' }, 'Granite');
  assert.ok(fallback.startsWith('Granite skip:'), 'unknown kinds fall back to a draw call');
});

check('evaluation rewards shot stone over second shot', () => {
  const ctx = {
    stonesLeft: 2, hammerTeam: 0, end: 4, totalEnds: 6, scoreDiff: 0, shotNumber: 11,
  };
  const shot = [at(0, SHEET.teeX - 0.15, 0), at(1, SHEET.teeX - 0.7, 0.3)];
  const second = [at(1, SHEET.teeX - 0.15, 0), at(0, SHEET.teeX - 0.7, 0.3)];
  assert.ok(evaluate(shot, 0, ctx) > evaluate(second, 0, ctx),
    'holding shot must beat holding second');
  const blank = evaluate([at(0, SHEET.hogX + 3, 0)], 0, ctx);
  assert.ok(Number.isFinite(blank), 'a lone guard still evaluates');
});

check('effects interpolation and aurora ribbons stay bounded', () => {
  const { lerp, ribbonY, pulse } = __effectsInternals;
  assert.equal(lerp(2, 6, 0), 2);
  assert.equal(lerp(2, 6, 1), 6);
  assert.equal(lerp(2, 6, 0.25), 3);
  assert.ok(pulse(0) >= 0 && pulse(0.25) > 0.5, 'pulse rises into its cycle');
  assert.ok(Math.abs(pulse(1.5) - pulse(0.5)) < 1e-9, 'pulse is periodic');
  const ribbon = { baseY: 90, freq: 0.8, speed: 0.05, amp: 14 };
  for (let x = 0; x <= 1; x += 0.05) {
    for (const t of [0, 3.7, 19.2]) {
      const y = ribbonY(ribbon, x, t);
      assert.ok(Math.abs(y - ribbon.baseY) <= ribbon.amp * 1.35 + 1e-9,
        'ribbon never leaves its band');
    }
  }
});

check('hash01 spreads values across the unit interval', () => {
  const { hash01 } = __effectsInternals;
  const buckets = new Array(10).fill(0);
  for (let i = 0; i < 2000; i++) {
    buckets[Math.min(9, Math.floor(hash01(i * 7919 + 13) * 10))]++;
  }
  for (const count of buckets) {
    assert.ok(count > 80, `every decile is populated (got ${count})`);
  }
});

const seconds = ((performance.now() - started) / 1000).toFixed(2);
console.log(`\n${passed} tests passed in ${seconds}s`);
