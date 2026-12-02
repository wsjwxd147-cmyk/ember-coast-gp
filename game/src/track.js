// track.js — Ember Coast GP circuit.
// The circuit is a closed Catmull-Rom spline through original control points.
// All geometry here is computed from those points: sampled centreline,
// cumulative length, curvature, nearest-point lookup and lap bookkeeping.
// No DOM is used, so Node can import this module for headless checks.
export const TRACK_WIDTH = 190; // road width in world units
export const WORLD_W = 2600;
export const WORLD_H = 1800;

// Control points of the coastal loop (clockwise). The top straight doubles
// as the start/finish straight; the bottom-left has the tight hairpin.
const CONTROL = [
  [400, 500], [900, 300], [1500, 280], [2050, 380], [2300, 700],
  [2200, 1050], [2350, 1350], [2000, 1600], [1400, 1500],
  [1100, 1650], [600, 1550], [350, 1200], [450, 800],
];

const SAMPLES_PER_SEGMENT = 56;

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [
    0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

export function buildTrack() {
  const n = CONTROL.length;
  const raw = [];
  for (let i = 0; i < n; i++) {
    const p0 = CONTROL[(i - 1 + n) % n];
    const p1 = CONTROL[i];
    const p2 = CONTROL[(i + 1) % n];
    const p3 = CONTROL[(i + 2) % n];
    for (let k = 0; k < SAMPLES_PER_SEGMENT; k++) {
      raw.push(catmullRom(p0, p1, p2, p3, k / SAMPLES_PER_SEGMENT));
    }
  }
  // Rotate so sample 0 sits on the start/finish line (top straight, x ~ 1200).
  let startIdx = 0;
  let best = Infinity;
  for (let i = 0; i < raw.length; i++) {
    const d = (raw[i][0] - 1200) ** 2 + (raw[i][1] - 290) ** 2;
    if (d < best) { best = d; startIdx = i; }
  }
  const pts = raw.slice(startIdx).concat(raw.slice(0, startIdx));
  const N = pts.length;

  // Cumulative arc length (world units) and per-sample heading.
  const cum = new Float64Array(N + 1);
  const heading = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % N];
    cum[i + 1] = cum[i] + Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  for (let i = 0; i < N; i++) {
    const a = pts[(i - 2 + N) % N];
    const b = pts[(i + 2) % N];
    heading[i] = Math.atan2(b[1] - a[1], b[0] - a[0]);
  }
  const totalLength = cum[N];

  // Curvature per sample (heading change per world unit), smoothed.
  const curv = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let dh = heading[(i + 3) % N] - heading[(i - 3 + N) % N];
    while (dh > Math.PI) dh -= 2 * Math.PI;
    while (dh < -Math.PI) dh += 2 * Math.PI;
    curv[i] = Math.abs(dh) / Math.max(1, cum[Math.min(N, i + 3)] - cum[Math.max(0, i - 3)] + 1);
  }
  // Smooth curvature over a small window so AI braking is not jittery.
  const smooth = new Float64Array(N);
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let k = -6; k <= 6; k++) s += curv[(i + k + N) % N];
    smooth[i] = s / 13;
  }

  // Kerb zones: samples where the road bends hard get red/white kerbs.
  const kerb = new Uint8Array(N);
  for (let i = 0; i < N; i++) kerb[i] = smooth[i] > 0.0035 ? 1 : 0;

  function nearest(x, y, hint = -1) {
    // Search a window around the hint, WRAPPED around the loop: the old
    // version clamped the window to [0, N), so a car crossing the
    // start/finish line (sample 0) could never see the samples just past
    // it, read itself as ~150 units off-track, and got stuck there.
    let bi = hint >= 0 ? hint : 0;
    let bd = Infinity;
    if (hint >= 0) {
      for (let k = -60; k <= 60; k++) {
        const i = (((hint + k) % N) + N) % N;
        const dx = pts[i][0] - x;
        const dy = pts[i][1] - y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; bi = i; }
      }
    } else {
      for (let i = 0; i < N; i++) {
        const dx = pts[i][0] - x;
        const dy = pts[i][1] - y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; bi = i; }
      }
    }
    if (bd > 200 * 200) {
      // Far from the hint (respawn/teleport): rescan everything.
      for (let i = 0; i < N; i++) {
        const dx = pts[i][0] - x;
        const dy = pts[i][1] - y;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; bi = i; }
      }
    }
    return { index: bi, dist: Math.sqrt(bd) };
  }

  // Signed index delta between two samples, wrapped to (-N/2, N/2].
  function deltaIndex(from, to) {
    let d = to - from;
    if (d > N / 2) d -= N;
    if (d < -N / 2) d += N;
    return d;
  }

  return {
    pts, N, cum, heading, curv: smooth, kerb, totalLength,
    halfWidth: TRACK_WIDTH / 2,
    nearest, deltaIndex,
    pointAt(i) { return pts[((i % N) + N) % N]; },
    headingAt(i) { return heading[((i % N) + N) % N]; },
    // World length (units) of `samples` centreline steps starting at i.
    lengthOf(i, samples) {
      const a = ((i % N) + N) % N;
      const b = a + samples;
      if (b <= N) return cum[b] - cum[a];
      return (cum[N] - cum[a]) + cum[b - N];
    },
  };
}

// Lap/checkpoint bookkeeping, shared by player and AI cars.
// `unwrapped` grows monotonically as the car advances along the centreline.
export function createProgress(track) {
  const N = track.N;
  return {
    unwrapped: 0, // samples advanced since the start line
    lastIndex: 0,
    lap: 1,
    checkpoints: [false, false, false], // 25% / 50% / 75% of the lap
    lapStartTime: 0,
    lapTimes: [],
    finished: false,
    finishTime: 0,
    update(index, now, totalLaps) {
      const d = track.deltaIndex(this.lastIndex, index);
      // Ignore absurd jumps (teleports); a real frame moves a few samples.
      if (Math.abs(d) > N / 4) { this.lastIndex = index; return false; }
      this.unwrapped += d;
      this.lastIndex = index;
      const lapFrac = (this.unwrapped % N) / N;
      if (lapFrac > 0.25) this.checkpoints[0] = true;
      if (lapFrac > 0.50) this.checkpoints[1] = true;
      if (lapFrac > 0.75) this.checkpoints[2] = true;
      let crossed = false;
      if (this.unwrapped >= N && this.checkpoints.every(Boolean)) {
        this.unwrapped -= N;
        this.checkpoints = [false, false, false];
        const t = now - this.lapStartTime;
        this.lapTimes.push(t);
        this.lapStartTime = now;
        this.lap += 1;
        crossed = true;
        if (this.lap > totalLaps) {
          this.finished = true;
          this.finishTime = now;
        }
      }
      return crossed;
    },
    // Total race progress in "laps", for ranking cars.
    raceProgress() {
      return (this.lap - 1) + this.unwrapped / N;
    },
  };
}
