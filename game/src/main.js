// Granite Aurora — match engine and input.
// A complete curling match: alternating delivery, hammer, free-guard and
// no-tick enforcement, hog-line and boundary removal, end scoring with
// blank ends and an extra end on a tie. The AI skip (ai.js) plans with the
// same physics the player is subject to; sweeping is a live decision with
// stamina, for the human and the AI alike.

import {
  SHEET, TEAMS, makeStone, cloneStones, stepStones, allStopped, applyBoundaries,
  hogViolation, scoreEnd, shotStone, simulateShot, speedForDistance, speedOf,
} from './physics.js';
import { chooseShot, violatesFreeGuard, skipCall, DIFFICULTY } from './ai.js';
import { draw, unmapPoint, mapPoint, W, H } from './render.js';
import { ArenaAudio } from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
canvas.width = W; canvas.height = H;
const statusEl = document.getElementById('status');
const audio = new ArenaAudio();

const SPIN = 1.15;
const WEIGHT_MIN = 2.0, WEIGHT_MAX = 3.9; // m/s at the hack: guard -> peel (tee weight ~2.56)
const TIME_SCALE = 2.35;                    // broadcast pace for the glide

const state = {
  phase: 'menu', t: 0, showHelp: false, muted: false,
  mode: 'ai', difficulty: 'provincial', totalEnds: 6,
  end: 1, scores: [0, 0], endScores: [], hammer: 1, turnTeam: 0,
  stones: [], stonesLeft: [8, 8], shotNumber: 0,
  teamLabels: ['You', 'AI skip · Provincial'],
  aim: { targetX: SHEET.teeX, targetY: 0, spinSign: 1, weight: 0.46, weightLabel: '' },
  forecast: null, showForecast: true,
  liveStoneId: -1, liveSpeed: 0, sweeping: false, sweepVisual: 0,
  sweepStamina: 1, fastForward: false,
  commentary: 'Welcome to Granite Aurora. The ice is keen, the house is waiting, and the hammer sits with Ember.',
  message: '', log: [], trail: [], particles: [], counting: [],
  endSummary: '', _hits: [],
};

let snapshot = null;        // stones before the live shot (free-guard restore)
let liveStruck = false;
let liveTeam = 0;
let aiPlan = null;
let aiTimer = 0;
let endTimer = 0;
let rngState = 123456789;
function rng() { // deterministic when seeded (screenshots), lively otherwise
  rngState = (rngState * 1664525 + 1013904223) >>> 0;
  return rngState / 4294967296;
}

function announce(msg) { if (statusEl) statusEl.textContent = msg; }

const clamp01 = (v) => Math.max(0, Math.min(1, v));

function weightSpeed() { return WEIGHT_MIN + state.aim.weight * (WEIGHT_MAX - WEIGHT_MIN); }

// The weight slider is labelled the way a skip calls it, in bands around
// tee weight: [upper offset from draw speed, call]. The first band whose
// ceiling the chosen speed falls under is the call the player hears.
const WEIGHT_BANDS = [
  [-0.42, 'Guard weight'],
  [-0.13, 'Front-house draw'],
  [0.13, 'Tee weight — draw to the button'],
  [0.42, 'Back-house / raise weight'],
  [0.85, 'Takeout weight'],
  [Infinity, 'Peel weight — clear it out'],
];

function weightLabel(speed) {
  const draw = speedForDistance(SHEET.teeX - SHEET.hackX);
  const offset = speed - draw;
  return WEIGHT_BANDS.find(([ceiling]) => offset < ceiling)[1];
}

function aimShot() {
  const speed = weightSpeed();
  // Broom placement already accounts for the player's chosen line; the stone
  // leaves toward the broom and curls away from it late.
  const angle = Math.atan2(state.aim.targetY, state.aim.targetX - SHEET.hackX);
  return { angle, speed, spin: state.aim.spinSign * SPIN };
}

function refreshForecast() {
  state.aim.weightLabel = weightLabel(weightSpeed());
  if (state.phase !== 'aim' || !state.showForecast) { state.forecast = null; return; }
  const sim = simulateShot(state.stones, state.turnTeam, aimShot(), true);
  state.forecast = sim.path;
}

function newMatch() {
  state.scores = [0, 0];
  state.endScores = Array.from({ length: state.totalEnds }, () => [undefined, undefined]);
  state.end = 1;
  state.hammer = 1; // Ember (AI / player two) starts with hammer; Aurora throws first
  state.log = [];
  state.teamLabels = state.mode === 'ai'
    ? ['You', `AI skip · ${DIFFICULTY[state.difficulty].label}`]
    : ['Player 1', 'Player 2'];
  startEnd();
  state.commentary = `Match on: ${state.totalEnds} ends. Aurora throws first, Ember holds the hammer. ${state.mode === 'ai' ? 'Out-think the skip.' : 'Local duel — good curling.'}`;
}

function startEnd() {
  state.stones = [];
  state.stonesLeft = [8, 8];
  state.shotNumber = 0;
  state.counting = [];
  state.trail = [];
  state.turnTeam = 1 - state.hammer;
  state.phase = 'aim';
  state.message = '';
  resetAim();
  maybeAiTurn();
}

function resetAim() {
  state.aim.targetX = SHEET.teeX;
  state.aim.targetY = state.aim.spinSign > 0 ? -0.55 : 0.55;
  const draw = speedForDistance(SHEET.teeX - SHEET.hackX);
  state.aim.weight = (draw - WEIGHT_MIN) / (WEIGHT_MAX - WEIGHT_MIN);
  state.sweepStamina = 1;
  refreshForecast();
}

function isAiTurn() {
  return state.mode === 'ai' && state.turnTeam === 1 && state.phase === 'aim';
}

function maybeAiTurn() {
  if (!isAiTurn()) return;
  aiTimer = 0.9;
  const ctxAi = {
    stonesLeft: state.stonesLeft[1] - 1,
    hammerTeam: state.hammer, end: state.end, totalEnds: state.totalEnds,
    scoreDiff: state.scores[1] - state.scores[0], shotNumber: state.shotNumber,
  };
  aiPlan = chooseShot(state.stones, 1, ctxAi, state.difficulty, rng);
  state.commentary = skipCall(aiPlan, 'Ember');
  // Show the AI's broom so the player can read the call.
  state.aim.targetX = aiPlan.target.x;
  state.aim.targetY = aiPlan.target.y - Math.sign(aiPlan.spin) * 0.5;
  state.aim.spinSign = Math.sign(aiPlan.spin) || 1;
  state.aim.weight = Math.max(0, Math.min(1, (aiPlan.speed - WEIGHT_MIN) / (WEIGHT_MAX - WEIGHT_MIN)));
  refreshForecast();
}

function deliver(shot, kindLabel) {
  snapshot = cloneStones(state.stones);
  liveTeam = state.turnTeam;
  liveStruck = false;
  const stone = makeStone(liveTeam, SHEET.hackX, 0);
  stone.delivered = true;
  stone.vx = Math.cos(shot.angle) * shot.speed;
  stone.vy = Math.sin(shot.angle) * shot.speed;
  stone.spin = shot.spin;
  state.stones.push(stone);
  state.liveStoneId = stone.id;
  state.stonesLeft[liveTeam]--;
  state.phase = 'slide';
  state.forecast = null;
  state.sweepStamina = 1;
  state.fastForward = state.mode === 'ai' && liveTeam === 1;
  audio.ensure(); audio.release();
  if (kindLabel) state.commentary = kindLabel;
  announce(`${TEAMS[liveTeam].name} delivers stone ${state.shotNumber + 1} of the end.`);
}

function finishShot() {
  const stone = state.stones.find((s) => s.id === state.liveStoneId);
  let note = '';
  // Hog-line rule.
  if (stone && hogViolation(stone, liveStruck)) {
    stone.inPlay = false;
    note = 'Hog-line violation — stone removed.';
    state.message = note;
  }
  // Free-guard / no-tick rule (first five stones of the end).
  if (state.shotNumber < 5 && snapshot && violatesFreeGuard(snapshot, state.stones, liveTeam)) {
    state.stones = snapshot; // delivered stone gone, guards restored
    note = 'Free-guard violation — delivered stone removed, guard restored.';
    state.message = note;
    state.commentary = 'The umpire steps in: that guard was protected. Stone removed, guard put back.';
  } else if (note) {
    state.commentary = note;
  }
  state.liveStoneId = -1;
  state.sweeping = false;
  state.shotNumber++;

  const shot = shotStone(state.stones);
  const logText = note ? note.split(' — ')[0]
    : shot.team === -1 ? 'House empty'
    : `${TEAMS[shot.team].name} shot stone`;
  state.log.push({ team: liveTeam, text: `${state.shotNumber}. ${logText}` });

  if (state.shotNumber >= 16) { finishEnd(); return; }
  state.turnTeam = 1 - liveTeam;
  state.phase = 'aim';
  if (!note) {
    state.commentary = shot.team === -1
      ? 'The house is empty. First stone in counts — for now.'
      : `${TEAMS[shot.team].name} holds shot stone${shot.margin === Infinity ? ', unopposed' : ` by ${Math.max(0, shot.margin).toFixed(2)} m`}. ${TEAMS[state.turnTeam].name} to play.`;
  }
  resetAim();
  maybeAiTurn();
}

function finishEnd() {
  const result = scoreEnd(state.stones);
  state.counting = result.counting;
  while (state.endScores.length < state.end) state.endScores.push([undefined, undefined]);
  state.endScores[state.end - 1] = [0, 0];
  if (result.team >= 0) {
    state.scores[result.team] += result.points;
    state.endScores[state.end - 1][result.team] = result.points;
  }
  audio.score(result.points);
  const steal = result.team >= 0 && result.team !== state.hammer;
  state.endSummary = result.team === -1
    ? `Blank end. No score — ${TEAMS[state.hammer].name} keeps the hammer.`
    : `${TEAMS[result.team].name} scores ${result.points}${steal ? ' — a steal against the hammer!' : ''} ` +
      `Match: Aurora ${state.scores[0]} — ${state.scores[1]} Ember.`;
  state.commentary = state.endSummary;
  state.log.push({ team: result.team >= 0 ? result.team : state.hammer, text: `End ${state.end}: ${result.team === -1 ? 'blank' : `${TEAMS[result.team].name} +${result.points}`}` });
  announce(state.endSummary);

  const matchDone = state.end >= state.totalEnds && state.scores[0] !== state.scores[1];
  if (matchDone) {
    state.phase = 'matchOver';
    const winner = state.scores[0] > state.scores[1] ? 0 : 1;
    state.endSummary = `${TEAMS[winner].name} wins the match ${state.scores[winner]}–${state.scores[1 - winner]}. ` +
      (state.mode === 'ai' ? (winner === 0 ? 'You out-skipped the machine. Championship curling.' : 'The skip takes it this time. Run it back.') : 'Good curling, both of you.');
    state.commentary = state.endSummary;
  } else {
    if (state.end >= state.totalEnds) state.message = 'Tied — extra end! Hammer stays with the team that had it.';
    state.phase = 'endScore';
    endTimer = 0;
  }
}

function nextEnd() {
  // Hammer passes to the team that did not score; a blank keeps it.
  const result = scoreEnd(state.stones);
  if (result.team >= 0) state.hammer = 1 - result.team;
  state.end++;
  startEnd();
  state.commentary = `End ${state.end}. ${TEAMS[state.hammer].name} has the hammer; ${TEAMS[state.turnTeam].name} throws first.`;
}

// ---------- live simulation ----------
let sweepHeld = false;
function update(dt) {
  state.t += dt;
  // Trail + particles fade.
  for (const seg of state.trail) seg.life -= dt * 0.16;
  state.trail = state.trail.filter((s) => s.life > 0);
  for (const p of state.particles) { p.px += p.vx * dt; p.py += p.vy * dt; p.vy += 260 * dt; p.life -= dt * 1.6; }
  state.particles = state.particles.filter((p) => p.life > 0);

  if (state.phase === 'aim' && isAiTurn() && aiPlan) {
    aiTimer -= dt;
    if (aiTimer <= 0) {
      const plan = aiPlan; aiPlan = null;
      deliver(plan, state.commentary);
    }
  }

  if (state.phase === 'slide') {
    const live = state.stones.find((s) => s.id === state.liveStoneId);
    const humanStone = !(state.mode === 'ai' && liveTeam === 1);
    let sweep = 0;
    if (humanStone && sweepHeld && state.sweepStamina > 0.02 && live && live.inPlay) {
      sweep = Math.min(1, state.sweepStamina * 2.2);
      state.sweepStamina = Math.max(0, state.sweepStamina - dt * 0.16);
    } else if (!humanStone && aiPlanSweep() > 0 && live && live.inPlay) {
      sweep = aiPlanSweep();
      state.sweepStamina = Math.max(0, state.sweepStamina - dt * 0.13);
    } else {
      state.sweepStamina = Math.min(1, state.sweepStamina + dt * 0.05);
    }
    state.sweeping = sweep > 0.08;
    state.sweepVisual += ((state.sweeping ? 1 : 0) - state.sweepVisual) * Math.min(1, dt * 7);

    const scale = TIME_SCALE * (state.fastForward ? 1.9 : 1);
    const events = stepStones(state.stones, dt * scale, sweep, state.liveStoneId);
    for (const e of events) {
      if (e.a === state.liveStoneId || e.b === state.liveStoneId) liveStruck = true;
      audio.clack(e.impact);
      const p = mapPoint(e.x, e.y);
      for (let i = 0; i < Math.min(16, 4 + e.impact * 10); i++) {
        const a = rng() * Math.PI * 2, v = 30 + rng() * 110 * Math.min(1, e.impact);
        state.particles.push({ px: p.px, py: p.py, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 40, life: 0.5 + rng() * 0.5 });
      }
    }
    applyBoundaries(state.stones);
    state.liveSpeed = live ? speedOf(live) : 0;
    if (live && live.inPlay && state.liveSpeed > 0.05) {
      state.trail.push({ x: live.x, y: live.y, w: 13, life: 1, brush: false });
      if (state.sweeping) {
        state.trail.push({ x: live.x + 0.42, y: live.y, w: 20, life: 1, brush: true });
      }
      if (state.trail.length > 420) state.trail.splice(0, state.trail.length - 420);
    }
    audio.update(state.liveSpeed, state.sweeping ? 1 : 0);
    if (allStopped(state.stones)) {
      audio.update(0, 0);
      finishShot();
    }
  } else {
    audio.update(0, 0);
    state.sweeping = false;
    state.sweepVisual = Math.max(0, state.sweepVisual - dt * 3);
  }
}

let lastAiSweepNeed = 0;
function aiPlanSweep() {
  const live = state.stones.find((s) => s.id === state.liveStoneId);
  if (!live || !live.inPlay) return 0;
  // Sweepers work when the stone is in the house end and looks light.
  if (live.x < SHEET.hogX - 4) return 0;
  return lastAiSweepNeed * Math.min(1, state.sweepStamina * 2);
}

// ---------- input ----------
function canvasPos(evt) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: (evt.clientX - rect.left) / rect.width * W,
    y: (evt.clientY - rect.top) / rect.height * H,
  };
}

let draggingWeight = false;
canvas.addEventListener('pointermove', (evt) => {
  const p = canvasPos(evt);
  if (draggingWeight) {
    const hit = state._hits.find((h) => h.id === 'weight');
    if (hit) {
      state.aim.weight = Math.max(0, Math.min(1, (p.x - hit.x) / hit.w));
      refreshForecast();
    }
    return;
  }
  if (state.phase === 'aim' && !isAiTurn() && p.x > 330 && p.x < 950) {
    const m = unmapPoint(p.x, p.y);
    state.aim.targetX = Math.max(SHEET.hogX - 3, Math.min(SHEET.backX, m.x));
    state.aim.targetY = Math.max(-2.2, Math.min(2.2, m.y));
    refreshForecast();
  }
});

canvas.addEventListener('pointerdown', (evt) => {
  audio.ensure();
  const p = canvasPos(evt);
  const hit = [...state._hits].reverse().find((h) => p.x >= h.x && p.x <= h.x + h.w && p.y >= h.y && p.y <= h.y + h.h);
  if (hit) { handleButton(hit.id, p); return; }
  if (state.phase === 'slide') sweepHeld = true;
});
window.addEventListener('pointerup', () => { sweepHeld = false; draggingWeight = false; });

// Button dispatch. Simple toggles live in a table; the few buttons that
// need the pointer position or a phase guard stay as explicit cases below.
const BUTTON_ACTIONS = {
  'turn-in': () => { state.aim.spinSign = 1; refreshForecast(); },
  'turn-out': () => { state.aim.spinSign = -1; refreshForecast(); },
  forecast: () => { state.showForecast = !state.showForecast; refreshForecast(); },
  help: () => { state.showHelp = true; },
  'close-help': () => { state.showHelp = false; },
  mute: () => { state.muted = !state.muted; audio.setMuted(state.muted); },
  restart: () => { state.phase = 'menu'; state.stones = stagedStones(); },
  menu: () => { state.phase = 'menu'; state.stones = stagedStones(); },
  again: () => newMatch(),
  start: () => newMatch(),
  'next-end': () => nextEnd(),
  fast: () => { state.fastForward = !state.fastForward; },
};

function handleButton(id, p) {
  audio.ui();
  if (id === 'weight') {
    draggingWeight = true;
    const hit = state._hits.find((h) => h.id === 'weight');
    if (hit && p) state.aim.weight = clamp01((p.x - hit.x) / hit.w);
    refreshForecast();
    return;
  }
  if (id === 'deliver') {
    if (state.phase === 'aim' && !isAiTurn()) deliver(aimShot());
    return;
  }
  // Menu option groups encode their value in the button id: mode:/diff:/ends:.
  if (id.startsWith('mode:')) { state.mode = id.slice(5); return; }
  if (id.startsWith('diff:')) { state.difficulty = id.slice(5); return; }
  if (id.startsWith('ends:')) { state.totalEnds = Number(id.slice(5)); return; }
  BUTTON_ACTIONS[id]?.();
}

// Keyboard aiming, as data: each key nudges one aim field by a fixed step,
// clamped to the same bounds the pointer aim uses, then the forecast is
// redrawn once. Enter delivers; the rest are global toggles.
const AIM_KEYS = {
  arrowleft: () => { state.aim.targetY -= 0.045; },
  arrowright: () => { state.aim.targetY += 0.045; },
  arrowup: () => { state.aim.targetX = Math.min(SHEET.backX, state.aim.targetX + 0.25); },
  arrowdown: () => { state.aim.targetX = Math.max(SHEET.hogX - 3, state.aim.targetX - 0.25); },
  w: () => { state.aim.weight = clamp01(state.aim.weight + 0.015); },
  s: () => { state.aim.weight = clamp01(state.aim.weight - 0.015); },
  q: () => { state.aim.spinSign = 1; },
  e: () => { state.aim.spinSign = -1; },
};

window.addEventListener('keydown', (evt) => {
  const k = evt.key.toLowerCase();
  if (k === ' ') { sweepHeld = true; evt.preventDefault(); }
  if (state.phase === 'aim' && !isAiTurn()) {
    if (AIM_KEYS[k]) {
      AIM_KEYS[k]();
      if (k.startsWith('arrow')) evt.preventDefault(); // keep the page still
      refreshForecast();
    } else if (k === 'enter') {
      deliver(aimShot());
    }
  }
  if (k === 'f') state.fastForward = !state.fastForward;
  if (k === 'm') { state.muted = !state.muted; audio.setMuted(state.muted); }
  if (k === 'h') state.showHelp = !state.showHelp;
  if (k === 'escape') state.showHelp = false;
});
window.addEventListener('keyup', (evt) => {
  if (evt.key === ' ') sweepHeld = false;
});

// Track the AI plan's sweep need across delivery.
const deliverOrig = deliver;
deliver = function (shot, label) {
  lastAiSweepNeed = shot.sweepNeed ?? 0;
  deliverOrig(shot, label);
};

// ---------- staged scenes (menu backdrop + screenshots) ----------
function stagedStones() {
  const mk = (team, x, y, angle) => {
    const s = makeStone(team, x, y); s.angle = angle; s.delivered = true; return s;
  };
  return [
    mk(0, SHEET.teeX - 0.18, 0.22, 0.6),          // Aurora shot stone
    mk(1, SHEET.teeX + 0.52, -0.48, 2.4),         // Ember second
    mk(0, SHEET.teeX - 0.95, -0.72, 1.2),
    mk(1, SHEET.teeX - 1.35, 0.95, 4.0),
    mk(0, SHEET.hogX + 3.1, 0.08, 2.9),           // centre guard
    mk(1, SHEET.hogX + 2.2, -1.18, 5.1),          // corner guard
    mk(1, SHEET.teeX + 1.05, 0.85, 0.2),
    mk(0, SHEET.teeX - 2.1, 1.35, 3.3),
  ];
}

function stageShot(name) {
  rngState = 20261228;
  state.mode = 'ai'; state.difficulty = 'championship'; state.totalEnds = 8;
  state.teamLabels = ['You', 'AI skip · Championship'];
  state.endScores = [[0, 2], [1, 0], [0, 0], [2, 0], [undefined, undefined], [undefined, undefined], [undefined, undefined], [undefined, undefined]];
  state.scores = [3, 2];
  state.end = 5;
  state.hammer = 0;
  state.stones = stagedStones();
  state.stonesLeft = [4, 3];
  state.shotNumber = 9;
  state.turnTeam = 0;
  state.log = [
    { team: 0, text: '6. Centre guard set' },
    { team: 1, text: '7. Draw top four-foot' },
    { team: 0, text: '8. Aurora shot stone' },
    { team: 1, text: '9. Ember second shot' },
  ];
  if (name === 'menu') {
    state.phase = 'menu';
    state.commentary = 'Welcome to Granite Aurora — championship curling under the northern lights.';
  } else if (name === 'play') {
    // Mid-delivery: stone running into the house, sweepers on it, brush trail.
    state.phase = 'slide';
    const live = makeStone(0, SHEET.hogX + 4.6, -0.34);
    live.delivered = true; live.vx = 1.35; live.vy = 0.05; live.spin = SPIN; live.angle = 1.1;
    state.stones.push(live);
    state.liveStoneId = live.id;
    state.liveSpeed = 1.35;
    state.sweeping = true; state.sweepVisual = 1; state.sweepStamina = 0.72;
    for (let i = 0; i < 46; i++) {
      const x = SHEET.hogX + 4.6 - i * 0.34;
      state.trail.push({ x, y: -0.34 - Math.sin(i / 9) * 0.05, w: 13, life: 1 - i / 60, brush: false });
      state.trail.push({ x: x + 0.42, y: -0.34, w: 21, life: 1 - i / 55, brush: true });
    }
    state.commentary = 'Aurora skip: “Sweep! Sweep! Hold the line — it’s curling late!”';
    state.stonesLeft = [2, 4];
  } else if (name === 'end') {
    state.phase = 'endScore';
    state.counting = state.stones.filter((s) => s.team === 0 && Math.hypot(s.x - SHEET.teeX, s.y) < 1.2).map((s) => s.id);
    state.endSummary = 'Aurora scores 2 — hammer converted. Match: Aurora 5 — 2 Ember, three ends to play.';
    state.commentary = state.endSummary;
    state.stonesLeft = [0, 0];
    state.shotNumber = 16;
    state.scores = [5, 2];
    state.endScores[4] = [2, 0];
  } else { // cover: aiming the hammer stone with forecast + brush at the broom
    state.phase = 'aim';
    state.aim.spinSign = 1;
    state.aim.targetX = SHEET.teeX - 0.35;
    state.aim.targetY = -1.28;
    const draw = speedForDistance(SHEET.teeX - SHEET.hackX);
    state.aim.weight = (draw + 0.03 - WEIGHT_MIN) / (WEIGHT_MAX - WEIGHT_MIN);
    state.commentary = 'End 5, hammer with Aurora. The skip holds the broom wide — the stone will curl late, behind the centre guard.';
    for (let i = 0; i < 30; i++) {
      const x = SHEET.hogX + 3.4 - i * 0.3;
      state.trail.push({ x, y: 0.1 + Math.sin(i / 7) * 0.04, w: 19, life: 0.85 - i / 70, brush: true });
    }
    refreshForecast();
  }
  draw(ctx, state);
  window.__shotReady = true;
}

// ---------- boot ----------
const params = new URLSearchParams(location.search);
if (params.has('shot')) {
  stageShot(params.get('shot'));
} else {
  state.stones = stagedStones();
  state.stonesLeft = [4, 4];
  let last = performance.now();
  const frame = (now) => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(dt);
    draw(ctx, state);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
