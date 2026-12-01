/* Lumen Drift — a tiny original arcade game.
 *
 * You are Pip, a little light-moth in the Ember Nebula. Gather the glowing
 * star-spores, dodge the spiked void orbs, and chase the high score across
 * rising waves. Everything on screen is drawn on this one canvas; every
 * sound is a WebAudio oscillator. No external assets, no network requests.
 *
 * Controls: WASD / arrows to fly, hold the pointer to steer toward it,
 * Space or a quick tap to dash, P to pause, M to mute, Enter or click to
 * start and to fly again after a game over.
 *
 * Deterministic screenshots: ?seed=N seeds the world (mulberry32) and
 * ?shot=title|action|wave|gameover runs the real game in fixed 1/60 s
 * steps with a scripted autopilot, renders one frozen frame and sets
 * window.__shotReady = true. The same seed always renders the same frame.
 */
'use strict';

const W = 960;
const H = 640;
const TAU = Math.PI * 2;
const STEP = 1 / 60;

const COMBO_WINDOW = 2.5; // seconds between pickups to keep the combo alive
const COMBO_MAX = 8;
const DASH_TIME = 0.22; // seconds of dash burst
const DASH_SPEED = 640; // px/s while dashing
const DASH_COOLDOWN = 1.15; // seconds between dashes
const HIT_INVULN = 1.6; // seconds of safety after losing a life
const MOTH_SPEED = 300;
const BEST_KEY = 'lumen-drift-best';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');

/* ------------------------------------------------------------ random */

/** mulberry32: a small seeded generator, so a ?seed=N run is repeatable. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

let rng = mulberry32((Math.random() * 0x7fffffff) | 0);
const rand = (lo, hi) => lo + rng() * (hi - lo);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];

/* ------------------------------------------------------------ sound */

/* All sounds are WebAudio oscillator blips made on the spot; nothing is
 * loaded, and nothing plays until the player first presses a key or
 * clicks, so a headless screenshot run stays silent. */
const audio = { ctx: null, muted: false };

function audioCtx() {
  if (audio.ctx) return audio.ctx;
  try {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    audio.ctx = new AC();
  } catch (e) {
    audio.ctx = null;
  }
  return audio.ctx;
}

function blip(freq0, freq1, dur, type, gain) {
  if (audio.muted) return;
  const ac = audioCtx();
  if (!ac || ac.state === 'suspended') return;
  try {
    const osc = ac.createOscillator();
    const g = ac.createGain();
    const t = ac.currentTime;
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq0, t);
    osc.frequency.exponentialRampToValueAtTime(Math.max(1, freq1), t + dur);
    g.gain.setValueAtTime(gain || 0.08, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    osc.connect(g).connect(ac.destination);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  } catch (e) {
    /* Sound is decoration; a failure here must never break the game. */
  }
}

function soundPickup(combo) {
  const base = 520 + combo * 60;
  blip(base, base * 1.6, 0.12, 'sine', 0.09);
}
function soundDash() {
  blip(220, 880, 0.18, 'triangle', 0.07);
}
function soundHit() {
  blip(160, 40, 0.35, 'sawtooth', 0.12);
}
function soundWave() {
  [523, 659, 784].forEach((f, i) => {
    setTimeout(() => blip(f, f, 0.14, 'triangle', 0.08), i * 90);
  });
}
function soundGameOver() {
  [392, 330, 262, 196].forEach((f, i) => {
    setTimeout(() => blip(f, f * 0.9, 0.22, 'triangle', 0.09), i * 130);
  });
}

/* ------------------------------------------------------------ state */

const game = {
  state: 'title', // title | playing | paused | gameover
  score: 0,
  best: 0,
  newBest: false,
  lives: 3,
  wave: 1,
  sporesLeft: 0,
  sporesNeeded: 0,
  combo: 0,
  comboTimer: 0,
  simTime: 0,
  shake: 0,
  banner: '',
  bannerTimer: 0,
  gameoverTime: 0,
  pausedFrom: 'title',
  flash: 0, // white flash on wave clear, 0..1
};

const moth = {
  x: W / 2,
  y: H / 2,
  vx: 0,
  vy: 0,
  angle: -Math.PI / 2,
  wing: 0,
  dashTime: 0,
  dashCooldown: 0,
  invuln: 0,
  trail: [], // fading afterimages while dashing
};

let spores = []; // {x, y, r, hue, phase}
let orbs = []; // {x, y, vx, vy, r, rot, rotSpeed, spikes}
let particles = []; // {x, y, vx, vy, life, max, color, size}
let stars = []; // {x, y, r, phase, speed}
let nebulae = []; // {x, y, r, hue}

const keys = new Set();
const pointer = { x: W / 2, y: H / 2, held: false, downAt: 0, downX: 0, downY: 0 };

function loadBest() {
  try {
    game.best = Number(window.localStorage.getItem(BEST_KEY)) || 0;
  } catch (e) {
    game.best = 0;
  }
}

function saveBest() {
  try {
    window.localStorage.setItem(BEST_KEY, String(game.best));
  } catch (e) {
    /* Best score is a nicety; private mode must not break the game. */
  }
}

/* ------------------------------------------------------------ world */

function buildBackdrop() {
  stars = [];
  for (let i = 0; i < 130; i++) {
    stars.push({
      x: rand(0, W),
      y: rand(0, H),
      r: rand(0.5, 1.8),
      phase: rand(0, TAU),
      speed: rand(0.6, 2.4),
    });
  }
  nebulae = [];
  const hues = [190, 220, 265, 295, 320, 175];
  for (let i = 0; i < 7; i++) {
    nebulae.push({
      x: rand(0, W),
      y: rand(0, H),
      r: rand(120, 260),
      hue: hues[i % hues.length],
    });
  }
}

function sporesForWave(n) {
  return 6 + 2 * n;
}

function orbsForWave(n) {
  return Math.min(3 + n, 12);
}

function spawnSpore() {
  const hue = pick(['gold', 'teal']);
  return {
    x: rand(50, W - 50),
    y: rand(70, H - 60),
    r: 10,
    hue,
    phase: rand(0, TAU),
  };
}

function spawnOrb(wave) {
  const angle = rand(0, TAU);
  const speed = 45 + wave * 10 + rand(0, 30);
  // Start away from the moth so wave one never opens with a cheap hit.
  let x = rand(60, W - 60);
  let y = rand(90, H - 60);
  if (Math.hypot(x - moth.x, y - moth.y) < 180) {
    x = x < W / 2 ? W - 70 : 70;
  }
  return {
    x,
    y,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    r: rand(15, 21),
    rot: rand(0, TAU),
    rotSpeed: rand(-1.2, 1.2),
    spikes: 9,
  };
}

function setupWave(n) {
  game.wave = n;
  game.sporesNeeded = sporesForWave(n);
  game.sporesLeft = game.sporesNeeded;
  spores = [];
  for (let i = 0; i < game.sporesNeeded; i++) spores.push(spawnSpore());
  orbs = [];
  for (let i = 0; i < orbsForWave(n); i++) orbs.push(spawnOrb(n));
}

function resetMoth() {
  moth.x = W / 2;
  moth.y = H / 2;
  moth.vx = 0;
  moth.vy = 0;
  moth.angle = -Math.PI / 2;
  moth.dashTime = 0;
  moth.dashCooldown = 0;
  moth.invuln = 0;
  moth.trail = [];
}

function startGame() {
  game.score = 0;
  game.lives = 3;
  game.combo = 0;
  game.comboTimer = 0;
  game.newBest = false;
  game.flash = 0;
  game.shake = 0;
  resetMoth();
  setupWave(1);
  game.banner = 'WAVE 1';
  game.bannerTimer = 2.2;
  game.state = 'playing';
  announce('Wave 1. Gather the star-spores, dodge the void orbs.');
}

function announce(text) {
  if (statusEl) statusEl.textContent = text;
}

/** Title-screen drift: spores and orbs wander behind the title. */
function buildAttractField() {
  resetMoth();
  moth.x = W / 2;
  moth.y = H - 150;
  setupWave(1);
}

function burst(x, y, color, count, speed) {
  for (let i = 0; i < count; i++) {
    const a = rand(0, TAU);
    const s = rand(speed * 0.3, speed);
    particles.push({
      x,
      y,
      vx: Math.cos(a) * s,
      vy: Math.sin(a) * s,
      life: rand(0.35, 0.8),
      max: 0.8,
      color,
      size: rand(2, 4.5),
    });
  }
  if (particles.length > 320) particles.splice(0, particles.length - 320);
}

/* ------------------------------------------------------------ input */

function moveInput() {
  let mx = 0;
  let my = 0;
  if (keys.has('arrowleft') || keys.has('a')) mx -= 1;
  if (keys.has('arrowright') || keys.has('d')) mx += 1;
  if (keys.has('arrowup') || keys.has('w')) my -= 1;
  if (keys.has('arrowdown') || keys.has('s')) my += 1;
  if (mx !== 0 || my !== 0) {
    const len = Math.hypot(mx, my);
    return { x: mx / len, y: my / len, fromKeys: true };
  }
  if (pointer.held) {
    const dx = pointer.x - moth.x;
    const dy = pointer.y - moth.y;
    const len = Math.hypot(dx, dy);
    if (len > 14) return { x: dx / len, y: dy / len, fromKeys: false };
  }
  return { x: 0, y: 0, fromKeys: false };
}

function tryDash() {
  if (game.state !== 'playing' || moth.dashCooldown > 0) return;
  const input = moveInput();
  let dx = input.x;
  let dy = input.y;
  if (dx === 0 && dy === 0) {
    dx = Math.cos(moth.angle);
    dy = Math.sin(moth.angle);
  }
  moth.vx = dx * DASH_SPEED;
  moth.vy = dy * DASH_SPEED;
  moth.angle = Math.atan2(dy, dx);
  moth.dashTime = DASH_TIME;
  moth.dashCooldown = DASH_COOLDOWN;
  moth.invuln = Math.max(moth.invuln, 0.32);
  soundDash();
  burst(moth.x, moth.y, '#ffd76a', 10, 120);
}

function togglePause() {
  if (game.state === 'playing') {
    game.pausedFrom = 'playing';
    game.state = 'paused';
    announce('Paused.');
  } else if (game.state === 'paused') {
    game.state = 'playing';
    announce('Back to the drift.');
  }
}

function pressStart() {
  if (game.state === 'title' || game.state === 'gameover') {
    startGame();
  }
}

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) {
    e.preventDefault();
  }
  if (k === 'enter') {
    pressStart();
    return;
  }
  if (k === 'p') {
    togglePause();
    return;
  }
  if (k === 'm') {
    audio.muted = !audio.muted;
    return;
  }
  if (k === ' ') {
    if (e.repeat) return;
    if (game.state === 'title' || game.state === 'gameover') pressStart();
    else tryDash();
    return;
  }
  keys.add(k);
});

window.addEventListener('keyup', (e) => {
  keys.delete(e.key.toLowerCase());
});

window.addEventListener('blur', () => {
  keys.clear();
  pointer.held = false;
});

function canvasPoint(e) {
  const rect = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - rect.left) / rect.width) * W,
    y: ((e.clientY - rect.top) / rect.height) * H,
  };
}

canvas.addEventListener('pointerdown', (e) => {
  const p = canvasPoint(e);
  pointer.x = p.x;
  pointer.y = p.y;
  pointer.held = true;
  pointer.downAt = performance.now();
  pointer.downX = p.x;
  pointer.downY = p.y;
  if (game.state === 'title' || game.state === 'gameover') pressStart();
});

canvas.addEventListener('pointermove', (e) => {
  const p = canvasPoint(e);
  pointer.x = p.x;
  pointer.y = p.y;
});

canvas.addEventListener('pointerup', (e) => {
  const p = canvasPoint(e);
  const quick = performance.now() - pointer.downAt < 200;
  const still = Math.hypot(p.x - pointer.downX, p.y - pointer.downY) < 12;
  pointer.held = false;
  if (quick && still && game.state === 'playing') tryDash();
});

canvas.addEventListener('pointerleave', () => {
  pointer.held = false;
});

/* ------------------------------------------------------------ update */

function updateBackground(dt) {
  game.simTime += dt;
  for (const s of stars) s.phase += dt * s.speed;
}

function updateParticles(dt) {
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.vx *= 0.96;
    p.vy *= 0.96;
    p.life -= dt;
    if (p.life <= 0) particles.splice(i, 1);
  }
}

function updateOrbs(dt) {
  for (const o of orbs) {
    o.x += o.vx * dt;
    o.y += o.vy * dt;
    o.rot += o.rotSpeed * dt;
    if (o.x < o.r + 8) {
      o.x = o.r + 8;
      o.vx = Math.abs(o.vx);
    }
    if (o.x > W - o.r - 8) {
      o.x = W - o.r - 8;
      o.vx = -Math.abs(o.vx);
    }
    if (o.y < o.r + 8) {
      o.y = o.r + 8;
      o.vy = Math.abs(o.vy);
    }
    if (o.y > H - o.r - 8) {
      o.y = H - o.r - 8;
      o.vy = -Math.abs(o.vy);
    }
  }
}

function collectSpore(spore) {
  if (game.comboTimer > 0) game.combo = Math.min(game.combo + 1, COMBO_MAX);
  else game.combo = 1;
  game.comboTimer = COMBO_WINDOW;
  game.score += 10 * game.combo;
  game.sporesLeft -= 1;
  burst(spore.x, spore.y, spore.hue === 'gold' ? '#ffd76a' : '#5df2d6', 12, 150);
  soundPickup(game.combo);
  spores.splice(spores.indexOf(spore), 1);
  if (game.sporesLeft <= 0) clearWave();
}

function clearWave() {
  const bonus = 50 * game.wave;
  game.score += bonus;
  game.flash = 1;
  soundWave();
  burst(moth.x, moth.y, '#ffd76a', 26, 220);
  const next = game.wave + 1;
  setupWave(next);
  game.banner = 'WAVE ' + next;
  game.bannerTimer = 2.2;
  announce('Wave ' + next + '. ' + game.sporesNeeded + ' spores to gather.');
}

function hitOrb() {
  game.lives -= 1;
  game.combo = 0;
  game.comboTimer = 0;
  game.shake = 0.4;
  game.flash = 0;
  burst(moth.x, moth.y, '#ff5d7a', 26, 240);
  soundHit();
  if (game.lives <= 0) {
    endGame();
    return;
  }
  resetMoth();
  moth.invuln = HIT_INVULN;
  announce('A void orb caught Pip. ' + game.lives + (game.lives === 1 ? ' life' : ' lives') + ' left.');
}

function endGame() {
  game.state = 'gameover';
  game.gameoverTime = 0;
  game.newBest = game.score > game.best;
  if (game.newBest) {
    game.best = game.score;
    saveBest();
  }
  soundGameOver();
  announce('Game over. Final score ' + game.score + '.');
}

function updatePlaying(dt) {
  if (game.comboTimer > 0) {
    game.comboTimer -= dt;
    if (game.comboTimer <= 0) game.combo = 0;
  }
  if (game.bannerTimer > 0) game.bannerTimer -= dt;
  if (game.shake > 0) game.shake = Math.max(0, game.shake - dt);
  if (game.flash > 0) game.flash = Math.max(0, game.flash - dt * 2.2);
  if (moth.dashCooldown > 0) moth.dashCooldown -= dt;
  if (moth.invuln > 0) moth.invuln -= dt;

  const input = moveInput();
  if (moth.dashTime > 0) {
    moth.dashTime -= dt;
  } else {
    const targetVx = input.x * MOTH_SPEED;
    const targetVy = input.y * MOTH_SPEED;
    moth.vx += (targetVx - moth.vx) * Math.min(1, dt * 10);
    moth.vy += (targetVy - moth.vy) * Math.min(1, dt * 10);
  }
  moth.x += moth.vx * dt;
  moth.y += moth.vy * dt;
  moth.x = Math.max(20, Math.min(W - 20, moth.x));
  moth.y = Math.max(20, Math.min(H - 20, moth.y));
  if (Math.hypot(moth.vx, moth.vy) > 30) {
    moth.angle = Math.atan2(moth.vy, moth.vx);
  }
  moth.wing += dt * (moth.dashTime > 0 ? 34 : 16);
  if (moth.dashTime > 0) {
    moth.trail.push({ x: moth.x, y: moth.y, angle: moth.angle, life: 0.28 });
  }
  for (let i = moth.trail.length - 1; i >= 0; i--) {
    moth.trail[i].life -= dt;
    if (moth.trail[i].life <= 0) moth.trail.splice(i, 1);
  }

  updateOrbs(dt);

  for (let i = spores.length - 1; i >= 0; i--) {
    const s = spores[i];
    if (Math.hypot(s.x - moth.x, s.y - moth.y) < s.r + 16) {
      collectSpore(s);
      if (game.state !== 'playing') return;
    }
  }

  if (moth.invuln <= 0) {
    for (const o of orbs) {
      if (Math.hypot(o.x - moth.x, o.y - moth.y) < o.r + 13) {
        hitOrb();
        return;
      }
    }
  }
}

function updateTitle(dt) {
  updateOrbs(dt);
  moth.wing += dt * 10;
  moth.y = H - 150 + Math.sin(game.simTime * 1.4) * 12;
  moth.angle = -Math.PI / 2 + Math.sin(game.simTime * 0.7) * 0.15;
}

function update(dt) {
  updateBackground(dt);
  updateParticles(dt);
  if (game.state === 'playing') updatePlaying(dt);
  else if (game.state === 'title') updateTitle(dt);
  else if (game.state === 'gameover') game.gameoverTime += dt;
}

/* ------------------------------------------------------------ drawing */

function drawBackground() {
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#0a0618');
  g.addColorStop(0.55, '#12082a');
  g.addColorStop(1, '#0a0618');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);

  for (const n of nebulae) {
    const rg = ctx.createRadialGradient(n.x, n.y, 0, n.x, n.y, n.r);
    rg.addColorStop(0, 'hsla(' + n.hue + ', 70%, 45%, 0.20)');
    rg.addColorStop(1, 'hsla(' + n.hue + ', 70%, 45%, 0)');
    ctx.fillStyle = rg;
    ctx.fillRect(n.x - n.r, n.y - n.r, n.r * 2, n.r * 2);
  }

  for (const s of stars) {
    const a = 0.25 + 0.55 * (0.5 + 0.5 * Math.sin(s.phase));
    ctx.globalAlpha = a;
    ctx.fillStyle = '#dfe6ff';
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawSpore(s) {
  const pulse = 1 + 0.18 * Math.sin(game.simTime * 3 + s.phase);
  const r = s.r * pulse;
  const color = s.hue === 'gold' ? '#ffd76a' : '#5df2d6';
  ctx.save();
  ctx.shadowColor = color;
  ctx.shadowBlur = 16;
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(s.x, s.y, r, 0, TAU);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  ctx.beginPath();
  ctx.arc(s.x - r * 0.25, s.y - r * 0.25, r * 0.35, 0, TAU);
  ctx.fill();
  // Four-point sparkle.
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(s.x - r - 7, s.y);
  ctx.lineTo(s.x - r + 2, s.y);
  ctx.moveTo(s.x + r - 2, s.y);
  ctx.lineTo(s.x + r + 7, s.y);
  ctx.moveTo(s.x, s.y - r - 7);
  ctx.lineTo(s.x, s.y - r + 2);
  ctx.moveTo(s.x, s.y + r - 2);
  ctx.lineTo(s.x, s.y + r + 7);
  ctx.stroke();
  ctx.restore();
}

function drawOrb(o) {
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.rot);
  // Spikes.
  ctx.fillStyle = '#7b2fbe';
  for (let i = 0; i < o.spikes; i++) {
    const a = (i / o.spikes) * TAU;
    ctx.save();
    ctx.rotate(a);
    ctx.beginPath();
    ctx.moveTo(o.r * 0.7, -o.r * 0.28);
    ctx.lineTo(o.r + 9, 0);
    ctx.lineTo(o.r * 0.7, o.r * 0.28);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
  }
  // Body: dark violet with a hot rim and a sullen core.
  const body = ctx.createRadialGradient(-o.r * 0.3, -o.r * 0.3, 1, 0, 0, o.r);
  body.addColorStop(0, '#5b2a86');
  body.addColorStop(0.7, '#2a0f3d');
  body.addColorStop(1, '#160826');
  ctx.shadowColor = '#a64df0';
  ctx.shadowBlur = 14;
  ctx.fillStyle = body;
  ctx.beginPath();
  ctx.arc(0, 0, o.r, 0, TAU);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(196, 120, 255, 0.8)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.fillStyle = '#ff4d6d';
  ctx.beginPath();
  ctx.arc(0, 0, o.r * 0.3, 0, TAU);
  ctx.fill();
  ctx.restore();
}

function drawMoth() {
  // Dash afterimages.
  for (const t of moth.trail) {
    ctx.save();
    ctx.globalAlpha = Math.max(0, t.life / 0.28) * 0.35;
    ctx.translate(t.x, t.y);
    ctx.rotate(t.angle);
    ctx.fillStyle = '#ffb347';
    ctx.beginPath();
    ctx.ellipse(0, 0, 15, 9, 0, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  const blink = moth.invuln > 0 && Math.floor(game.simTime * 14) % 2 === 0;
  ctx.save();
  ctx.translate(moth.x, moth.y);
  ctx.rotate(moth.angle);
  if (blink) ctx.globalAlpha = 0.35;

  // Wings, flapping.
  const flap = Math.sin(moth.wing) * 0.55;
  ctx.fillStyle = '#ffcf5c';
  ctx.shadowColor = '#ffb347';
  ctx.shadowBlur = 18;
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.translate(-2, side * 6);
    ctx.rotate(side * (0.5 + flap * 0.5));
    ctx.beginPath();
    ctx.ellipse(-6, side * 8, 13, 8, side * 0.5, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  // Body.
  ctx.fillStyle = '#ff9d2e';
  ctx.beginPath();
  ctx.ellipse(0, 0, 14, 7, 0, 0, TAU);
  ctx.fill();
  ctx.shadowBlur = 0;
  // Head lamp and eyes.
  ctx.fillStyle = '#fff3c4';
  ctx.beginPath();
  ctx.arc(11, 0, 4.5, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#241303';
  ctx.beginPath();
  ctx.arc(12, -2.2, 1.4, 0, TAU);
  ctx.arc(12, 2.2, 1.4, 0, TAU);
  ctx.fill();
  // Antennae.
  ctx.strokeStyle = '#ffcf5c';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(12, -3);
  ctx.quadraticCurveTo(20, -9, 23, -7);
  ctx.moveTo(12, 3);
  ctx.quadraticCurveTo(20, 9, 23, 7);
  ctx.stroke();
  ctx.restore();
}

function drawParticles() {
  for (const p of particles) {
    ctx.globalAlpha = Math.max(0, p.life / p.max);
    ctx.fillStyle = p.color;
    ctx.beginPath();
    ctx.arc(p.x, p.y, p.size, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

function drawHeart(x, y, size, filled) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(size / 16, size / 16);
  ctx.beginPath();
  ctx.moveTo(0, 5);
  ctx.bezierCurveTo(-9, -3, -6, -11, 0, -5);
  ctx.bezierCurveTo(6, -11, 9, -3, 0, 5);
  ctx.closePath();
  if (filled) {
    ctx.fillStyle = '#ff5d7a';
    ctx.shadowColor = '#ff5d7a';
    ctx.shadowBlur = 8;
    ctx.fill();
  } else {
    ctx.strokeStyle = 'rgba(255, 93, 122, 0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
  }
  ctx.restore();
}

function drawHud() {
  // Score, big and top-centre.
  ctx.save();
  ctx.textAlign = 'center';
  ctx.textBaseline = 'alphabetic';
  ctx.shadowColor = '#ffb347';
  ctx.shadowBlur = 14;
  ctx.fillStyle = '#fff7e0';
  ctx.font = "bold 36px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText(String(game.score).padStart(6, '0'), W / 2, 42);
  ctx.shadowBlur = 0;
  if (game.combo > 1) {
    ctx.fillStyle = game.combo >= 6 ? '#ff9d2e' : '#ffd76a';
    ctx.font = "bold 18px 'Trebuchet MS', Verdana, sans-serif";
    ctx.fillText('COMBO ×' + game.combo, W / 2, 68);
  }

  // Lives, top-left, with the dash bar beneath.
  ctx.textAlign = 'left';
  for (let i = 0; i < 3; i++) {
    drawHeart(30 + i * 28, 32, 15, i < game.lives);
  }
  const barW = 92;
  const barX = 20;
  const barY = 50;
  const frac = moth.dashCooldown > 0 ? 1 - moth.dashCooldown / DASH_COOLDOWN : 1;
  ctx.fillStyle = 'rgba(255,255,255,0.14)';
  ctx.fillRect(barX, barY, barW, 7);
  ctx.fillStyle = frac >= 1 ? '#5df2d6' : '#2f9d8a';
  ctx.fillRect(barX, barY, barW * frac, 7);
  ctx.fillStyle = 'rgba(255,255,255,0.55)';
  ctx.font = "11px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('DASH', barX, barY + 20);

  // Wave, top-right, with spores left beneath.
  ctx.textAlign = 'right';
  ctx.fillStyle = '#e8ddff';
  ctx.font = "bold 22px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('WAVE ' + game.wave, W - 22, 36);
  ctx.fillStyle = '#b9a8e0';
  ctx.font = "15px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('SPORES ' + game.sporesLeft + ' LEFT', W - 22, 60);

  // Best, small at bottom centre.
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.font = "13px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('BEST ' + String(game.best).padStart(6, '0'), W / 2, H - 16);
  ctx.restore();
}

function drawBanner() {
  if (game.bannerTimer <= 0) return;
  const a = Math.min(1, game.bannerTimer / 0.5);
  ctx.save();
  ctx.globalAlpha = a;
  ctx.textAlign = 'center';
  ctx.shadowColor = '#ffd76a';
  ctx.shadowBlur = 22;
  ctx.fillStyle = '#fff7e0';
  ctx.font = "bold 52px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText(game.banner, W / 2, H / 2 - 130);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#e8ddff';
  ctx.font = "18px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('GATHER ' + game.sporesNeeded + ' SPORES', W / 2, H / 2 - 98);
  ctx.restore();
}

function dimScreen(alpha) {
  ctx.fillStyle = 'rgba(5, 2, 14, ' + alpha + ')';
  ctx.fillRect(0, 0, W, H);
}

function drawTitle() {
  dimScreen(0.45);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.shadowColor = '#ffb347';
  ctx.shadowBlur = 30;
  ctx.fillStyle = '#fff3c4';
  ctx.font = "bold 84px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('LUMEN DRIFT', W / 2, 240);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#e8ddff';
  ctx.font = "20px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('Pilot Pip the light-moth through the Ember Nebula.', W / 2, 282);
  ctx.fillText('Gather star-spores. Dodge the void orbs. Chase the high score.', W / 2, 312);

  ctx.fillStyle = '#b9a8e0';
  ctx.font = "16px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('WASD / ARROWS or hold the pointer to fly  ·  SPACE or tap to dash', W / 2, 372);
  ctx.fillText('P pause  ·  M mute', W / 2, 398);

  const pulse = 0.55 + 0.45 * Math.sin(game.simTime * 3.2);
  ctx.globalAlpha = pulse;
  ctx.fillStyle = '#ffd76a';
  ctx.font = "bold 24px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('PRESS ENTER OR CLICK TO PLAY', W / 2, 462);
  ctx.globalAlpha = 1;
  if (game.best > 0) {
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.font = "16px 'Trebuchet MS', Verdana, sans-serif";
    ctx.fillText('BEST ' + String(game.best).padStart(6, '0'), W / 2, 500);
  }
  ctx.restore();
}

function drawPaused() {
  dimScreen(0.55);
  ctx.save();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff7e0';
  ctx.font = "bold 56px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('PAUSED', W / 2, H / 2 - 8);
  ctx.fillStyle = '#b9a8e0';
  ctx.font = "18px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('Press P to keep drifting', W / 2, H / 2 + 34);
  ctx.restore();
}

function drawGameOver() {
  const t = Math.min(1, game.gameoverTime / 0.5);
  dimScreen(0.6 * t);
  ctx.save();
  ctx.globalAlpha = t;
  ctx.textAlign = 'center';
  ctx.shadowColor = '#ff5d7a';
  ctx.shadowBlur = 26;
  ctx.fillStyle = '#ffe9ec';
  ctx.font = "bold 72px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('GAME OVER', W / 2, 236);
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#fff7e0';
  ctx.font = "bold 30px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('FINAL SCORE  ' + String(game.score).padStart(6, '0'), W / 2, 300);
  ctx.fillStyle = '#e8ddff';
  ctx.font = "20px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('WAVE REACHED  ' + game.wave, W / 2, 340);
  if (game.newBest) {
    ctx.fillStyle = '#ffd76a';
    ctx.font = "bold 24px 'Trebuchet MS', Verdana, sans-serif";
    ctx.fillText('NEW BEST SCORE!', W / 2, 384);
  }
  const pulse = 0.55 + 0.45 * Math.sin(game.simTime * 3.2);
  ctx.globalAlpha = t * pulse;
  ctx.fillStyle = '#ffd76a';
  ctx.font = "bold 22px 'Trebuchet MS', Verdana, sans-serif";
  ctx.fillText('PRESS ENTER TO FLY AGAIN', W / 2, 448);
  ctx.restore();
}

function render() {
  ctx.save();
  if (game.shake > 0) {
    const m = game.shake * 22;
    ctx.translate(rand(-m, m), rand(-m, m));
  }
  drawBackground();
  for (const s of spores) drawSpore(s);
  for (const o of orbs) drawOrb(o);
  drawMoth();
  drawParticles();
  if (game.flash > 0) {
    ctx.fillStyle = 'rgba(255, 240, 190, ' + (game.flash * 0.25) + ')';
    ctx.fillRect(0, 0, W, H);
  }
  ctx.restore();

  if (game.state === 'playing' || game.state === 'paused') {
    drawHud();
    drawBanner();
  }
  if (game.state === 'title') drawTitle();
  else if (game.state === 'paused') drawPaused();
  else if (game.state === 'gameover') {
    drawHud();
    drawGameOver();
  }
}

/* ------------------------------------------------------------ autopilot */

/* The scripted pilot the ?shot= modes use: it flies the real game, so a
 * screenshot is a render of actual play, not a staged picture. It chases
 * the nearest spore and veers off any orb that gets too close, dashing
 * when one is right on top of it. */
function autopilot() {
  keys.clear();
  pointer.held = false;
  if (game.state !== 'playing') return;
  let tx = moth.x;
  let ty = moth.y;
  let fleeing = false;
  for (const o of orbs) {
    const d = Math.hypot(o.x - moth.x, o.y - moth.y);
    if (d < 110) {
      const away = Math.atan2(moth.y - o.y, moth.x - o.x);
      tx = moth.x + Math.cos(away) * 200;
      ty = moth.y + Math.sin(away) * 200;
      fleeing = true;
      if (d < 58) tryDash();
      break;
    }
  }
  if (!fleeing && spores.length > 0) {
    let bestSpore = spores[0];
    let bestD = Infinity;
    for (const s of spores) {
      const d = Math.hypot(s.x - moth.x, s.y - moth.y);
      if (d < bestD) {
        bestD = d;
        bestSpore = s;
      }
    }
    tx = bestSpore.x;
    ty = bestSpore.y;
  }
  // Steer by pretending a key is held: the same path real input takes.
  const dx = tx - moth.x;
  const dy = ty - moth.y;
  const len = Math.hypot(dx, dy);
  if (len > 8) {
    const nx = dx / len;
    const ny = dy / len;
    if (nx < -0.4) keys.add('a');
    if (nx > 0.4) keys.add('d');
    if (ny < -0.4) keys.add('w');
    if (ny > 0.4) keys.add('s');
  }
}

/* The game-over shot's second act: stop collecting and fly straight into
 * the nearest orb until the lives run out. */
function autopilotSeekOrb() {
  keys.clear();
  pointer.held = false;
  if (game.state !== 'playing' || orbs.length === 0) return;
  let nearest = orbs[0];
  let bestD = Infinity;
  for (const o of orbs) {
    const d = Math.hypot(o.x - moth.x, o.y - moth.y);
    if (d < bestD) {
      bestD = d;
      nearest = o;
    }
  }
  const dx = nearest.x - moth.x;
  const dy = nearest.y - moth.y;
  const len = Math.hypot(dx, dy);
  if (len > 4) {
    if (dx / len < -0.4) keys.add('a');
    if (dx / len > 0.4) keys.add('d');
    if (dy / len < -0.4) keys.add('w');
    if (dy / len > 0.4) keys.add('s');
  }
}

/* Run `steps` fixed steps of the given pilot. Returns false if the game
 * ended before the steps ran out. */
function runSteps(steps, pilot) {
  for (let i = 0; i < steps; i++) {
    if (game.state !== 'playing') return false;
    if (pilot) pilot();
    update(STEP);
  }
  return game.state === 'playing';
}

/* ------------------------------------------------------------ shots */

/* Each shot mode builds its frame from a fresh seeded world. Retries with
 * the next seed when a run ends early, so the result is deterministic for
 * the seed in the URL and still lands on the frame the shot promises. */
function shotTitle(seed) {
  rng = mulberry32(seed);
  game.simTime = 0;
  buildBackdrop();
  buildAttractField();
  game.state = 'title';
  for (let i = 0; i < 240; i++) update(STEP);
  return { seed, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
}

function shotAction(seed) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const s = seed + attempt;
    rng = mulberry32(s);
    game.simTime = 0;
    buildBackdrop();
    startGame();
    // Nine seconds of real play, or stop once the score reads well.
    for (let i = 0; i < 540 && game.state === 'playing'; i++) {
      autopilot();
      update(STEP);
      if (game.score >= 120 && i > 240) break;
    }
    if (game.state === 'playing' && game.score > 0) {
      return { seed: s, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
    }
  }
  return { seed, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
}

function shotWave(seed) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const s = seed + attempt;
    rng = mulberry32(s);
    game.simTime = 0;
    buildBackdrop();
    startGame();
    let reached = false;
    for (let i = 0; i < 60 * 150 && game.state === 'playing'; i++) {
      autopilot();
      update(STEP);
      if (game.wave >= 3) {
        reached = true;
        break;
      }
    }
    if (reached) {
      // A few seconds into wave 3: spores on the field, orbs closing in.
      for (let i = 0; i < 200 && game.state === 'playing'; i++) {
        autopilot();
        update(STEP);
      }
      if (game.state === 'playing') {
        return { seed: s, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
      }
    }
  }
  return { seed, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
}

function shotGameOver(seed) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const s = seed + attempt;
    rng = mulberry32(s);
    game.simTime = 0;
    buildBackdrop();
    startGame();
    // Gather a little score first, then fly into the orbs.
    runSteps(240, autopilot);
    if (game.state !== 'playing') continue;
    for (let i = 0; i < 60 * 40 && game.state === 'playing'; i++) {
      autopilotSeekOrb();
      update(STEP);
    }
    if (game.state === 'gameover') {
      for (let i = 0; i < 40; i++) update(STEP);
      return { seed: s, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
    }
  }
  return { seed, state: game.state, score: game.score, wave: game.wave, lives: game.lives };
}

function runShotMode(shot, seed) {
  let info;
  if (shot === 'title') info = shotTitle(seed);
  else if (shot === 'action') info = shotAction(seed);
  else if (shot === 'wave') info = shotWave(seed);
  else if (shot === 'gameover') info = shotGameOver(seed);
  else return false;
  render();
  window.__shotInfo = info;
  window.__shotReady = true;
  return true;
}

/* ------------------------------------------------------------ main loop */

let lastTime = 0;
let accumulator = 0;

function frame(time) {
  const dtMs = Math.min(100, time - lastTime);
  lastTime = time;
  accumulator += dtMs / 1000;
  let guard = 0;
  while (accumulator >= STEP && guard < 5) {
    update(STEP);
    accumulator -= STEP;
    guard++;
  }
  if (guard === 5) accumulator = 0;
  render();
  requestAnimationFrame(frame);
}

/* ------------------------------------------------------------ boot */

function boot() {
  loadBest();
  const params = new URLSearchParams(window.location.search);
  const shot = params.get('shot');
  const seed = Number(params.get('seed') || '1') || 1;
  if (shot) {
    // Screenshot mode: no animation loop, no audio, one frozen frame.
    audio.muted = true;
    runShotMode(shot, seed);
    return;
  }
  buildBackdrop();
  buildAttractField();
  game.state = 'title';
  requestAnimationFrame((t) => {
    lastTime = t;
    requestAnimationFrame(frame);
  });
}

boot();

// A read-only handle for automated play-tests (does the moth move when a
// key is held? is the game really in the playing state?). It changes
// nothing about the game itself.
window.__lumen = { game, moth };
