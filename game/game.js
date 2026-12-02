// Lumen Drift — an original arcade game.
// You are Pip, a little light-moth in the Ember Nebula. Gather glowing
// star-spores for points (chain pickups to raise the combo), dodge the
// spiked void orbs, clear waves, and chase the high score. Dash with Space.
// No external assets: every sprite is drawn on the canvas, every sound is
// a WebAudio oscillator. Runs offline in desktop Chrome, keyboard + mouse.
//
// Deterministic screenshots: ?seed=N seeds every random choice and
// ?shot=title|action|wave|gameover runs the real game in fixed 1/60 s steps
// with a scripted autopilot, draws one frozen frame and sets
// window.__shotReady = true, so the same seed always renders the same bytes.

'use strict';

const W = 960;
const H = 640;

const params = new URLSearchParams(location.search);
const SEED = (parseInt(params.get('seed') || '20261201', 10) || 20261201) >>> 0;
const SHOT = params.get('shot'); // null in normal play

// Seeded RNG (mulberry32): the only source of randomness in the game, so a
// screenshot run with the same seed is byte-identical every time.
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const rand = (lo, hi) => lo + rng() * (hi - lo);
const pick = (arr) => arr[Math.floor(rng() * arr.length)];
// Deterministic pseudo-random from a tick value (used for screen shake so
// rendering never consumes the shared RNG stream).
const hash1 = (n) => {
  const s = Math.sin(n * 12.9898) * 43758.5453;
  return s - Math.floor(s);
};

const TAU = Math.PI * 2;
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const dist = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by);

// ---------------------------------------------------------------- state ---

const S = {
  state: 'title', // title | playing | paused | gameover
  tick: 0,
  score: 0,
  best: 0,
  lives: 3,
  wave: 1,
  combo: 0,
  comboTimer: 0, // seconds left to keep the combo alive
  sporesLeft: 0, // spores still to collect to clear this wave
  spores: [],
  orbs: [],
  particles: [],
  shake: 0,
  banner: '',
  bannerT: 0,
  muted: false,
  newBest: false,
  player: null,
  stars: [],
  blobs: [],
  keys: {},
  pointer: { x: W / 2, y: H / 2, down: false },
  auto: null, // autopilot mode in ?shot runs: 'action' | 'wave' | 'gameover'
  autoPhase: 0,
};

function freshPlayer() {
  return {
    x: W / 2, y: H / 2, vx: 0, vy: 0,
    angle: -Math.PI / 2, // facing up
    invuln: 0, // seconds of post-hit / dash protection
    dashT: 0, // seconds of dash burst left
    dashCd: 0, // seconds until the next dash
    dashX: 0, dashY: -1, // dash direction
    trail: [], // recent positions, drawn as a fading dash trail
  };
}

// Fixed scenery, drawn from the seeded RNG so every run looks the same.
function buildScenery() {
  S.stars = [];
  for (let i = 0; i < 130; i++) {
    S.stars.push({
      x: rand(0, W), y: rand(0, H),
      r: rand(0.6, 2.1), phase: rand(0, TAU), speed: rand(0.02, 0.09),
    });
  }
  S.blobs = [];
  const hues = [190, 220, 260, 290, 315, 180, 240, 280];
  for (let i = 0; i < 8; i++) {
    S.blobs.push({
      x: rand(60, W - 60), y: rand(60, H - 60),
      r: rand(120, 260), hue: hues[i % hues.length],
      dx: rand(-6, 6), dy: rand(-5, 5), phase: rand(0, TAU),
    });
  }
}

function spawnSpore() {
  for (let tries = 0; tries < 40; tries++) {
    const x = rand(40, W - 40);
    const y = rand(70, H - 40);
    if (dist(x, y, S.player.x, S.player.y) < 130) continue;
    if (S.orbs.some((o) => dist(x, y, o.x, o.y) < 70)) continue;
    S.spores.push({
      x, y, r: rand(9, 12), phase: rand(0, TAU),
      hue: pick(['gold', 'teal', 'gold', 'teal', 'rose']),
    });
    return;
  }
  S.spores.push({ x: rand(60, W - 60), y: rand(90, H - 60), r: 10, phase: 0, hue: 'gold' });
}

function spawnOrb() {
  const edge = Math.floor(rng() * 4);
  let x, y;
  if (edge === 0) { x = rand(0, W); y = 30; }
  else if (edge === 1) { x = rand(0, W); y = H - 30; }
  else if (edge === 2) { x = 30; y = rand(0, H); }
  else { x = W - 30; y = rand(0, H); }
  const ang = Math.atan2(H / 2 - y, W / 2 - x) + rand(-0.7, 0.7);
  const speed = 42 + S.wave * 9 + rand(0, 34);
  S.orbs.push({
    x, y, vx: Math.cos(ang) * speed, vy: Math.sin(ang) * speed,
    r: rand(15, 21), rot: rand(0, TAU), spin: rand(-1.4, 1.4),
  });
}

function startWave(n) {
  S.wave = n;
  S.sporesLeft = 6 + 2 * n;
  S.spores = [];
  const onField = Math.min(6, S.sporesLeft);
  for (let i = 0; i < onField; i++) spawnSpore();
  S.orbs = [];
  const orbCount = Math.min(3 + n, 12);
  for (let i = 0; i < orbCount; i++) spawnOrb();
  S.banner = 'WAVE ' + n;
  S.bannerT = 2.2;
}

function startGame() {
  S.score = 0;
  S.lives = 3;
  S.combo = 0;
  S.comboTimer = 0;
  S.newBest = false;
  S.player = freshPlayer();
  S.particles = [];
  S.shake = 0;
  S.state = 'playing';
  startWave(1);
}

function gameOver() {
  S.state = 'gameover';
  if (S.score > S.best) {
    S.best = S.score;
    S.newBest = true;
    if (!SHOT) {
      try { localStorage.setItem('lumen-drift-best', String(S.best)); } catch (e) { /* private mode */ }
    }
  }
}

// ----------------------------------------------------------------- audio ---

let audioCtx = null;
function audio() {
  if (SHOT || S.muted) return null;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') void audioCtx.resume();
    return audioCtx;
  } catch (e) { return null; }
}
function tone(freq, dur, type, vol, slideTo) {
  const ctx = audio();
  if (!ctx) return;
  try {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, ctx.currentTime);
    if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, ctx.currentTime + dur);
    gain.gain.setValueAtTime(vol, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + dur);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + dur);
  } catch (e) { /* audio is garnish, never fatal */ }
}
const sfxPickup = () => tone(520 + Math.min(S.combo, 8) * 70, 0.12, 'sine', 0.16, 940 + Math.min(S.combo, 8) * 70);
const sfxDash = () => tone(300, 0.18, 'sawtooth', 0.08, 720);
const sfxHit = () => tone(140, 0.35, 'square', 0.2, 55);
const sfxWave = () => { [523, 659, 784, 1047].forEach((f, i) => setTimeout(() => tone(f, 0.16, 'triangle', 0.14), i * 90)); };
const sfxOver = () => { [392, 330, 262, 196].forEach((f, i) => setTimeout(() => tone(f, 0.3, 'triangle', 0.14), i * 160)); };

// -------------------------------------------------------------- particles ---

function burst(x, y, color, n, speed) {
  for (let i = 0; i < n; i++) {
    const a = rand(0, TAU);
    const v = rand(speed * 0.3, speed);
    S.particles.push({
      x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v,
      life: rand(0.35, 0.8), max: 0.8, r: rand(2, 5), color,
    });
  }
}

// ------------------------------------------------------------------ input ---

function inputDir() {
  let x = 0, y = 0;
  if (S.keys['arrowleft'] || S.keys['a']) x -= 1;
  if (S.keys['arrowright'] || S.keys['d']) x += 1;
  if (S.keys['arrowup'] || S.keys['w']) y -= 1;
  if (S.keys['arrowdown'] || S.keys['s']) y += 1;
  if (x === 0 && y === 0 && S.pointer.down) {
    const dx = S.pointer.x - S.player.x;
    const dy = S.pointer.y - S.player.y;
    const d = Math.hypot(dx, dy);
    if (d > 12) { x = dx / d; y = dy / d; }
  }
  if (x === 0 && y === 0 && S.auto) return autoDir();
  const len = Math.hypot(x, y);
  return len > 0 ? { x: x / len, y: y / len } : null;
}

// Scripted autopilot used only by ?shot runs: chase the nearest spore,
// steer clear of orbs, and (gameover mode) steer into the nearest orb.
function autoDir() {
  const p = S.player;
  if (S.auto === 'gameover' && S.autoPhase === 1) {
    let bestOrb = null, bestD = Infinity;
    for (const o of S.orbs) {
      const d = dist(p.x, p.y, o.x, o.y);
      if (d < bestD) { bestD = d; bestOrb = o; }
    }
    if (bestOrb) {
      const d = Math.max(1, bestD);
      return { x: (bestOrb.x - p.x) / d, y: (bestOrb.y - p.y) / d };
    }
    return null;
  }
  let target = null, bestD = Infinity;
  for (const s of S.spores) {
    const d = dist(p.x, p.y, s.x, s.y);
    if (d < bestD) { bestD = d; target = s; }
  }
  let x = 0, y = 0;
  if (target && bestD > 1) { x = (target.x - p.x) / bestD; y = (target.y - p.y) / bestD; }
  for (const o of S.orbs) {
    const d = dist(p.x, p.y, o.x, o.y);
    if (d < 120) {
      const push = (120 - d) / 120;
      x += ((p.x - o.x) / Math.max(1, d)) * push * 1.6;
      y += ((p.y - o.y) / Math.max(1, d)) * push * 1.6;
    }
  }
  const len = Math.hypot(x, y);
  return len > 0 ? { x: x / len, y: y / len } : null;
}

function tryDash() {
  const p = S.player;
  if (!p || S.state !== 'playing' || p.dashCd > 0) return;
  const dir = inputDir() || { x: Math.cos(p.angle), y: Math.sin(p.angle) };
  p.dashX = dir.x; p.dashY = dir.y;
  p.dashT = 0.22;
  p.dashCd = 1.15;
  p.invuln = Math.max(p.invuln, 0.3);
  sfxDash();
  burst(p.x, p.y, '#ffd76a', 8, 120);
}

// ------------------------------------------------------------------ update ---

function step(dt) {
  S.tick++;
  if (S.bannerT > 0) S.bannerT -= dt;
  if (S.shake > 0) S.shake = Math.max(0, S.shake - dt * 26);
  for (const pt of S.particles) {
    pt.x += pt.vx * dt; pt.y += pt.vy * dt;
    pt.vx *= 0.96; pt.vy *= 0.96; pt.life -= dt;
  }
  S.particles = S.particles.filter((pt) => pt.life > 0);
  if (S.state !== 'playing') return;

  const p = S.player;
  if (p.invuln > 0) p.invuln -= dt;
  if (p.dashCd > 0) p.dashCd -= dt;
  if (S.comboTimer > 0) {
    S.comboTimer -= dt;
    if (S.comboTimer <= 0) S.combo = 0;
  }

  const dir = inputDir();
  if (p.dashT > 0) {
    p.dashT -= dt;
    p.vx = p.dashX * 640; p.vy = p.dashY * 640;
    p.trail.push({ x: p.x, y: p.y, life: 0.3 });
  } else if (dir) {
    p.vx = dir.x * 260; p.vy = dir.y * 260;
    p.angle = Math.atan2(dir.y, dir.x);
  } else {
    p.vx *= 0.82; p.vy *= 0.82;
  }
  p.x = clamp(p.x + p.vx * dt, 22, W - 22);
  p.y = clamp(p.y + p.vy * dt, 22, H - 22);
  for (const t of p.trail) t.life -= dt;
  p.trail = p.trail.filter((t) => t.life > 0);

  // Spores bob gently; pickups chain the combo.
  for (let i = S.spores.length - 1; i >= 0; i--) {
    const s = S.spores[i];
    if (dist(p.x, p.y, s.x, s.y) < 26) {
      S.spores.splice(i, 1);
      S.combo = Math.min(S.combo + 1, 8);
      S.comboTimer = 2.5;
      S.score += 10 * Math.max(1, S.combo);
      S.sporesLeft--;
      burst(s.x, s.y, s.hue === 'gold' ? '#ffd76a' : s.hue === 'teal' ? '#5ef2d6' : '#ff8fb0', 12, 160);
      sfxPickup();
      if (S.sporesLeft <= 0) {
        S.score += 50 * S.wave;
        sfxWave();
        startWave(S.wave + 1);
        return;
      }
      const want = Math.min(6, S.sporesLeft);
      if (S.spores.length < want) spawnSpore();
    }
  }

  // Orbs drift and bounce; a hit costs a life.
  for (const o of S.orbs) {
    o.x += o.vx * dt; o.y += o.vy * dt; o.rot += o.spin * dt;
    if (o.x < o.r + 4) { o.x = o.r + 4; o.vx = Math.abs(o.vx); }
    if (o.x > W - o.r - 4) { o.x = W - o.r - 4; o.vx = -Math.abs(o.vx); }
    if (o.y < o.r + 4) { o.y = o.r + 4; o.vy = Math.abs(o.vy); }
    if (o.y > H - o.r - 4) { o.y = H - o.r - 4; o.vy = -Math.abs(o.vy); }
    if (p.invuln <= 0 && dist(p.x, p.y, o.x, o.y) < o.r + 13) {
      S.lives--;
      S.shake = 14;
      S.combo = 0; S.comboTimer = 0;
      burst(p.x, p.y, '#ff5d73', 22, 240);
      sfxHit();
      if (S.lives <= 0) { sfxOver(); gameOver(); return; }
      p.x = W / 2; p.y = H / 2; p.vx = 0; p.vy = 0; p.trail = [];
      p.invuln = 1.6;
    }
  }
}

// ------------------------------------------------------------------ drawing ---

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');

function drawHeart(x, y, s, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(s, s);
  ctx.beginPath();
  ctx.moveTo(0, 4);
  ctx.bezierCurveTo(-7, -3, -4, -9, 0, -4);
  ctx.bezierCurveTo(4, -9, 7, -3, 0, 4);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.restore();
}

function drawMoth(p) {
  const flap = Math.sin(S.tick * 0.45) * 0.55;
  ctx.save();
  ctx.translate(p.x, p.y);
  ctx.rotate(p.angle + Math.PI / 2);
  if (p.invuln > 0 && S.state === 'playing' && Math.floor(S.tick / 4) % 2 === 0) ctx.globalAlpha = 0.35;
  ctx.shadowColor = '#ffb347';
  ctx.shadowBlur = 22;
  // Wings, flapping.
  ctx.fillStyle = '#ffcf5e';
  for (const side of [-1, 1]) {
    ctx.save();
    ctx.rotate(side * flap * 0.5);
    ctx.beginPath();
    ctx.ellipse(side * 11, -2, 11, 17, side * 0.5, 0, TAU);
    ctx.fill();
    ctx.restore();
  }
  // Body.
  ctx.shadowBlur = 0;
  ctx.fillStyle = '#ffb347';
  ctx.beginPath();
  ctx.ellipse(0, 0, 6.5, 15, 0, 0, TAU);
  ctx.fill();
  ctx.fillStyle = '#7a4a12';
  ctx.beginPath();
  ctx.ellipse(0, -8, 4.5, 5, 0, 0, TAU);
  ctx.fill();
  // Antennae + eyes.
  ctx.strokeStyle = '#ffcf5e';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(-2, -12); ctx.quadraticCurveTo(-7, -20, -10, -22);
  ctx.moveTo(2, -12); ctx.quadraticCurveTo(7, -20, 10, -22);
  ctx.stroke();
  ctx.fillStyle = '#1a0b00';
  ctx.beginPath(); ctx.arc(-2.5, -9, 1.6, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.arc(2.5, -9, 1.6, 0, TAU); ctx.fill();
  ctx.restore();
}

function drawOrb(o) {
  ctx.save();
  ctx.translate(o.x, o.y);
  ctx.rotate(o.rot);
  ctx.shadowColor = '#b14bff';
  ctx.shadowBlur = 16;
  ctx.fillStyle = '#3d1470';
  ctx.beginPath();
  const spikes = 9;
  for (let i = 0; i < spikes * 2; i++) {
    const a = (i / (spikes * 2)) * TAU;
    const r = i % 2 === 0 ? o.r + 7 : o.r - 2;
    const px = Math.cos(a) * r, py = Math.sin(a) * r;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = '#d98cff';
  ctx.lineWidth = 2;
  ctx.stroke();
  ctx.fillStyle = '#e9b8ff';
  ctx.beginPath(); ctx.arc(0, 0, o.r * 0.32, 0, TAU); ctx.fill();
  ctx.fillStyle = '#12041f';
  ctx.beginPath(); ctx.arc(-2, -1, 2.2, 0, TAU); ctx.fill();
  ctx.beginPath(); ctx.arc(3, 1, 2.2, 0, TAU); ctx.fill();
  ctx.restore();
}

function render() {
  ctx.save();
  if (S.shake > 0) {
    const m = S.shake;
    ctx.translate((hash1(S.tick * 3.1) - 0.5) * m, (hash1(S.tick * 7.7) - 0.5) * m);
  }

  // Sky: near-black violet gradient.
  const sky = ctx.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#0a0618');
  sky.addColorStop(0.55, '#150a2e');
  sky.addColorStop(1, '#08040f');
  ctx.fillStyle = sky;
  ctx.fillRect(-20, -20, W + 40, H + 40);

  // Drifting nebula blobs.
  for (const b of S.blobs) {
    const bx = b.x + Math.sin(S.tick * 0.0016 + b.phase) * 14 + b.dx * S.tick * 0.002;
    const by = b.y + Math.cos(S.tick * 0.0013 + b.phase) * 10 + b.dy * S.tick * 0.002;
    const g = ctx.createRadialGradient(bx, by, 0, bx, by, b.r);
    g.addColorStop(0, `hsla(${b.hue}, 85%, 55%, 0.16)`);
    g.addColorStop(1, 'hsla(0, 0%, 0%, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(bx - b.r, by - b.r, b.r * 2, b.r * 2);
  }

  // Twinkling starfield.
  for (const st of S.stars) {
    const a = 0.35 + 0.65 * (0.5 + 0.5 * Math.sin(S.tick * st.speed + st.phase));
    ctx.globalAlpha = a;
    ctx.fillStyle = '#e8e4ff';
    ctx.beginPath();
    ctx.arc(st.x, st.y, st.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Spores.
  for (const s of S.spores) {
    const pulse = 1 + 0.18 * Math.sin(S.tick * 0.09 + s.phase);
    const color = s.hue === 'gold' ? '#ffd76a' : s.hue === 'teal' ? '#5ef2d6' : '#ff8fb0';
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 18;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r * pulse, 0, TAU);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(s.x - s.r * 0.25, s.y - s.r * 0.25, s.r * 0.28, 0, TAU);
    ctx.fill();
    ctx.restore();
  }

  // Orbs.
  for (const o of S.orbs) drawOrb(o);

  // Particles.
  for (const pt of S.particles) {
    ctx.globalAlpha = Math.max(0, pt.life / pt.max);
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.r, 0, TAU);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  // Dash trail, then Pip.
  const p = S.player;
  if (p) {
    for (const t of p.trail) {
      ctx.globalAlpha = Math.max(0, t.life / 0.3) * 0.5;
      ctx.fillStyle = '#ffcf5e';
      ctx.beginPath();
      ctx.arc(t.x, t.y, 9, 0, TAU);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (S.state !== 'title') drawMoth(p);
  }

  // Wave banner.
  if (S.bannerT > 0 && S.state === 'playing') {
    ctx.globalAlpha = Math.min(1, S.bannerT);
    ctx.font = '700 44px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffe9a8';
    ctx.shadowColor = '#ffb347';
    ctx.shadowBlur = 24;
    ctx.fillText(S.banner, W / 2, H / 2 - 40);
    ctx.shadowBlur = 0;
    ctx.globalAlpha = 1;
  }

  drawHud();
  if (S.state === 'title') drawTitle();
  if (S.state === 'paused') drawPaused();
  if (S.state === 'gameover') drawGameOver();
  ctx.restore();
}

function drawHud() {
  ctx.textAlign = 'center';
  // Score, big, top-centre.
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.fillStyle = '#b9a8e8';
  ctx.fillText('SCORE', W / 2, 30);
  ctx.font = '700 36px "SF Mono", ui-monospace, Menlo, monospace';
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#8f6bff';
  ctx.shadowBlur = 14;
  ctx.fillText(String(S.score).padStart(6, '0'), W / 2, 66);
  ctx.shadowBlur = 0;
  // Combo under the score.
  if (S.combo >= 2 && S.state === 'playing') {
    ctx.font = '700 17px system-ui, sans-serif';
    ctx.fillStyle = '#ffd76a';
    ctx.fillText('COMBO ×' + Math.max(1, S.combo), W / 2, 92);
  }
  // Lives, top-left, with the dash bar beneath.
  ctx.textAlign = 'left';
  for (let i = 0; i < 3; i++) {
    drawHeart(30 + i * 30, 32, 1.15, i < S.lives ? '#ff5d73' : 'rgba(255,93,115,0.22)');
  }
  const p = S.player;
  if (p && S.state !== 'title') {
    const frac = p.dashCd > 0 ? 1 - p.dashCd / 1.15 : 1;
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(18, 48, 92, 6);
    ctx.fillStyle = frac >= 1 ? '#5ef2d6' : '#ffd76a';
    ctx.fillRect(18, 48, 92 * frac, 6);
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.fillStyle = '#b9a8e8';
    ctx.fillText(frac >= 1 ? 'DASH READY' : 'DASH', 18, 70);
  }
  // Wave, top-right.
  ctx.textAlign = 'right';
  ctx.font = '700 22px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('WAVE ' + S.wave, W - 20, 34);
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillStyle = '#b9a8e8';
  ctx.fillText('SPORES ' + Math.max(0, S.sporesLeft) + ' LEFT', W - 20, 56);
  // Best, bottom-centre.
  ctx.textAlign = 'center';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(185,168,232,0.85)';
  ctx.fillText('BEST ' + String(Math.max(S.best, S.score)).padStart(6, '0'), W / 2, H - 14);
}

function overlayDim() {
  ctx.fillStyle = 'rgba(5, 2, 14, 0.62)';
  ctx.fillRect(-20, -20, W + 40, H + 40);
}

function drawTitle() {
  overlayDim();
  ctx.textAlign = 'center';
  ctx.font = '700 74px system-ui, sans-serif';
  ctx.fillStyle = '#ffe9a8';
  ctx.shadowColor = '#ffb347';
  ctx.shadowBlur = 34;
  ctx.fillText('LUMEN DRIFT', W / 2, 190);
  ctx.shadowBlur = 0;
  ctx.font = '600 20px system-ui, sans-serif';
  ctx.fillStyle = '#d9ccff';
  ctx.fillText('Pilot Pip the light-moth through the Ember Nebula.', W / 2, 232);
  ctx.fillText('Gather star-spores. Dodge the void orbs. Chase the high score.', W / 2, 260);
  ctx.font = '500 16px system-ui, sans-serif';
  ctx.fillStyle = '#b9a8e8';
  ctx.fillText('WASD / arrows or mouse to fly  ·  SPACE / click to dash  ·  P pause  ·  M mute', W / 2, 330);
  ctx.fillText('Chain pickups within 2.5 s to raise your combo up to ×8.', W / 2, 356);
  ctx.fillText('Clear a wave for a +50 × wave bonus. Three lives. Good luck, little moth.', W / 2, 382);
  const pulse = 0.55 + 0.45 * Math.sin(S.tick * 0.07);
  ctx.globalAlpha = pulse;
  ctx.font = '700 24px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('PRESS ENTER OR CLICK TO PLAY', W / 2, 452);
  ctx.globalAlpha = 1;
  if (S.best > 0) {
    ctx.font = '600 16px system-ui, sans-serif';
    ctx.fillStyle = '#ffd76a';
    ctx.fillText('BEST ' + String(S.best).padStart(6, '0'), W / 2, 492);
  }
}

function drawPaused() {
  overlayDim();
  ctx.textAlign = 'center';
  ctx.font = '700 52px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('PAUSED', W / 2, H / 2 - 10);
  ctx.font = '500 18px system-ui, sans-serif';
  ctx.fillStyle = '#b9a8e8';
  ctx.fillText('Press P or click to keep flying', W / 2, H / 2 + 30);
}

function drawGameOver() {
  overlayDim();
  ctx.textAlign = 'center';
  ctx.font = '700 62px system-ui, sans-serif';
  ctx.fillStyle = '#ff5d73';
  ctx.shadowColor = '#ff5d73';
  ctx.shadowBlur = 26;
  ctx.fillText('GAME OVER', W / 2, 210);
  ctx.shadowBlur = 0;
  ctx.font = '700 19px system-ui, sans-serif';
  ctx.fillStyle = '#b9a8e8';
  ctx.fillText('FINAL SCORE', W / 2, 268);
  ctx.font = '700 52px "SF Mono", ui-monospace, Menlo, monospace';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(String(S.score).padStart(6, '0'), W / 2, 330);
  ctx.font = '600 19px system-ui, sans-serif';
  ctx.fillStyle = '#d9ccff';
  ctx.fillText('WAVE REACHED ' + S.wave, W / 2, 372);
  if (S.newBest) {
    ctx.font = '700 22px system-ui, sans-serif';
    ctx.fillStyle = '#ffd76a';
    ctx.fillText('★ NEW BEST SCORE! ★', W / 2, 408);
  }
  const pulse = 0.55 + 0.45 * Math.sin(S.tick * 0.07);
  ctx.globalAlpha = pulse;
  ctx.font = '700 22px system-ui, sans-serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('PRESS ENTER TO FLY AGAIN', W / 2, 470);
  ctx.globalAlpha = 1;
}

// ------------------------------------------------------------------- loop ---

let last = 0;
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000 || 1 / 60);
  last = now;
  step(dt);
  render();
  requestAnimationFrame(frame);
}

// ------------------------------------------------------------------ events ---

function pressStart() {
  if (S.state === 'title' || S.state === 'gameover') startGame();
  else if (S.state === 'paused') S.state = 'playing';
}

window.addEventListener('keydown', (e) => {
  const k = e.key.toLowerCase();
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(k)) e.preventDefault();
  S.keys[k] = true;
  if (k === 'enter') pressStart();
  if (k === ' ') tryDash();
  if (k === 'p') {
    if (S.state === 'playing') S.state = 'paused';
    else if (S.state === 'paused') S.state = 'playing';
  }
  if (k === 'm') S.muted = !S.muted;
});
window.addEventListener('keyup', (e) => { S.keys[e.key.toLowerCase()] = false; });

function canvasPos(e) {
  const r = canvas.getBoundingClientRect();
  return {
    x: ((e.clientX - r.left) / r.width) * W,
    y: ((e.clientY - r.top) / r.height) * H,
  };
}
canvas.addEventListener('pointerdown', (e) => {
  const p = canvasPos(e);
  S.pointer.x = p.x; S.pointer.y = p.y; S.pointer.down = true;
  if (S.state === 'title' || S.state === 'gameover') pressStart();
  else if (S.state === 'paused') S.state = 'playing';
  else tryDash();
});
window.addEventListener('pointermove', (e) => {
  if (!S.pointer.down) return;
  const p = canvasPos(e);
  S.pointer.x = p.x; S.pointer.y = p.y;
});
window.addEventListener('pointerup', () => { S.pointer.down = false; });

// -------------------------------------------------------------------- boot ---

buildScenery();
S.player = freshPlayer();
if (!SHOT) {
  try { S.best = parseInt(localStorage.getItem('lumen-drift-best') || '0', 10) || 0; } catch (e) { S.best = 0; }
}
startWave(1);
S.state = 'title';

if (SHOT) {
  // Deterministic screenshot runs: drive the real game in fixed 1/60 s
  // steps with the scripted autopilot, then freeze one frame.
  const DT = 1 / 60;
  S.auto = SHOT === 'title' ? null : SHOT;
  if (SHOT === 'title') {
    for (let i = 0; i < 90; i++) step(DT);
  } else {
    startGame();
    if (SHOT === 'action') {
      let i = 0;
      while (S.score < 150 && i < 60 * 40) { step(DT); i++; }
    } else if (SHOT === 'wave') {
      let i = 0;
      while (!(S.wave >= 3 && S.score > 0) && i < 60 * 150) { step(DT); i++; }
      for (let j = 0; j < 45; j++) step(DT);
    } else if (SHOT === 'gameover') {
      let i = 0;
      while (S.score < 30 && i < 60 * 40) { step(DT); i++; }
      S.autoPhase = 1;
      i = 0;
      while (S.state !== 'gameover' && i < 60 * 150) { step(DT); i++; }
      for (let j = 0; j < 30; j++) step(DT);
    }
  }
  render();
  window.__shotReady = true;
} else {
  requestAnimationFrame((now) => { last = now; requestAnimationFrame(frame); });
}
