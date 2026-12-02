// game.js — Ember Coast GP: a complete top-down circuit racer.
// Original game: 3 laps around a coastal loop, you against three AI rivals,
// checkpoints stop shortcutting, off-track gravel slows you down.
// Keyboard (WASD / arrows) drives; mouse clicks the menus.
import { buildTrack, createProgress, TRACK_WIDTH } from './track.js';
import { SoundBank } from './audio.js';

export const TOTAL_LAPS = 3;
const KMH = 0.36; // world-units/s -> km/h shown on the speedometer
const PLAYER_MAX = 520;
const AI_MAX = 478;

const RIVALS = [
  { name: 'MARLOWE', number: 12, color: '#19b8a6', skill: 0.99 },
  { name: 'OKAFOR', number: 23, color: '#f08a1d', skill: 0.95 },
  { name: 'LINDQVIST', number: 41, color: '#8b5cf6', skill: 0.91 },
];

function fmtTime(s) {
  if (s == null || !isFinite(s)) return '--:--.---';
  const m = Math.floor(s / 60);
  const sec = s - m * 60;
  return `${String(m).padStart(2, '0')}:${sec.toFixed(3).padStart(6, '0')}`;
}

function ordinal(n) {
  return n === 1 ? '1st' : n === 2 ? '2nd' : n === 3 ? '3rd' : `${n}th`;
}

class Car {
  constructor(track, spec, gridIndex, lateral) {
    this.track = track;
    this.name = spec.name;
    this.number = spec.number;
    this.color = spec.color;
    this.isPlayer = !!spec.isPlayer;
    this.skill = spec.skill ?? 1;
    const p = track.pointAt(gridIndex);
    const h = track.headingAt(gridIndex);
    const nx = -Math.sin(h);
    const ny = Math.cos(h);
    this.x = p[0] + nx * lateral;
    this.y = p[1] + ny * lateral;
    this.angle = h;
    this.speed = 0;
    this.vx = 0;
    this.vy = 0;
    this.steerVis = 0;
    this.offTrack = false;
    this.skid = 0;
    this.progress = createProgress(track);
    this.progress.lastIndex = ((gridIndex % track.N) + track.N) % track.N;
    this.progress.unwrapped = 0;
    this.hint = this.progress.lastIndex;
  }

  nearest() {
    return this.track.nearest(this.x, this.y, this.hint);
  }

  // Shared movement step: heading, speed and position from a steering
  // input (-1..1) and a throttle input (-1 brake/reverse .. 1).
  drive(steer, throttle, dt, maxSpeed) {
    const t = this.track;
    const near = t.nearest(this.x, this.y, this.hint);
    this.hint = near.index;
    this.offTrack = near.dist > t.halfWidth - 14;
    const limit = this.offTrack ? Math.min(maxSpeed, 235) : maxSpeed;
    if (throttle > 0) this.speed += 340 * throttle * dt;
    else if (throttle < 0) {
      if (this.speed > 20) this.speed -= 560 * dt;
      else this.speed = Math.max(-130, this.speed - 200 * dt);
    } else {
      this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), (55 + Math.abs(this.speed) * 0.10) * dt);
    }
    if (this.offTrack) this.speed -= Math.sign(this.speed) * Math.min(Math.abs(this.speed), 190 * dt);
    if (this.speed > limit) this.speed = Math.max(limit, this.speed - 700 * dt);
    if (this.speed < -130) this.speed = -130;

    const spd = Math.abs(this.speed);
    const turn = 2.7 * (1 - (spd / (maxSpeed + 160)) * 0.5);
    const steerAuthority = Math.min(1, spd / 70);
    this.angle += steer * turn * steerAuthority * Math.sign(this.speed || 1) * dt;
    this.steerVis += (steer - this.steerVis) * Math.min(1, dt * 8);

    const fx = Math.cos(this.angle);
    const fy = Math.sin(this.angle);
    const grip = this.offTrack ? 3.2 : 6.5;
    const k = Math.min(1, grip * dt);
    this.vx += (fx * this.speed - this.vx) * k;
    this.vy += (fy * this.speed - this.vy) * k;
    this.x += this.vx * dt;
    this.y += this.vy * dt;

    // Soft barrier: never let a car get lost outside the road.
    const after = t.nearest(this.x, this.y, this.hint);
    this.hint = after.index;
    if (after.dist > t.halfWidth + 60) {
      const p = t.pointAt(after.index);
      const d = Math.max(1, after.dist);
      const pull = (after.dist - t.halfWidth - 40) / d;
      this.x -= (this.x - p[0]) * pull * 0.5;
      this.y -= (this.y - p[1]) * pull * 0.5;
      this.speed *= 0.55;
      this.vx *= 0.55;
      this.vy *= 0.55;
    }
    // Lateral slip (for skid marks / sound): velocity across the heading.
    const lat = -this.vx * fy + this.vy * fx;
    this.skid = Math.max(0, Math.min(1, (Math.abs(lat) - 90) / 160)) * Math.min(1, spd / 260);
    return after;
  }
}

export class Game {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.track = buildTrack();
    this.sound = new SoundBank();
    this.state = 'title'; // title | help | countdown | racing | paused | finished
    this.keys = new Set();
    this.mouse = { x: 0, y: 0 };
    this.buttons = [];
    this.raceTime = 0;
    this.countdown = 0;
    this.countBeep = 4;
    this.message = '';
    this.messageUntil = 0;
    this.particles = [];
    this.skids = [];
    this.camX = 0;
    this.camY = 0;
    this.zoom = 1;
    this.cars = [];
    this.results = null;
    this.shake = 0;
    this.flash = 0;
    this.demoDrive = false;
    this.resize();
    this.resetRace();
    this.bindInput();
    this.applyShotParam();
  }

  resetRace() {
    const t = this.track;
    this.cars = [];
    const grid = [
      { name: 'YOU', number: 7, color: '#e8b90f', isPlayer: true, skill: 1 },
      ...RIVALS,
    ];
    grid.forEach((spec, i) => {
      const lane = i % 2 === 0 ? -42 : 42;
      const car = new Car(t, spec, -12 - Math.floor(i / 2) * 14, lane);
      // Spread the rivals across the road so they do not all chase the
      // same point on the racing line and pile into one cluster.
      car.lineOffset = [0, -48, 22, 48][i] ?? 0;
      this.cars.push(car);
    });
    this.player = this.cars[0];
    this.raceTime = 0;
    this.results = null;
    this.particles = [];
    this.skids = [];
    this.message = '';
    this.countdown = 3.4;
    this.countBeep = 4;
    const start = t.pointAt(0);
    this.camX = start[0];
    this.camY = start[1];
  }

  get vw() { return this.canvas.width / this.dpr; }
  get vh() { return this.canvas.height / this.dpr; }

  resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
    this.canvas.style.width = window.innerWidth + 'px';
    this.canvas.style.height = window.innerHeight + 'px';
  }

  bindInput() {
    window.addEventListener('keydown', (e) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', ' '].includes(e.key)) e.preventDefault();
      this.keys.add(e.key.toLowerCase());
      this.sound.ensure();
      if (e.key === 'Enter' || e.key === ' ') {
        if (this.state === 'title' || this.state === 'finished') this.startRace();
        else if (this.state === 'help') this.state = 'title';
      }
      if (e.key.toLowerCase() === 'p' && (this.state === 'racing' || this.state === 'paused')) {
        this.state = this.state === 'racing' ? 'paused' : 'racing';
      }
      if (e.key.toLowerCase() === 'r' && (this.state === 'racing' || this.state === 'paused' || this.state === 'finished')) this.startRace();
      if (e.key.toLowerCase() === 'm') this.sound.setMuted(!this.sound.muted);
      if (e.key === 'Escape' && this.state === 'help') this.state = 'title';
      else if (e.key === 'Escape' && this.state === 'paused') this.state = 'racing';
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.key.toLowerCase()));
    window.addEventListener('resize', () => this.resize());
    this.canvas.addEventListener('mousemove', (e) => {
      this.mouse.x = e.clientX;
      this.mouse.y = e.clientY;
    });
    this.canvas.addEventListener('click', (e) => {
      this.sound.ensure();
      const x = e.clientX;
      const y = e.clientY;
      for (const b of this.buttons) {
        if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) {
          b.action();
          return;
        }
      }
    });
  }

  startRace() {
    this.resetRace();
    this.state = 'countdown';
    this.countdown = 3.4;
    this.countBeep = 4;
  }

  // Deterministic states for screenshots (?shot=race|finish|corner|title):
  // the same render path, just pre-set race data. Normal play ignores this.
  applyShotParam() {
    const q = new URLSearchParams(window.location.search);
    const shot = q.get('shot');
    if (!shot || shot === 'title') return;
    if (shot === 'race' || shot === 'corner') {
      this.demoDrive = true;
      this.resetRace();
      this.state = 'racing';
      const t = this.track;
      const target = shot === 'corner'
        ? this.hairpinIndex()
        : Math.floor(t.N * 0.45);
      // Corner shot: place the pack just before the hairpin, at a speed
      // the cars can actually brake from, so the picture shows the bend
      // being raced — not a pile-up in the grass.
      const base = shot === 'corner' ? (target - 60 + t.N) % t.N : target;
      this.cars.forEach((car, i) => {
        const idx = base - i * 9;
        const p = t.pointAt(idx);
        const h = t.headingAt(idx);
        car.x = p[0] + -Math.sin(h) * (i % 2 === 0 ? -30 : 30);
        car.y = p[1] + Math.cos(h) * (i % 2 === 0 ? -30 : 30);
        car.angle = h;
        car.speed = shot === 'corner' ? 265 - i * 12 : 360 - i * 22;
        car.vx = Math.cos(h) * car.speed;
        car.vy = Math.sin(h) * car.speed;
        car.progress.lastIndex = ((idx % t.N) + t.N) % t.N;
        car.progress.unwrapped = (shot === 'race' ? Math.floor(t.N * 0.45) : base) - i * 9;
        car.progress.lap = 2;
        car.hint = car.progress.lastIndex;
      });
      this.player.progress.lap = 2;
      this.player.progress.lapTimes = [21.842];
      this.player.progress.lapStartTime = 97.6;
      this.raceTime = 109.6;
      this.camX = this.player.x;
      this.camY = this.player.y;
      if (shot === 'corner') {
        for (let i = 0; i < 26; i++) {
          this.particles.push({
            x: this.player.x + (Math.random() - 0.5) * 90,
            y: this.player.y + (Math.random() - 0.5) * 90,
            vx: (Math.random() - 0.5) * 60, vy: (Math.random() - 0.5) * 60,
            life: 0.6 + Math.random() * 0.5, max: 1.1, size: 5 + Math.random() * 7,
            color: '190,170,140',
          });
        }
        this.skids.push({ x1: this.player.x - 60, y1: this.player.y + 30, x2: this.player.x, y2: this.player.y + 6, life: 1, max: 1 });
      }
    } else if (shot === 'finish') {
      this.resetRace();
      this.state = 'finished';
      this.raceTime = 62.295;
      this.player.progress.lapTimes = [21.842, 20.517, 19.936];
      this.player.progress.lap = 4;
      this.player.progress.finished = true;
      this.player.progress.finishTime = 62.295;
      this.results = [
        { name: 'YOU', number: 7, color: '#e8b90f', total: 62.295, best: 19.936, gap: null },
        { name: 'MARLOWE', number: 12, color: '#19b8a6', total: 64.731, best: 20.418, gap: 2.436 },
        { name: 'OKAFOR', number: 23, color: '#f08a1d', total: 67.402, best: 21.105, gap: 5.107 },
        { name: 'LINDQVIST', number: 41, color: '#8b5cf6', total: 71.086, best: 22.340, gap: 8.791 },
      ];
    }
  }

  hairpinIndex() {
    const t = this.track;
    let bi = 0;
    let bv = -1;
    for (let i = 0; i < t.N; i++) {
      if (t.curv[i] > bv) { bv = t.curv[i]; bi = i; }
    }
    return bi;
  }

  // Steering + throttle for a car driving itself: chase a lookahead point
  // on the racing line and brake for bends. Used by the AI rivals, and by
  // the player only in screenshot states (?shot=race|corner) so the car
  // keeps racing while the picture is taken.
  autoControl(car) {
    const t = this.track;
    // Short lookahead: a long one cuts across tight corners (the lookahead
    // point ends up on the far side of a hairpin and the car drives
    // straight into the grass).
    // Off the road, aim at the road centre just ahead instead of the
    // racing line, so the car drives back onto the asphalt.
    const look = car.offTrack ? 8 : 18 + Math.floor(Math.abs(car.speed) / 40);
    const targetIdx = (car.hint + look) % t.N;
    const tp = t.pointAt(targetIdx);
    const th = t.headingAt(targetIdx);
    const lat = car.offTrack ? 0 : (car.lineOffset || 0);
    const txp = tp[0] + -Math.sin(th) * lat;
    const typ = tp[1] + Math.cos(th) * lat;
    const desired = Math.atan2(typ - car.y, txp - car.x);
    let dh = desired - car.angle;
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    const steer = Math.max(-1, Math.min(1, dh * 2.2));
    // Brake for the worst bend in the next ~370 units, not just the bend
    // at the lookahead point, so the car slows before a hairpin.
    let curvAhead = 0;
    for (let k = 0; k < 45; k++) {
      const c = t.curv[(car.hint + k) % t.N];
      if (c > curvAhead) curvAhead = c;
    }
    const cornerSpeed = Math.max(150, Math.min(AI_MAX, 1.75 / (curvAhead + 0.0012)));
    let targetSpeed = car.offTrack ? 250 : cornerSpeed * car.skill;
    // Gentle rubber-banding keeps the pack together without scripting.
    const gap = this.player.progress.raceProgress() - car.progress.raceProgress();
    if (gap > 0.25) targetSpeed *= 1.06;
    else if (gap < -0.25) targetSpeed *= 0.96;
    let throttle = 0;
    if (car.speed < targetSpeed) throttle = 1;
    else if (car.speed > targetSpeed + 30) throttle = -0.6;
    return { steer, throttle };
  }

  positionOf(car) {
    const order = [...this.cars].sort((a, b) => b.progress.raceProgress() - a.progress.raceProgress());
    return order.indexOf(car) + 1;
  }

  update(dt) {
    if (this.state === 'countdown') {
      this.countdown -= dt;
      const n = Math.ceil(this.countdown);
      if (n < this.countBeep && n > 0) {
        this.countBeep = n;
        this.sound.beep(440, 0.12);
      }
      if (this.countdown <= 0) {
        this.state = 'racing';
        this.sound.beep(880, 0.3);
        this.cars.forEach((c) => { c.progress.lapStartTime = 0; });
      }
      return;
    }
    if (this.state !== 'racing') return;
    this.raceTime += dt;
    const k = this.keys;
    const up = k.has('w') || k.has('arrowup');
    const down = k.has('s') || k.has('arrowdown');
    const left = k.has('a') || k.has('arrowleft');
    const right = k.has('d') || k.has('arrowright');

    // Player.
    const p = this.player;
    let steer;
    let throttle;
    if (this.demoDrive) {
      ({ steer, throttle } = this.autoControl(p));
    } else {
      steer = (left ? -1 : 0) + (right ? 1 : 0);
      throttle = (up ? 1 : 0) + (down ? -1 : 0);
    }
    const near = p.drive(steer, throttle, dt, PLAYER_MAX);
    if (p.progress.update(near.index, this.raceTime, TOTAL_LAPS)) {
      const lt = p.progress.lapTimes[p.progress.lapTimes.length - 1];
      if (p.progress.finished) {
        this.finishRace();
      } else {
        this.message = `LAP ${p.progress.lap} — ${fmtTime(lt)}`;
        this.messageUntil = this.raceTime + 2.2;
        this.sound.beep(660, 0.1);
      }
    }

    // AI rivals: chase a lookahead point on the racing line, brake for bends.
    for (const car of this.cars) {
      if (car.isPlayer) continue;
      const { steer, throttle } = this.autoControl(car);
      const an = car.drive(steer, throttle, dt, AI_MAX);
      car.progress.update(an.index, this.raceTime, TOTAL_LAPS);
      if (car.progress.finished && !car.finishAnnounced) {
        car.finishAnnounced = true;
      }
    }

    // Car-to-car bumps: push overlapping cars apart.
    for (let i = 0; i < this.cars.length; i++) {
      for (let j = i + 1; j < this.cars.length; j++) {
        const a = this.cars[i];
        const b = this.cars[j];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const d = Math.hypot(dx, dy);
        const min = 46;
        if (d > 0.01 && d < min) {
          const push = (min - d) / 2;
          const nx = dx / d;
          const ny = dy / d;
          a.x -= nx * push;
          a.y -= ny * push;
          b.x += nx * push;
          b.y += ny * push;
          // Nudge the pair apart along the collision normal; a hard
          // velocity damp here used to trap a bunched pack at a crawl
          // (every frame damped the speed the throttle had just built).
          a.vx -= nx * 24; a.vy -= ny * 24;
          b.vx += nx * 24; b.vy += ny * 24;
          const damp = 0.985;
          a.vx *= damp; a.vy *= damp;
          b.vx *= damp; b.vy *= damp;
          if (a.isPlayer || b.isPlayer) this.shake = Math.max(this.shake, 0.25);
        }
      }
    }

    // Dust when off the road, skid marks when sliding hard.
    for (const car of this.cars) {
      if (car.offTrack && Math.abs(car.speed) > 120 && Math.random() < 0.6) {
        this.particles.push({
          x: car.x - Math.cos(car.angle) * 20 + (Math.random() - 0.5) * 24,
          y: car.y - Math.sin(car.angle) * 20 + (Math.random() - 0.5) * 24,
          vx: (Math.random() - 0.5) * 40, vy: (Math.random() - 0.5) * 40,
          life: 0.7, max: 0.7, size: 6 + Math.random() * 6, color: '190,170,140',
        });
      }
      if (car.skid > 0.45) {
        const bx = Math.cos(car.angle);
        const by = Math.sin(car.angle);
        const px = -by;
        const py = bx;
        for (const s of [-1, 1]) {
          const wx = car.x + px * 13 * s - bx * 14;
          const wy = car.y + py * 13 * s - by * 14;
          this.skids.push({ x1: wx, y1: wy, x2: wx + car.vx * dt, y2: wy + car.vy * dt, life: 1, max: 1 });
        }
        if (this.skids.length > 500) this.skids.splice(0, this.skids.length - 500);
      }
    }
    for (const pt of this.particles) {
      pt.x += pt.vx * dt;
      pt.y += pt.vy * dt;
      pt.life -= dt;
    }
    this.particles = this.particles.filter((pt) => pt.life > 0);
    for (const s of this.skids) s.life -= dt * 0.25;
    this.skids = this.skids.filter((s) => s.life > 0);

    // Camera follows the player; slight zoom-out at speed.
    const speedNorm = Math.abs(this.player.speed) / PLAYER_MAX;
    const targetZoom = Math.min(this.vw / 1150, this.vh / 820) * (1 - speedNorm * 0.12);
    this.zoom += (Math.max(0.5, Math.min(1.15, targetZoom)) - this.zoom) * Math.min(1, dt * 2);
    const tx = this.player.x + Math.cos(this.player.angle) * 90;
    const ty = this.player.y + Math.sin(this.player.angle) * 90;
    this.camX += (tx - this.camX) * Math.min(1, dt * 4);
    this.camY += (ty - this.camY) * Math.min(1, dt * 4);
    if (this.shake > 0) this.shake = Math.max(0, this.shake - dt * 1.5);
    this.flash = Math.max(0, this.flash - dt);

    // Engine + skid audio from the player's state.
    this.sound.engine(speedNorm, this.player.skid, true);
  }

  finishRace() {
    this.state = 'finished';
    this.sound.engine(0, 0, false);
    this.sound.fanfare();
    const p = this.player;
    const rows = this.cars.map((car) => {
      const total = car.progress.finished ? car.progress.finishTime : null;
      return {
        name: car.name, number: car.number, color: car.color,
        total,
        best: car.progress.lapTimes.length ? Math.min(...car.progress.lapTimes) : null,
        prog: car.progress.raceProgress(),
        finished: car.progress.finished,
      };
    });
    rows.sort((a, b) => {
      if (a.finished && b.finished) return a.total - b.total;
      if (a.finished) return -1;
      if (b.finished) return 1;
      return b.prog - a.prog;
    });
    const winnerTotal = rows[0].total ?? this.raceTime;
    this.results = rows.map((r) => ({
      ...r,
      gap: r.total != null ? r.total - winnerTotal : null,
    }));
  }

  frame(now) {
    const dt = Math.min(0.05, (now - (this._last || now)) / 1000 || 0.016);
    this._last = now;
    if (this.state === 'racing' || this.state === 'countdown') this.update(dt);
    else if (this.state === 'title' || this.state === 'help') {
      // Idle attract mode: slow camera drift over the start straight.
      const t = this.track;
      const a = now / 9000;
      const idx = Math.floor(((a % 1) * t.N * 0.12 + t.N - 40) % t.N);
      const p = t.pointAt(idx);
      this.camX = p[0];
      this.camY = p[1];
      this.zoom = Math.min(this.vw / 1150, this.vh / 820);
    }
    this.render();
    requestAnimationFrame((n) => this.frame(n));
  }

  start() {
    requestAnimationFrame((n) => this.frame(n));
  }

  // ---- rendering ----
  render() {
    const ctx = this.ctx;
    const vw = this.vw;
    const vh = this.vh;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, vw, vh);
    this.buttons = [];
    const t = this.track;

    // Camera transform (shake offsets the view a touch on bumps).
    const shx = this.shake > 0 ? (Math.random() - 0.5) * this.shake * 14 : 0;
    const shy = this.shake > 0 ? (Math.random() - 0.5) * this.shake * 14 : 0;
    ctx.save();
    ctx.translate(vw / 2, vh / 2);
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(-this.camX + shx, -this.camY + shy);

    // Ground: grass, then the sea along the top edge and its sand strip.
    const view = 1400 / this.zoom;
    ctx.fillStyle = '#4c7a3e';
    ctx.fillRect(this.camX - view, this.camY - view, view * 2, view * 2);
    ctx.fillStyle = '#2e6f9e';
    ctx.fillRect(this.camX - view, -140, view * 2, 330);
    ctx.fillStyle = '#d9c48f';
    ctx.fillRect(this.camX - view, 190, view * 2, 58);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 3;
    for (let i = 0; i < 5; i++) {
      const wy = -90 + i * 55;
      ctx.beginPath();
      for (let x = this.camX - view; x < this.camX + view; x += 90) {
        const y = wy + Math.sin(x / 160 + i * 2) * 8;
        if (x === this.camX - view) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
    }
    // Trees: deterministic scatter, kept off the road.
    ctx.fillStyle = '#2f5c2a';
    for (let i = 0; i < 90; i++) {
      const x = ((i * 733) % 2500) + 40;
      const y = ((i * 571) % 1700) + 40;
      const near = t.nearest(x, y, -1);
      if (near.dist < t.halfWidth + 70) continue;
      if (y < 260) continue; // keep the beach clear
      ctx.beginPath();
      ctx.arc(x, y, 16 + (i % 3) * 5, 0, Math.PI * 2);
      ctx.fill();
    }

    this.drawTrack(ctx);
    this.drawSkids(ctx);
    this.drawParticles(ctx);
    // Rivals first, player on top.
    for (const car of this.cars) if (!car.isPlayer) this.drawCar(ctx, car);
    this.drawCar(ctx, this.player);
    ctx.restore();

    if (this.state === 'racing' || this.state === 'countdown' || this.state === 'paused') this.drawHud(ctx);
    if (this.state === 'countdown') this.drawCountdown(ctx);
    if (this.state === 'title') this.drawTitle(ctx);
    if (this.state === 'help') this.drawHelp(ctx);
    if (this.state === 'paused') this.drawPaused(ctx);
    if (this.state === 'finished') this.drawResults(ctx);
  }

  trackPath(ctx, offset) {
    const t = this.track;
    ctx.beginPath();
    for (let i = 0; i <= t.N; i++) {
      const idx = i % t.N;
      const p = t.pts[idx];
      const h = t.heading[idx];
      const nx = -Math.sin(h) * offset;
      const ny = Math.cos(h) * offset;
      if (i === 0) ctx.moveTo(p[0] + nx, p[1] + ny);
      else ctx.lineTo(p[0] + nx, p[1] + ny);
    }
    ctx.closePath();
  }

  drawTrack(ctx) {
    const t = this.track;
    // Asphalt.
    this.trackPath(ctx, 0);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#3b3b42';
    ctx.lineWidth = TRACK_WIDTH;
    ctx.stroke();
    ctx.strokeStyle = '#44444c';
    ctx.lineWidth = TRACK_WIDTH - 18;
    ctx.stroke();
    // Edge lines.
    for (const off of [-t.halfWidth + 7, t.halfWidth - 7]) {
      this.trackPath(ctx, off);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 3;
      ctx.stroke();
    }
    // Centre dashes.
    this.trackPath(ctx, 0);
    ctx.setLineDash([26, 34]);
    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.setLineDash([]);
    // Kerbs on the bends: alternating red/white blocks on both edges.
    for (let i = 0; i < t.N; i += 7) {
      if (!t.kerb[i]) continue;
      const p = t.pts[i];
      const h = t.heading[i];
      const nx = -Math.sin(h);
      const ny = Math.cos(h);
      const tx = Math.cos(h);
      const ty = Math.sin(h);
      const red = Math.floor(i / 7) % 2 === 0;
      ctx.strokeStyle = red ? '#d23b2e' : '#f4f1e6';
      ctx.lineWidth = 12;
      for (const s of [-1, 1]) {
        const ex = p[0] + nx * s * (t.halfWidth - 4);
        const ey = p[1] + ny * s * (t.halfWidth - 4);
        ctx.beginPath();
        ctx.moveTo(ex - tx * 14, ey - ty * 14);
        ctx.lineTo(ex + tx * 14, ey + ty * 14);
        ctx.stroke();
      }
    }
    // Start/finish line: a checkered band across the road at sample 0.
    const p0 = t.pts[0];
    const h0 = t.heading[0];
    const nx = -Math.sin(h0);
    const ny = Math.cos(h0);
    const tx = Math.cos(h0);
    const ty = Math.sin(h0);
    const cols = 8;
    const rows = 2;
    const cellW = TRACK_WIDTH / cols;
    const cellD = 13;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#111111' : '#f5f5f5';
        const cx = p0[0] - nx * t.halfWidth + nx * (c * cellW) + tx * (r * cellD - cellD);
        const cy = p0[1] - ny * t.halfWidth + ny * (c * cellW) + ty * (r * cellD - cellD);
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(h0);
        ctx.fillRect(0, 0, cellD, cellW);
        ctx.restore();
      }
    }
  }

  drawSkids(ctx) {
    ctx.strokeStyle = 'rgba(20,20,20,0.4)';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    for (const s of this.skids) {
      ctx.globalAlpha = Math.max(0, s.life);
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  drawParticles(ctx) {
    for (const pt of this.particles) {
      ctx.globalAlpha = Math.max(0, pt.life / pt.max) * 0.75;
      ctx.fillStyle = `rgb(${pt.color})`;
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, pt.size * (1.6 - pt.life / pt.max), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  drawCar(ctx, car) {
    ctx.save();
    ctx.translate(car.x, car.y);
    ctx.rotate(car.angle);
    // Shadow.
    ctx.fillStyle = 'rgba(0,0,0,0.30)';
    ctx.beginPath();
    ctx.ellipse(2, 4, 26, 15, 0, 0, Math.PI * 2);
    ctx.fill();
    // Wheels (front pair turns with steering).
    ctx.fillStyle = '#151515';
    const fw = 13;
    const fh = 6;
    for (const [wx, wy, steer] of [[15, -13, car.steerVis], [15, 13, car.steerVis], [-15, -13, 0], [-15, 13, 0]]) {
      ctx.save();
      ctx.translate(wx, wy);
      ctx.rotate(steer * 0.38);
      ctx.fillRect(-fw / 2, -fh / 2, fw, fh);
      ctx.restore();
    }
    // Body: nose to the right.
    ctx.fillStyle = car.color;
    ctx.beginPath();
    ctx.moveTo(24, 0);
    ctx.quadraticCurveTo(22, -12, 8, -12);
    ctx.lineTo(-18, -12);
    ctx.quadraticCurveTo(-24, -12, -24, -6);
    ctx.lineTo(-24, 6);
    ctx.quadraticCurveTo(-24, 12, -18, 12);
    ctx.lineTo(8, 12);
    ctx.quadraticCurveTo(22, 12, 24, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = car.isPlayer ? '#fff3c4' : 'rgba(0,0,0,0.35)';
    ctx.lineWidth = car.isPlayer ? 2.5 : 1;
    ctx.stroke();
    // Cockpit + helmet.
    ctx.fillStyle = 'rgba(20,30,40,0.85)';
    ctx.beginPath();
    ctx.ellipse(2, 0, 9, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f5f5f5';
    ctx.beginPath();
    ctx.arc(2, 0, 3.4, 0, Math.PI * 2);
    ctx.fill();
    // Rear wing.
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(-25, -13, 4, 26);
    // Number roundel.
    ctx.fillStyle = 'rgba(255,255,255,0.92)';
    ctx.beginPath();
    ctx.arc(-6, 0, 6.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#111';
    ctx.font = 'bold 8px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(car.number), -6, 0.5);
    ctx.restore();
    // Name tag above the car (world space, unrotated).
    ctx.font = 'bold 13px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'bottom';
    ctx.lineWidth = 3;
    ctx.strokeStyle = 'rgba(0,0,0,0.65)';
    ctx.strokeText(car.isPlayer ? 'YOU' : car.name, car.x, car.y - 24);
    ctx.fillStyle = car.isPlayer ? '#ffe27a' : '#ffffff';
    ctx.fillText(car.isPlayer ? 'YOU' : car.name, car.x, car.y - 24);
  }

  // ---- HUD and screens (screen space) ----
  panel(ctx, x, y, w, h) {
    ctx.fillStyle = 'rgba(10,14,20,0.72)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();
  }

  drawHud(ctx) {
    const vw = this.vw;
    const vh = this.vh;
    const p = this.player;
    const prog = p.progress;
    const lap = Math.min(prog.lap, TOTAL_LAPS);
    const pos = this.positionOf(p);
    const best = prog.lapTimes.length ? Math.min(...prog.lapTimes) : null;
    const curLap = this.state === 'racing' ? this.raceTime - prog.lapStartTime : 0;

    // Top-left: lap / position / times.
    this.panel(ctx, 16, 14, 250, 108);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = '#ffe27a';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText(`LAP ${lap}/${TOTAL_LAPS}`, 30, 46);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 22px sans-serif';
    ctx.fillText(ordinal(pos), 150, 46);
    ctx.fillStyle = '#cfe3ff';
    ctx.font = '15px sans-serif';
    ctx.fillText(`TIME  ${fmtTime(this.raceTime)}`, 30, 74);
    ctx.fillText(`LAP   ${fmtTime(curLap)}`, 30, 96);
    ctx.fillText(`BEST  ${fmtTime(best)}`, 30, 116);

    // Top-right: speedometer.
    const kmh = Math.round(Math.abs(p.speed) * KMH);
    this.panel(ctx, vw - 206, 14, 190, 108);
    ctx.textAlign = 'right';
    ctx.fillStyle = p.offTrack ? '#ffb02e' : '#ffffff';
    ctx.font = 'bold 46px sans-serif';
    ctx.fillText(String(kmh), vw - 82, 66);
    ctx.fillStyle = '#cfe3ff';
    ctx.font = '15px sans-serif';
    ctx.fillText('km/h', vw - 30, 66);
    const frac = Math.min(1, Math.abs(p.speed) / PLAYER_MAX);
    ctx.fillStyle = 'rgba(255,255,255,0.2)';
    ctx.fillRect(vw - 190, 84, 158, 10);
    ctx.fillStyle = p.offTrack ? '#ffb02e' : '#e8b90f';
    ctx.fillRect(vw - 190, 84, 158 * frac, 10);
    ctx.fillStyle = '#cfe3ff';
    ctx.font = '13px sans-serif';
    ctx.fillText(p.offTrack ? 'OFF TRACK — SLOW' : 'EMBER COAST GP', vw - 32, 110);

    // Lap / checkpoint message.
    if (this.message && this.raceTime < this.messageUntil) {
      ctx.textAlign = 'center';
      ctx.font = 'bold 26px sans-serif';
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(0,0,0,0.6)';
      ctx.strokeText(this.message, vw / 2, 150);
      ctx.fillStyle = '#ffe27a';
      ctx.fillText(this.message, vw / 2, 150);
    }

    // Bottom-left: controls.
    ctx.textAlign = 'left';
    ctx.font = '13px sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillText('WASD / Arrows — drive   ·   P — pause   ·   R — restart   ·   M — sound', 16, vh - 16);

    this.drawMinimap(ctx);
  }

  drawMinimap(ctx) {
    const vw = this.vw;
    const vh = this.vh;
    const w = 216;
    const h = 132;
    const x0 = vw - w - 16;
    const y0 = vh - h - 16;
    this.panel(ctx, x0, y0, w, h);
    const t = this.track;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const p of t.pts) {
      if (p[0] < minX) minX = p[0];
      if (p[0] > maxX) maxX = p[0];
      if (p[1] < minY) minY = p[1];
      if (p[1] > maxY) maxY = p[1];
    }
    const s = Math.min((w - 24) / (maxX - minX), (h - 24) / (maxY - minY));
    const ox = x0 + 12 + ((w - 24) - (maxX - minX) * s) / 2;
    const oy = y0 + 12 + ((h - 24) - (maxY - minY) * s) / 2;
    const map = (px, py) => [ox + (px - minX) * s, oy + (py - minY) * s];
    ctx.strokeStyle = 'rgba(255,255,255,0.55)';
    ctx.lineWidth = 5;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (let i = 0; i <= t.N; i += 4) {
      const [mx, my] = map(...t.pts[i % t.N]);
      if (i === 0) ctx.moveTo(mx, my); else ctx.lineTo(mx, my);
    }
    ctx.closePath();
    ctx.stroke();
    // Start line tick.
    const [sx, sy] = map(...t.pts[0]);
    ctx.fillStyle = '#ffe27a';
    ctx.fillRect(sx - 3, sy - 3, 6, 6);
    for (const car of this.cars) {
      const [mx, my] = map(car.x, car.y);
      ctx.fillStyle = car.color;
      ctx.beginPath();
      ctx.arc(mx, my, car.isPlayer ? 5 : 3.5, 0, Math.PI * 2);
      ctx.fill();
      if (car.isPlayer) {
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }
  }

  drawCountdown(ctx) {
    const n = Math.ceil(this.countdown);
    const label = n > 0 ? String(n) : 'GO!';
    const vw = this.vw;
    const vh = this.vh;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = 'bold 110px sans-serif';
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(0,0,0,0.7)';
    ctx.strokeText(label, vw / 2, vh / 2 - 40);
    ctx.fillStyle = n > 0 ? '#ffffff' : '#7ee787';
    ctx.fillText(label, vw / 2, vh / 2 - 40);
    ctx.font = 'bold 22px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('3 LAPS — FIRST ACROSS THE LINE WINS', vw / 2, vh / 2 + 60);
  }

  button(ctx, cx, y, w, h, label, action, primary = false) {
    const x = cx - w / 2;
    const hover = this.mouse.x >= x && this.mouse.x <= x + w && this.mouse.y >= y && this.mouse.y <= y + h;
    ctx.fillStyle = primary ? (hover ? '#f5c518' : '#e8b90f') : (hover ? 'rgba(255,255,255,0.22)' : 'rgba(255,255,255,0.12)');
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();
    ctx.strokeStyle = primary ? '#7a5c00' : 'rgba(255,255,255,0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.fillStyle = primary ? '#1a1400' : '#ffffff';
    ctx.font = 'bold 19px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, cx, y + h / 2 + 1);
    this.buttons.push({ x, y, w, h, action });
  }

  drawTitle(ctx) {
    const vw = this.vw;
    const vh = this.vh;
    ctx.fillStyle = 'rgba(6,10,16,0.62)';
    ctx.fillRect(0, 0, vw, vh);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#e8b90f';
    ctx.font = 'bold 64px sans-serif';
    ctx.fillText('EMBER COAST GP', vw / 2, vh / 2 - 150);
    ctx.fillStyle = '#ffffff';
    ctx.font = '22px sans-serif';
    ctx.fillText('A three-lap sprint around the coast — you against three rivals.', vw / 2, vh / 2 - 104);
    ctx.fillStyle = '#cfe3ff';
    ctx.font = '16px sans-serif';
    ctx.fillText('Cut the corners and the gravel will eat your speed. Mind the hairpin.', vw / 2, vh / 2 - 76);
    this.button(ctx, vw / 2, vh / 2 - 20, 260, 56, 'START RACE', () => this.startRace(), true);
    this.button(ctx, vw / 2, vh / 2 + 52, 260, 48, 'HOW TO PLAY', () => { this.state = 'help'; });
    this.button(ctx, vw / 2, vh / 2 + 116, 260, 48, this.sound.muted ? 'SOUND: OFF' : 'SOUND: ON', () => this.sound.setMuted(!this.sound.muted));
    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.font = '14px sans-serif';
    ctx.fillText('Keyboard + mouse  ·  3 laps  ·  4 cars  ·  Best lap counts', vw / 2, vh - 28);
  }

  drawHelp(ctx) {
    const vw = this.vw;
    const vh = this.vh;
    ctx.fillStyle = 'rgba(6,10,16,0.78)';
    ctx.fillRect(0, 0, vw, vh);
    const x = vw / 2 - 300;
    this.panel(ctx, x, vh / 2 - 190, 600, 380);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffe27a';
    ctx.font = 'bold 26px sans-serif';
    ctx.fillText('HOW TO PLAY', x + 28, vh / 2 - 148);
    ctx.fillStyle = '#ffffff';
    ctx.font = '17px sans-serif';
    const lines = [
      'Drive:  W / Up to accelerate,  S / Down to brake and reverse.',
      'Steer:  A / D or Left / Right. The car drifts a little — ease off',
      '  to hold a line through the bends.',
      'Goal:  3 laps. Cross the checkered line after the three',
      '  checkpoints or the lap does not count — no shortcuts.',
      'Off the road:  gravel and sand slow you down hard. Get back',
      '  on the asphalt before the pack passes you.',
      'Rivals:  Marlowe, Okafor and Lindqvist race the same line.',
      '  Bumping is allowed; being punted into the sand is not fun.',
      'Keys:  P pause  ·  R restart race  ·  M mute  ·  Esc back.',
    ];
    lines.forEach((ln, i) => ctx.fillText(ln, x + 28, vh / 2 - 108 + i * 26));
    this.button(ctx, vw / 2, vh / 2 + 128, 200, 48, 'BACK', () => { this.state = 'title'; }, true);
  }

  drawPaused(ctx) {
    const vw = this.vw;
    const vh = this.vh;
    ctx.fillStyle = 'rgba(6,10,16,0.6)';
    ctx.fillRect(0, 0, vw, vh);
    ctx.textAlign = 'center';
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 44px sans-serif';
    ctx.fillText('PAUSED', vw / 2, vh / 2 - 110);
    this.button(ctx, vw / 2, vh / 2 - 50, 240, 52, 'RESUME', () => { this.state = 'racing'; }, true);
    this.button(ctx, vw / 2, vh / 2 + 18, 240, 48, 'RESTART RACE', () => this.startRace());
    this.button(ctx, vw / 2, vh / 2 + 82, 240, 48, 'QUIT TO MENU', () => { this.resetRace(); this.state = 'title'; });
  }

  drawResults(ctx) {
    const vw = this.vw;
    const vh = this.vh;
    ctx.fillStyle = 'rgba(6,10,16,0.72)';
    ctx.fillRect(0, 0, vw, vh);
    const w = 620;
    const x = vw / 2 - w / 2;
    const y = vh / 2 - 220;
    this.panel(ctx, x, y, w, 400);
    const you = this.results[0].name === 'YOU';
    ctx.textAlign = 'center';
    ctx.fillStyle = you ? '#7ee787' : '#ffe27a';
    ctx.font = 'bold 34px sans-serif';
    ctx.fillText(you ? 'YOU WIN THE EMBER COAST GP' : 'RACE OVER', vw / 2, y + 52);
    ctx.fillStyle = '#cfe3ff';
    ctx.font = '16px sans-serif';
    ctx.fillText(you ? 'Three laps, fastest when it mattered. The coast is yours.' : 'The chequered flag fell. Rematch?', vw / 2, y + 84);
    // Table header.
    ctx.textAlign = 'left';
    ctx.fillStyle = '#8fa3bf';
    ctx.font = 'bold 14px sans-serif';
    ctx.fillText('POS', x + 30, y + 122);
    ctx.fillText('DRIVER', x + 90, y + 122);
    ctx.fillText('BEST LAP', x + 300, y + 122);
    ctx.fillText('TOTAL / GAP', x + 440, y + 122);
    ctx.strokeStyle = 'rgba(255,255,255,0.2)';
    ctx.beginPath();
    ctx.moveTo(x + 24, y + 132);
    ctx.lineTo(x + w - 24, y + 132);
    ctx.stroke();
    this.results.forEach((r, i) => {
      const ry = y + 168 + i * 38;
      ctx.fillStyle = r.name === 'YOU' ? '#ffe27a' : '#ffffff';
      ctx.font = 'bold 18px sans-serif';
      ctx.fillText(ordinal(i + 1), x + 30, ry);
      ctx.fillStyle = r.color;
      ctx.beginPath();
      ctx.arc(x + 76, ry - 6, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(`${r.name}  #${r.number}`, x + 96, ry);
      ctx.fillText(fmtTime(r.best), x + 300, ry);
      ctx.fillText(r.total != null ? fmtTime(r.total) : '—', x + 440, ry);
      if (r.gap != null && r.gap > 0) {
        ctx.fillStyle = '#cfe3ff';
        ctx.font = '15px sans-serif';
        ctx.fillText(`+${r.gap.toFixed(3)}`, x + 540, ry);
        ctx.font = 'bold 18px sans-serif';
      }
    });
    this.button(ctx, vw / 2 - 130, y + 330, 240, 52, 'RACE AGAIN', () => this.startRace(), true);
    this.button(ctx, vw / 2 + 130, y + 330, 240, 52, 'MAIN MENU', () => { this.resetRace(); this.state = 'title'; });
  }
}
