// Granite Aurora — headless tests for the exact modules the browser loads.
// Run: node test.mjs   (exits non-zero on the first failed invariant)
import assert from 'node:assert';
import {
  SHEET, makeStone, simulateShot, scoreEnd, speedForDistance, DRAW_SPEED,
  inFreeGuardZone, frictionDecel, curlAccel,
} from './game/src/physics.js';
import { chooseShot, evaluate, violatesFreeGuard } from './game/src/ai.js';

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`ok ${passed} - ${name}`); };
const at = (team, x, y) => { const s = makeStone(team, x, y); s.delivered = true; return s; };

check('tee-weight draw stops on the button', () => {
  const v = speedForDistance(SHEET.teeX - SHEET.hackX);
  const sim = simulateShot([], 0, { angle: 0, speed: v, spin: 0 });
  assert.ok(Math.abs(sim.delivered.x - SHEET.teeX) < 0.35, `stopped at ${sim.delivered.x}`);
  assert.ok(sim.delivered.inPlay);
});

check('draw curls ~1 m, in the handle direction, mostly late', () => {
  const v = speedForDistance(SHEET.teeX - SHEET.hackX);
  const sim = simulateShot([], 0, { angle: 0, speed: v, spin: 1.15 }, true);
  const curl = sim.delivered.y;
  assert.ok(curl > 0.55 && curl < 1.7, `curl ${curl.toFixed(2)} m`);
  const mid = sim.path[Math.floor(sim.path.length / 2)];
  assert.ok(Math.abs(mid.y) < Math.abs(curl) * 0.45, 'bend must be back-loaded');
  const other = simulateShot([], 0, { angle: 0, speed: v, spin: -1.15 });
  assert.ok(other.delivered.y < -0.55, 'out-turn curls the other way');
});

check('takeout weight barely curls', () => {
  const sim = simulateShot([], 0, { angle: 0, speed: DRAW_SPEED + 0.95, spin: 1.15 });
  assert.ok(Math.abs(sim.delivered.y) < 0.45, `takeout curl ${sim.delivered.y.toFixed(2)}`);
});

check('friction rises as the stone slows; curl saturates with spin', () => {
  assert.ok(frictionDecel(0.3) > frictionDecel(3) * 1.5);
  const a = curlAccel(1, 1.15), b = curlAccel(1, 3.5);
  assert.ok(b / a < 1.45, 'doubling spin must not double curl');
});

check('sweeping runs farther and straighter', () => {
  const v = speedForDistance(SHEET.teeX - SHEET.hackX);
  const plain = simulateShot([], 0, { angle: 0, speed: v, spin: 1.15 });
  const swept = simulateShot([], 0, { angle: 0, speed: v, spin: 1.15, sweepPlan: () => 1 });
  assert.ok(swept.delivered.x > plain.delivered.x + 0.8, 'swept stone travels farther');
  assert.ok(Math.abs(swept.delivered.y) < Math.abs(plain.delivered.y), 'swept stone runs straighter');
});

check('head-on takeout removes the target and the shooter rolls', () => {
  const target = at(1, SHEET.teeX, 0);
  const v = speedForDistance(SHEET.teeX - SHEET.hackX) + 0.85;
  const sim = simulateShot([target], 0, { angle: 0, speed: v, spin: 0 });
  const t = sim.stones.find((s) => s.id === target.id);
  assert.ok(!t.inPlay || t.x > SHEET.teeX + 1.2, 'target driven out');
  assert.ok(sim.struck);
});

check('hog-line violation removes a short stone that hit nothing', () => {
  const sim = simulateShot([], 0, { angle: 0, speed: 2.7, spin: 0 });
  assert.ok(!sim.delivered.inPlay, 'short stone must be removed');
});

check('scoring: only the closest team counts, blank end scores nobody', () => {
  const stones = [at(0, SHEET.teeX - 0.2, 0.1), at(0, SHEET.teeX + 0.5, -0.4),
    at(1, SHEET.teeX - 0.9, 0.6), at(1, SHEET.hogX + 2, 0)];
  const r = scoreEnd(stones);
  assert.equal(r.team, 0); assert.equal(r.points, 2);
  assert.equal(scoreEnd([at(0, SHEET.hogX + 2, 0)]).team, -1);
  // A stone touching the house counts.
  const touch = scoreEnd([at(1, SHEET.teeX - SHEET.houseR - 0.1, 0)]);
  assert.equal(touch.points, 1);
});

check('free-guard zone and violation detection', () => {
  const guard = at(1, SHEET.hogX + 3, 0.05);
  assert.ok(inFreeGuardZone(guard));
  const after = [{ ...guard, inPlay: false }];
  assert.ok(violatesFreeGuard([guard], after, 0));
  const ticked = [{ ...guard, y: 0.6 }];
  assert.ok(violatesFreeGuard([guard], ticked, 0), 'no-tick rule');
  assert.ok(!violatesFreeGuard([guard], [{ ...guard }], 0));
});

check('AI chooses a legal, sane shot and respects free guards', () => {
  let seed = 7;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const ctx = { stonesLeft: 7, hammerTeam: 0, end: 1, totalEnds: 6, scoreDiff: 0, shotNumber: 1 };
  const guard = at(0, SHEET.hogX + 3, 0);
  const shot = chooseShot([guard], 1, ctx, 'championship', rng);
  assert.ok(shot.speed > 2.4 && shot.speed < 5.6);
  const sim = simulateShot([guard], 1, shot);
  assert.ok(!violatesFreeGuard([guard], sim.stones, 1), 'AI must not break the free-guard rule');
});

check('AI takes out shot stone when it is there to be taken', () => {
  let seed = 99;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  const ctx = { stonesLeft: 0, hammerTeam: 1, end: 6, totalEnds: 6, scoreDiff: 0, shotNumber: 15 };
  const theirs = at(0, SHEET.teeX - 0.1, 0.05);
  const mine = at(1, SHEET.teeX + 0.7, -0.6);
  const before = evaluate([theirs, mine], 1, ctx);
  const shot = chooseShot([theirs, mine], 1, ctx, 'championship', rng);
  const sim = simulateShot([theirs, mine], 1, shot);
  assert.ok(evaluate(sim.stones, 1, ctx) > before, 'chosen shot improves the position');
});

check('a full simulated end terminates with a valid score', () => {
  let seed = 31337;
  const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
  let stones = [];
  for (let i = 0; i < 16; i++) {
    const team = i % 2;
    const ctx = { stonesLeft: 7 - Math.floor(i / 2), hammerTeam: 1, end: 3, totalEnds: 6, scoreDiff: 0, shotNumber: i };
    const shot = chooseShot(stones, team, ctx, 'provincial', rng);
    const sim = simulateShot(stones, team, shot);
    stones = (i < 5 && violatesFreeGuard(stones, sim.stones, team))
      ? stones : sim.stones;
  }
  const r = scoreEnd(stones);
  assert.ok(r.points >= 0 && r.points <= 8);
  console.log(`   simulated end: team ${r.team} scores ${r.points}, ${stones.filter((s) => s.inPlay).length} stones remain`);
});

console.log(`\n${passed} tests passed`);
