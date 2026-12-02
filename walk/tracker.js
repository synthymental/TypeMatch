// walk — keeps the same ID on an object from one detection to the next.
// A detector sees every frame as new; the tracker matches new boxes to the
// existing ones (same class, overlapping or close by), and smooths their motion.
// All boxes are in "world" coordinates: screen pixels minus the camera shift,
// so a parked car keeps its place while the phone pans.

const MAX_MISSES = 6;          // detections in a row an object may be missing before it is dropped
const MAX_UNSEEN_MS = 1500;    // …or this long without being seen
const CONFIRM_HITS = 2;        // seen this many times before it is shown (filters one-frame flickers)
const MIN_MATCH = 0.05;

function iou(a, b) {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

// how well a detection fits a track: overlap, or for fast motion, distance between centres
function matchScore(track, det) {
  if (track.label !== det.label) return 0;
  const o = iou(track.target, det);
  if (o > 0) return 0.1 + o;
  const t = track.target;
  const dx = (t.x + t.w / 2) - (det.x + det.w / 2);
  const dy = (t.y + t.h / 2) - (det.y + det.h / 2);
  const reach = 0.75 * Math.max(t.w, t.h, det.w, det.h);
  const d = Math.hypot(dx, dy);
  return d < reach ? 0.1 * (1 - d / reach) : 0;
}

export class Tracker {
  constructor() {
    this.tracks = [];
    this.nextId = 1;
  }

  // dets: [{label, score, x, y, w, h}] in world coordinates
  update(dets, now) {
    const pairs = [];
    this.tracks.forEach((t, ti) => dets.forEach((d, di) => {
      const s = matchScore(t, d);
      if (s > MIN_MATCH) pairs.push([s, ti, di]);
    }));
    pairs.sort((a, b) => b[0] - a[0]);

    const usedT = new Set();
    const usedD = new Set();
    for (const [, ti, di] of pairs) {
      if (usedT.has(ti) || usedD.has(di)) continue;
      usedT.add(ti); usedD.add(di);
      const t = this.tracks[ti];
      const d = dets[di];
      // light smoothing of the target itself, the display box eases toward it every frame
      const k = 0.65;
      t.target.x += (d.x - t.target.x) * k;
      t.target.y += (d.y - t.target.y) * k;
      t.target.w += (d.w - t.target.w) * k;
      t.target.h += (d.h - t.target.h) * k;
      t.score = d.score;
      t.hits++;
      t.misses = 0;
      t.lastSeen = now;
      if (t.hits >= CONFIRM_HITS) t.confirmed = true;
    }

    this.tracks.forEach((t, ti) => { if (!usedT.has(ti)) t.misses++; });

    dets.forEach((d, di) => {
      if (usedD.has(di)) return;
      const box = { x: d.x, y: d.y, w: d.w, h: d.h };
      this.tracks.push({
        id: this.nextId++,
        label: d.label,
        score: d.score,
        target: box,
        display: { ...box },
        hits: 1,
        misses: 0,
        born: now,
        lastSeen: now,
        confirmed: false,
        alpha: 0,
        // auto-freeze bookkeeping
        lastFreeze: 0,
        freezeBox: null,
      });
    });

    this.tracks = this.tracks.filter((t) =>
      t.misses <= MAX_MISSES && now - t.lastSeen <= MAX_UNSEEN_MS && (t.confirmed || t.misses < 2));

    // two tracks that ended up on the same object: keep the older ID
    const drop = new Set();
    for (let i = 0; i < this.tracks.length; i++) {
      for (let j = i + 1; j < this.tracks.length; j++) {
        const a = this.tracks[i], b = this.tracks[j];
        if (a.label !== b.label || drop.has(a) || drop.has(b)) continue;
        if (iou(a.target, b.target) > 0.5) drop.add(a.id < b.id ? b : a);
      }
    }
    if (drop.size) this.tracks = this.tracks.filter((t) => !drop.has(t));
  }

  // every frame: ease the drawn box toward the target, fade in/out, forget the long-unseen
  step(dt, now) {
    this.tracks = this.tracks.filter((t) => now - t.lastSeen <= MAX_UNSEEN_MS);
    const k = 1 - Math.exp(-dt * 12);
    for (const t of this.tracks) {
      const d = t.display;
      const g = t.target;
      d.x += (g.x - d.x) * k;
      d.y += (g.y - d.y) * k;
      d.w += (g.w - d.w) * k;
      d.h += (g.h - d.h) * k;
      const want = t.confirmed ? (t.misses > 1 ? 0.35 : 1) : 0;
      t.alpha += (want - t.alpha) * (1 - Math.exp(-dt * 10));
    }
  }

  visible() {
    return this.tracks.filter((t) => t.confirmed && t.alpha > 0.05);
  }

  clear() {
    this.tracks = [];
  }
}
