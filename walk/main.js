// walk — walk with the camera; objects are detected, tracked and frozen in space.
//
//   camera ──► WebGL effect (every frame) ──────────────────────────► screen
//      ├──► motion estimate (every frame, ~1 ms) ──► camera shift ──┘
//      └──► detector worker (10–20/s) ──► tracker (IDs, smoothing) ──► boxes, frozen cards

import { Renderer, EFFECTS } from './gl.js';
import { Tracker } from './tracker.js';
import { MotionEstimator } from './motion.js';
import { detectorFromUrl } from './detector.js';

const DET_SIZE = 512;          // longest side of the frame sent to the detector
const DET_MIN_INTERVAL = 50;   // ms, at most ~20 detections a second (battery, heat)
const MAX_CARDS = 40;          // frozen objects kept at once (oldest go first)
const AUTO_EVERY = 1200;       // ms, a moving object is frozen again at most this often…
const AUTO_GAP = 200;          // …and at most one auto-freeze per this many ms overall
const REC_MAX_PIXELS = 0.6e6;  // video is recorded smaller than the screen, so phones keep up at 30 fps
const REC_FPS = 30;
const TRAIL_AMOUNT = 0.16;     // how fast the "trails" effect forgets (lower = longer trails)
// depth: when you walk forward the picture grows; frozen cards grow with it (× this gain,
// so they feel a bit closer than the background) and slide out to the edges.
// ?depth=0 switches it off, ?depth=2 exaggerates it.
const DEPTH_GAIN = (() => {
  const v = parseFloat(new URLSearchParams(location.search).get('depth'));
  return Number.isFinite(v) ? Math.max(0, Math.min(4, v)) : 1.0;
})();
// anchors: a still thing that is in view and has a frozen card shows how far the camera model
// has drifted (its fresh box vs its card). All cards are pulled by this much per frame.
// ?anchors=0 switches it off (to compare)
const ANCHOR_GAIN = new URLSearchParams(location.search).get('anchors') === '0' ? 0 : 0.06;
const PASS_FADE = [1.1, 2.0];  // a card fades out between these sizes (× screen) — you "walk through" it
const PASS_GONE = 2.4;         // …and is removed beyond this

// what the chips at the bottom switch on and off; "things" is everything else (cups, chairs, …)
const VEHICLES = ['bicycle', 'car', 'motorcycle', 'bus', 'train', 'truck', 'boat', 'airplane'];
const ANIMALS = ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'];
function categoryOf(label) {
  if (label === 'person') return 'people';
  if (VEHICLES.includes(label)) return 'vehicles';
  if (ANIMALS.includes(label)) return 'animals';
  return 'things';
}

// echo: frozen objects cool down (lose colour, take the class tint) and fade away after this long
const ECHO_STEPS = [8000, 3000, 0]; // ms; 0 = they stay until "clear"
// echo is switched off for now (owner's call): cards stay until "clear" or until you walk
// through them, and the echo button is hidden. Set to true to bring it back.
const ECHO_ENABLED = false;

const PALETTE = ['#ff3860', '#3dd6ff', '#7dff6a', '#ffdd57', '#b77dff', '#ff9933', '#00e0b8', '#ff6ad5'];
const CLASS_COLORS = {
  person: '#ff3860',
  car: '#3dd6ff', truck: '#3dd6ff', bus: '#3dd6ff', train: '#3dd6ff',
  bicycle: '#7dff6a', motorcycle: '#7dff6a',
  dog: '#ffdd57', cat: '#ffdd57', bird: '#ffdd57', horse: '#ffdd57',
};
function colorFor(label) {
  if (CLASS_COLORS[label]) return CLASS_COLORS[label];
  let h = 0;
  for (const ch of label) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return PALETTE[Math.abs(h) % PALETTE.length];
}

const $ = (id) => document.getElementById(id);
const video = $('video');
const glCanvas = $('gl');
const overlay = $('overlay');
const octx = overlay.getContext('2d');
const ui = {
  intro: $('intro'), introStatus: $('intro-status'), start: $('btn-start'),
  hud: $('hud'), stats: $('stats'), toast: $('toast'),
  effect: $('btn-effect'), auto: $('btn-auto'), shutter: $('btn-shutter'), clear: $('btn-clear'),
  rec: $('btn-rec'), save: $('btn-save'), recLabel: $('rec-label'), filters: $('filters'), echo: $('btn-echo'), invert: $('btn-invert'), flip: $('btn-flip'),
};

const state = {
  effect: 'reveal',
  classes: { people: true, vehicles: true, animals: true, things: true },
  echo: ECHO_ENABLED ? ECHO_STEPS[0] : 0,
  freezeMode: 'auto',         // 'auto' freezes by itself, 'tap' only on a tap, 'follow' never (boxes just follow)
  invert: false,              // the effect goes on the objects instead of the world
  facing: 'environment',      // 'environment' (back) or 'user' (front, shown mirrored like a selfie)
  running: false,
  // camera: screen = world × z + (x, y). x, y = accumulated shift (CSS px), z = accumulated zoom
  cam: { x: 0, y: 0, z: 1 },
  cards: [],                  // frozen objects
  lastAutoFreeze: 0,
};

let renderer;
try {
  renderer = new Renderer(glCanvas);
} catch (err) {
  showIntroError('This browser cannot run WebGL2, which walk needs. Try a recent Chrome or Safari.');
  throw err;
}
const tracker = new Tracker();
const motion = new MotionEstimator(96);
// ?debug: the inner state is reachable from the console (window.__walk), for tests
if (new URLSearchParams(location.search).has('debug')) window.__walk = { state, tracker };

// ---------------------------------------------------------------- layout
let W = 1, H = 1, ratio = 1;

function resize() {
  W = Math.max(1, window.innerWidth);
  H = Math.max(1, window.innerHeight);
  ratio = Math.min(window.devicePixelRatio || 1, 2);
  const maxPixels = 1.6e6; // keeps phones cool: effects do not need full retina
  if (W * H * ratio * ratio > maxPixels) ratio = Math.sqrt(maxPixels / (W * H));
  const bw = Math.round(W * ratio);
  const bh = Math.round(H * ratio);
  renderer.resize(bw, bh);
  overlay.width = bw;
  overlay.height = bh;
}
window.addEventListener('resize', resize);
resize();

// how the camera frame covers the screen (CSS px)
function cover() {
  const vw = video.videoWidth || 1;
  const vh = video.videoHeight || 1;
  const s = Math.max(W / vw, H / vh);
  const dw = vw * s;
  const dh = vh * s;
  return { vw, vh, s, dw, dh, ox: (W - dw) / 2, oy: (H - dh) / 2 };
}

// world ⇄ screen (CSS px). The world is the screen at the moment the camera started,
// moved and scaled back by the camera motion measured since then.
const toScreen = (b, cam = state.cam) => ({
  x: b.x * cam.z + cam.x, y: b.y * cam.z + cam.y, w: b.w * cam.z, h: b.h * cam.z,
});
const toWorld = (b, cam = state.cam) => ({
  x: (b.x - cam.x) / cam.z, y: (b.y - cam.y) / cam.z, w: b.w / cam.z, h: b.h / cam.z,
});

// ---------------------------------------------------------------- detector (in its own thread)
// ?cpu runs the network on the CPU, ?gpu keeps it on the GPU even when drawing gets slow
const stats = { frames: 0, dets: 0, fps: 0, detFps: 0 };
const detector = detectorFromUrl({
  scoreThreshold: 0.35,
  maxResults: 16,
  onReady: (delegate) => setIntroStatus(`Model ready (${delegate})`),
  onError: () => {
    showIntroError('The detection model could not load. Check the connection and reload the page.');
    toast('Detection model failed to load', 4000);
  },
  onSwitch: () => toast('Slow GPU: the detector moves to the CPU', 2500),
});

let lastDetStart = 0;
async function maybeDetect(now) {
  if (!detector.ready || detector.busy || video.readyState < 2) return;
  if (now - lastDetStart < DET_MIN_INTERVAL) return;
  lastDetStart = now;
  // the camera shift at the moment of this frame: boxes are placed in the world with it
  const cam = { ...state.cam };
  const res = await detector.detect(video, video.videoWidth, video.videoHeight, DET_SIZE);
  if (!res || !state.running) return;
  stats.dets++;
  onDetections(res.detections, cam);
}

function onDetections(detections, cam) {
  const L = cover();
  const dets = [];
  for (const d of mergeDuplicates(detections)) {
    if (!state.classes[categoryOf(d.label)]) continue;
    const dx = mirrored() ? 1 - d.x - d.w : d.x;   // the front camera is shown mirrored
    const world = toWorld({ x: L.ox + dx * L.dw, y: L.oy + d.y * L.dh, w: d.w * L.dw, h: d.h * L.dh }, cam);
    dets.push({ label: d.label, score: d.score, ...world });
  }
  tracker.update(dets, performance.now());
}

// ---------------------------------------------------------------- camera
const mirrored = () => state.facing === 'user';

function openStream(facing) {
  return navigator.mediaDevices.getUserMedia({
    video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
    audio: false,
  });
}

// show the "⇄ camera" button only when the device has more than one camera
async function updateFlipButton() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter((d) => d.kind === 'videoinput').length;
    ui.flip.classList.toggle('hidden', cams < 2);
  } catch { /* leave it hidden */ }
}

let flipping = false;
async function flipCamera() {
  if (!state.running || flipping) return;
  flipping = true;
  const from = state.facing;
  const next = from === 'environment' ? 'user' : 'environment';
  // phones can run only one camera at a time: stop this one first
  if (video.srcObject) video.srcObject.getTracks().forEach((t) => t.stop());
  let stream;
  try {
    stream = await openStream(next);
  } catch (err) {
    console.warn('[walk] flip', err && err.name);
    toast('Could not switch the camera', 2000);
    try { stream = await openStream(from); } catch { flipping = false; return; }
    video.srcObject = stream;
    try { await video.play(); } catch { /* autoplay */ }
    flipping = false;
    return;
  }
  video.srcObject = stream;
  try { await video.play(); } catch { /* autoplay */ }
  state.facing = next;
  // a different picture: the frozen cards and the camera model belong to the old one
  clearCards();
  tracker.tracks = [];
  motion.reset();
  Object.assign(state.cam, { x: 0, y: 0, z: 1 });
  flipping = false;
  toast(next === 'user' ? 'Front camera' : 'Back camera', 1000);
}

async function startCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showIntroError('The camera needs a secure (https) page and a recent browser.');
    return;
  }
  ui.start.classList.add('dim');
  setIntroStatus('Starting the camera… allow access if the browser asks');
  let stream;
  try {
    stream = await openStream(state.facing);
  } catch (err) {
    console.error('[walk] getUserMedia', err && err.name, err && err.message);
    ui.start.classList.remove('dim');
    showIntroError(cameraErrorText(err));
    return;
  }
  video.srcObject = stream;
  try { await video.play(); } catch (err) { console.warn('[walk] play()', err); }
  await new Promise((res) => (video.readyState >= 2 ? res() : video.addEventListener('loadeddata', res, { once: true })));

  state.running = true;
  ui.intro.classList.add('hidden');
  ui.hud.classList.remove('hidden');
  ui.stats.classList.remove('hidden');
  if (!detector.ready) toast(detector.failed ? 'Detection model failed to load' : 'Loading the model…', 2500);
  keepScreenOn();
  updateFlipButton();
  watchVideoFrames();
  requestAnimationFrame(frame);
}

function cameraErrorText(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') return 'Camera access is blocked. Allow it in the browser settings and reload.';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found on this device.';
  return 'The camera could not start.';
}

let wakeLock = null;
async function keepScreenOn() {
  try { if ('wakeLock' in navigator) wakeLock = await navigator.wakeLock.request('screen'); } catch { /* optional */ }
}

// only do per-frame camera work (texture upload, motion) when the camera has a new frame
let newVideoFrame = true;
let lastVideoTime = -1;
function watchVideoFrames() {
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const onFrame = () => { newVideoFrame = true; video.requestVideoFrameCallback(onFrame); };
    video.requestVideoFrameCallback(onFrame);
  }
}
function hasNewVideoFrame() {
  if ('requestVideoFrameCallback' in HTMLVideoElement.prototype) {
    const v = newVideoFrame;
    newVideoFrame = false;
    return v;
  }
  if (video.currentTime !== lastVideoTime) { lastVideoTime = video.currentTime; return true; }
  return false;
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    motion.reset();            // the old frame is stale, it would look like a big jump
    if (state.running) keepScreenOn();
  }
});

// ---------------------------------------------------------------- freezing
function freeze(track, now) {
  const L = cover();
  const b = toScreen(track.display);
  // the part of the box that is actually inside the camera frame, in pixels of the picture as
  // shown (mirrored for the front camera)
  const x0 = Math.max(0, (b.x - L.ox) / L.s);
  const y0 = Math.max(0, (b.y - L.oy) / L.s);
  const x1 = Math.min(L.vw, (b.x + b.w - L.ox) / L.s);
  const y1 = Math.min(L.vh, (b.y + b.h - L.oy) / L.s);
  if (x1 - x0 < 6 || y1 - y0 < 6) return false;

  const onScreen = { x: L.ox + x0 * L.s, y: L.oy + y0 * L.s, w: (x1 - x0) * L.s, h: (y1 - y0) * L.s };
  const world = toWorld(onScreen);
  const scale = Math.min(1, 512 / Math.max(onScreen.w * ratio, onScreen.h * ratio));
  const crop = document.createElement('canvas');
  crop.width = Math.max(2, Math.round(onScreen.w * ratio * scale));
  crop.height = Math.max(2, Math.round(onScreen.h * ratio * scale));
  const cctx = crop.getContext('2d');
  if (mirrored()) {
    // the same area in the real (unmirrored) video, drawn flipped so the card matches the screen
    cctx.translate(crop.width, 0);
    cctx.scale(-1, 1);
    cctx.drawImage(video, L.vw - x1, y0, x1 - x0, y1 - y0, 0, 0, crop.width, crop.height);
  } else {
    cctx.drawImage(video, x0, y0, x1 - x0, y1 - y0, 0, 0, crop.width, crop.height);
  }

  state.cards.push({
    tex: renderer.createCardTexture(crop),
    world,
    label: track.label,
    id: track.id,
    color: colorFor(track.label),
    born: now,
  });
  while (state.cards.length > MAX_CARDS) renderer.deleteTexture(state.cards.shift().tex);
  track.lastFreeze = now;
  track.freezeBox = { ...track.display };
  return true;
}

function autoFreeze(now) {
  if (state.freezeMode !== 'auto' || now - state.lastAutoFreeze < AUTO_GAP) return;
  for (const t of tracker.visible()) {
    if (t.alpha < 0.9 || t.misses > 0 || now - t.born < 700 || now - t.lastFreeze < AUTO_EVERY) continue;
    const d = t.display;
    // a parked car is frozen once; something that walks away gets frozen again
    if (t.freezeBox) {
      const f = t.freezeBox;
      const moved = Math.hypot(d.x + d.w / 2 - (f.x + f.w / 2), d.y + d.h / 2 - (f.y + f.h / 2));
      if (moved < 0.4 * Math.max(d.w, d.h)) continue;
    }
    const s = toScreen(d);
    if (s.x < 0 || s.y < 0 || s.x + s.w > W || s.y + s.h > H) continue; // only whole objects
    if (freeze(t, now)) { state.lastAutoFreeze = now; return; }
  }
}

// The camera model (shift + zoom from motion.js) drifts a little: hand shake, parallax of near
// things, tilt. A still object that is in view and was frozen tells by how much — its fresh box
// should sit exactly on its card. Pull all cards (and so the whole frozen world) toward that.
// Only things and vehicles that stayed put count: people and animals move for real, and a car
// that drives off stops being an anchor as soon as it leaves its card.
function alignCardsToAnchors(now) {
  if (!state.cards.length) return;
  let sx = 0, sy = 0, sl = 0, ox = 0, oy = 0, n = 0;
  for (const t of tracker.visible()) {
    const cat = categoryOf(t.label);
    if (cat === 'people' || cat === 'animals' || t.alpha < 0.9 || t.misses > 0) continue;
    let card = null;
    for (let i = state.cards.length - 1; i >= 0; i--) {
      if (state.cards[i].id === t.id) { card = state.cards[i]; break; }
    }
    if (!card || now - card.born < 400) continue;
    const a = card.world, b = t.display;
    if (iou(a, b) < 0.25) continue;
    // the card may hold only the part of the object that was in the frame: compare shapes
    if (Math.abs(Math.log((a.w / a.h) / (b.w / b.h))) > 0.25) continue;
    const ddx = (b.x + b.w / 2) - (a.x + a.w / 2);
    const ddy = (b.y + b.h / 2) - (a.y + a.h / 2);
    const dl = 0.5 * Math.log((b.w * b.h) / (a.w * a.h));
    // small differences are drift; big ones mean the object really moved
    if (Math.hypot(ddx, ddy) > 0.35 * Math.max(a.w, a.h) || Math.abs(dl) > 0.4) continue;
    sx += ddx; sy += ddy; sl += dl;
    ox += a.x + a.w / 2; oy += a.y + a.h / 2;
    n++;
  }
  state.anchors = n;           // for ?debug
  if (!n) return;
  const dx = (sx / n) * ANCHOR_GAIN, dy = (sy / n) * ANCHOR_GAIN;
  const k = Math.exp((sl / n) * ANCHOR_GAIN);
  ox /= n; oy /= n;
  for (const c of state.cards) {
    const w = c.world;
    w.x = ox + (w.x - ox) * k + dx;
    w.y = oy + (w.y - oy) * k + dy;
    w.w *= k;
    w.h *= k;
  }
}

// 0 = just frozen … 1 = gone (always 0 when the echo is off)
function echoAge(c, now) {
  return state.echo ? Math.min(1, (now - c.born) / state.echo) : 0;
}
function smoothstep(a, b, x) {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}
// how big the card is on screen now, relative to the screen (1 = as big as the screen)
function cardScreenSize(c) {
  const b = toScreen(c.world);
  return Math.max(b.w / W, b.h / H);
}
function cardAlpha(c, now) {
  const fadeIn = Math.min(1, 0.4 + (now - c.born) / 200);
  const pass = 1 - smoothstep(PASS_FADE[0], PASS_FADE[1], cardScreenSize(c)); // walking through it
  return fadeIn * pass * (1 - smoothstep(0.35, 1, echoAge(c, now)));
}

function iou(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  return inter / (a.w * a.h + b.w * b.h - inter || 1);
}

// The detector sometimes returns two boxes for one thing: the same class twice, one box
// inside the other, or two classes for the same object (dining table / bench).
// Keep the most confident one.
function mergeDuplicates(dets) {
  const kept = [];
  for (const d of dets.slice().sort((a, b) => b.score - a.score)) {
    const dup = kept.some((k) => {
      const o = iou(k, d);
      if (k.label !== d.label) return o > 0.6;
      const inter = o * (k.w * k.h + d.w * d.h) / (1 + o);
      const inside = inter / Math.min(k.w * k.h, d.w * d.h);
      return o > 0.4 || (inside > 0.8 && o > 0.2);
    });
    if (!dup) kept.push(d);
  }
  return kept;
}

function clearCards() {
  for (const c of state.cards) renderer.deleteTexture(c.tex);
  state.cards = [];
}

// frozen cards that are shown: none in "follow" (they are kept and come back with auto / tap)
function visibleCards() {
  return state.freezeMode === 'follow' ? [] : state.cards;
}

// tap a box to freeze just that object
$('stage').addEventListener('pointerdown', (e) => {
  if (!state.running || state.freezeMode === 'follow') return;
  const x = e.clientX, y = e.clientY;
  const hits = tracker.visible()
    .map((t) => ({ t, b: toScreen(t.display) }))
    .filter(({ b }) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)
    .sort((a, b) => a.b.w * a.b.h - b.b.w * b.b.h); // the smallest box under the finger
  if (hits.length) {
    freeze(hits[0].t, performance.now());
    flashUntil = performance.now() + 80;
  }
});

// ---------------------------------------------------------------- main loop
let lastT = performance.now();
let flashUntil = 0;

function frame(now) {
  requestAnimationFrame(frame);
  const dt = Math.min(0.1, (now - lastT) / 1000);
  lastT = now;
  stats.frames++;

  if (video.readyState >= 2 && hasNewVideoFrame()) {
    const m = motion.update(video, video.videoWidth, video.videoHeight);
    if (m.ok) {
      const L = cover();
      // the picture grew by k around the screen centre, then moved by (dx, dy)
      const k = Math.pow(m.zoom, DEPTH_GAIN);
      const cx = W / 2, cy = H / 2;
      const dx = mirrored() ? -m.dx : m.dx;      // the front camera is shown mirrored
      state.cam.x = cx + k * (state.cam.x - cx) + dx * L.dw;
      state.cam.y = cy + k * (state.cam.y - cy) + m.dy * L.dh;
      state.cam.z *= k;
    }
    renderer.uploadVideo(video);
  }

  maybeDetect(now);
  tracker.step(dt, now);
  alignCardsToAnchors(now);
  autoFreeze(now);

  // cards go when their echo is over, or when you have walked through them
  state.cards = state.cards.filter((c) => {
    if ((!state.echo || now - c.born < state.echo) && cardScreenSize(c) < PASS_GONE) return true;
    renderer.deleteTexture(c.tex);
    return false;
  });

  const live = draw(now);
  // a frame for the video every 1/30 s (drawing it every screen frame only costs time)
  if (recorder && now - recorder.lastFrame >= 1000 / REC_FPS - 4) {
    recorder.lastFrame = now;
    composite(recorder.ctx, recorder.canvas);
    if (recorder.track) recorder.track.requestFrame();
  }
  updateStats(now, live.length);
}

// camera + effect + frozen cards (WebGL), then boxes and labels (2D overlay)
function draw(now) {
  const L = cover();
  const live = tracker.visible();
  const boxes = live.filter((t) => t.alpha > 0.5).map((t) => {
    const b = toScreen(t.display);
    return [b.x / W, b.y / H, (b.x + b.w) / W, (b.y + b.h) / H];
  });

  const cards = [];
  for (const c of visibleCards()) {
    const b = toScreen(c.world);
    if (b.x > W || b.y > H || b.x + b.w < 0 || b.y + b.h < 0) continue;
    const age = now - c.born;
    cards.push({
      tex: c.tex,
      rect: [b.x / W, b.y / H, (b.x + b.w) / W, (b.y + b.h) / H],
      sizePx: [b.w * ratio, b.h * ratio],
      color: c.color,
      alpha: cardAlpha(c, now),
      fade: smoothstep(0, 0.6, echoAge(c, now)),
      flash: Math.max(0, 1 - age / 260) * 0.85,
    });
  }

  renderer.render({
    mode: state.effect,
    invert: state.invert,
    // screen → video uv; mirrored for the front camera (uv.x = 1 − uv.x)
    cover: mirrored()
      ? [-W / L.dw, H / L.dh, 1 + L.ox / L.dw, -L.oy / L.dh]
      : [W / L.dw, H / L.dh, -L.ox / L.dw, -L.oy / L.dh],
    boxes,
    cards,
    trailAmount: TRAIL_AMOUNT,
    time: now / 1000,
    pixelRatio: ratio,
  });
  drawOverlay(now, live);
  return live;
}

// ---------------------------------------------------------------- overlay (boxes, labels)
const FONT = "600 11px Inter, -apple-system, 'Segoe UI', Roboto, sans-serif";

function tag(text, x, y, color, alpha) {
  octx.font = FONT;
  const w = octx.measureText(text).width + 10;
  const h = 17;
  x = Math.max(0, Math.min(W - w, x));
  const ty = Math.max(0, y - h);
  octx.globalAlpha = alpha;
  octx.fillStyle = color;
  octx.fillRect(x, ty, w, h);
  octx.fillStyle = '#000';
  octx.fillText(text, x + 5, ty + 12);
}

function drawOverlay(now, live) {
  octx.setTransform(ratio, 0, 0, ratio, 0, 0);
  octx.clearRect(0, 0, W, H);
  octx.lineJoin = 'miter';

  // paths of the same object frozen several times (a walking person leaves a trail)
  const byId = new Map();
  for (const c of visibleCards()) {
    if (!byId.has(c.id)) byId.set(c.id, []);
    byId.get(c.id).push(c);
  }
  octx.setLineDash([3, 4]);
  octx.lineWidth = 1;
  for (const list of byId.values()) {
    octx.strokeStyle = list[0].color;
    for (let i = 1; i < list.length; i++) {
      const a = toScreen(list[i - 1].world);
      const b = toScreen(list[i].world);
      octx.globalAlpha = 0.7 * Math.min(cardAlpha(list[i - 1], now), cardAlpha(list[i], now));
      octx.beginPath();
      octx.moveTo(a.x + a.w / 2, a.y + a.h / 2);
      octx.lineTo(b.x + b.w / 2, b.y + b.h / 2);
      octx.stroke();
    }
  }
  octx.setLineDash([]);

  // frozen cards: small tag on top (not when the live box of the same object sits right there)
  for (const c of visibleCards()) {
    const b = toScreen(c.world);
    if (b.x > W || b.y > H || b.x + b.w < 0 || b.y + b.h < 0) continue;
    if (live.some((t) => t.id === c.id && iou(t.display, c.world) > 0.3)) continue;
    const a = cardAlpha(c, now);
    if (a > 0.15) tag(`${c.label} #${c.id}`, b.x, b.y, c.color, 0.9 * a);
  }

  // live objects: corner brackets + label
  for (const t of live) {
    const b = toScreen(t.display);
    const color = colorFor(t.label);
    const a = t.alpha;
    const k = Math.max(8, Math.min(22, Math.min(b.w, b.h) * 0.22));
    octx.globalAlpha = a * 0.35;
    octx.strokeStyle = color;
    octx.lineWidth = 1;
    octx.strokeRect(b.x, b.y, b.w, b.h);
    octx.globalAlpha = a;
    octx.lineWidth = 3;
    octx.beginPath();
    for (const [cx, cy, sx, sy] of [[b.x, b.y, 1, 1], [b.x + b.w, b.y, -1, 1], [b.x, b.y + b.h, 1, -1], [b.x + b.w, b.y + b.h, -1, -1]]) {
      octx.moveTo(cx + sx * k, cy);
      octx.lineTo(cx, cy);
      octx.lineTo(cx, cy + sy * k);
    }
    octx.stroke();
    tag(`${t.label} ${Math.round(t.score * 100)}%  #${t.id}`, b.x, b.y - 2, color, a);
  }

  if (now < flashUntil) {
    octx.globalAlpha = 0.35;
    octx.fillStyle = '#fff';
    octx.fillRect(0, 0, W, H);
  }
  octx.globalAlpha = 1;
}

// ---------------------------------------------------------------- stats
let statsLast = performance.now();
function updateStats(now, nLive) {
  if (now - statsLast < 500) return;
  const sec = (now - statsLast) / 1000;
  stats.fps = stats.frames / sec;
  stats.detFps = stats.dets / sec;
  stats.frames = 0;
  stats.dets = 0;
  statsLast = now;
  const det = detector.ready
    ? `${detector.delegate} · ${stats.detFps.toFixed(0)} det/s · ${detector.ms.toFixed(0)} ms`
    : (detector.failed ? 'model failed' : 'loading model…');
  ui.stats.textContent = `${det}\n${stats.fps.toFixed(0)} fps · ${nLive} live · ${state.cards.length} frozen`
    + (DEPTH_GAIN ? ` · depth ×${state.cam.z.toFixed(2)}` : '');
  if (state.running) detector.checkSpeed(stats.fps);
}

// ---------------------------------------------------------------- photo & video
function composite(ctx, canvas) {
  ctx.drawImage(glCanvas, 0, 0, canvas.width, canvas.height);
  ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);
}

// Everything happens inside the tap: iOS Safari opens the share sheet only from a tap,
// so the photo cannot wait for the next frame or an async toBlob.
function takePhoto() {
  if (!state.running) return;
  draw(performance.now()); // a fresh frame, so the WebGL picture is there to copy
  const c = document.createElement('canvas');
  c.width = glCanvas.width;
  c.height = glCanvas.height;
  composite(c.getContext('2d'), c);
  const blob = dataUrlToBlob(c.toDataURL('image/jpeg', 0.92));
  flashUntil = performance.now() + 90;
  saveFile(blob, `walk-${stamp()}.jpg`);
}

function dataUrlToBlob(url) {
  const comma = url.indexOf(',');
  const type = url.slice(5, url.indexOf(';'));
  const bin = atob(url.slice(comma + 1));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

let recorder = null;
let recTimer = null;
function toggleRecording() {
  if (recorder) { recorder.rec.stop(); return; }
  if (typeof MediaRecorder === 'undefined') { toast('This browser cannot record video', 2000); return; }
  const canvas = document.createElement('canvas');
  const k = Math.min(1, Math.sqrt(REC_MAX_PIXELS / (glCanvas.width * glCanvas.height)));
  canvas.width = Math.round((glCanvas.width * k) / 2) * 2; // H.264 wants even sizes
  canvas.height = Math.round((glCanvas.height * k) / 2) * 2;
  const ctx = canvas.getContext('2d');
  composite(ctx, canvas);
  const mime = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
    .find((t) => MediaRecorder.isTypeSupported(t));
  // captureStream(30) drops frames that come a hair sooner than 1/30 s after the last one,
  // which halves the frame rate; with captureStream(0) + requestFrame() every drawn frame is kept
  let stream = canvas.captureStream(0);
  let track = stream.getVideoTracks()[0];
  if (!track || typeof track.requestFrame !== 'function') {
    stream = canvas.captureStream(REC_FPS);
    track = null;
  }
  let rec;
  try {
    rec = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 6e6 } : undefined);
  } catch (err) {
    console.error(err);
    toast('Recording is not supported here', 2000);
    return;
  }
  const chunks = [];
  rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    const type = rec.mimeType || mime || 'video/webm';
    const blob = new Blob(chunks, { type });
    recorder = null;
    clearInterval(recTimer);
    ui.rec.classList.remove('recording');
    ui.recLabel.textContent = 'rec';
    if (blob.size) saveFile(blob, `walk-${stamp()}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
  };
  rec.start(1000);
  recorder = { rec, canvas, ctx, track, started: performance.now(), lastFrame: 0 };
  ui.rec.classList.add('recording');
  const tick = () => {
    if (!recorder) return;
    const s = Math.floor((performance.now() - recorder.started) / 1000);
    ui.recLabel.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  recTimer = setInterval(tick, 500);
}

// On phones the share sheet puts it straight into Photos. navigator.share is called before
// any await, so it still counts as part of the tap that asked for it.
async function saveFile(blob, name) {
  const file = new File([blob], name, { type: blob.type });
  const phone = window.matchMedia('(pointer: coarse)').matches;
  if (phone && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      // the tap was too long ago (e.g. a long video): one more tap opens the share sheet
      if (err.name !== 'AbortError') offerSave(file);
    }
    return;
  }
  download(file);
}

function download(file) {
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

let pendingFile = null;
let saveTimer = null;
function offerSave(file) {
  pendingFile = file;
  ui.save.textContent = file.type.startsWith('video') ? 'Save video ↓' : 'Save photo ↓';
  ui.save.classList.remove('hidden');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => ui.save.classList.add('hidden'), 20000);
}
function savePending() {
  const file = pendingFile;
  pendingFile = null;
  ui.save.classList.add('hidden');
  if (!file) return;
  navigator.share({ files: [file] }).catch((err) => { if (err.name !== 'AbortError') download(file); });
}

// ---------------------------------------------------------------- UI
let toastTimer = null;
function toast(text, ms = 1500) {
  ui.toast.textContent = text;
  ui.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ui.toast.classList.remove('show'), ms);
}

function setIntroStatus(text) {
  ui.introStatus.textContent = text;
  ui.introStatus.classList.remove('error');
}
function showIntroError(text) {
  ui.introStatus.textContent = text;
  ui.introStatus.classList.add('error');
}

ui.start.addEventListener('click', startCamera);
ui.clear.addEventListener('click', () => { clearCards(); toast('Cleared', 900); });
ui.shutter.addEventListener('click', takePhoto);
ui.save.addEventListener('click', savePending);
ui.rec.addEventListener('click', toggleRecording);
ui.effect.textContent = state.effect;
// effects whose default is "on the objects" (invert on); the rest start on the world
const INVERTED_BY_DEFAULT = ['mosaic'];
ui.effect.addEventListener('click', () => {
  state.effect = EFFECTS[(EFFECTS.indexOf(state.effect) + 1) % EFFECTS.length];
  ui.effect.textContent = state.effect;
  state.invert = INVERTED_BY_DEFAULT.includes(state.effect);
  ui.invert.classList.toggle('on', state.invert);
});
ui.flip.addEventListener('click', flipCamera);
// freeze button: auto → tap → follow → auto
const FREEZE_MODES = ['auto', 'tap', 'follow'];
const FREEZE_TOASTS = {
  auto: 'Objects freeze by themselves',
  tap: 'Tap a box to freeze it',
  follow: 'No freezing: boxes follow the objects',
};
function showFreezeMode() {
  ui.auto.textContent = state.freezeMode;
  ui.auto.classList.toggle('on', state.freezeMode !== 'follow');
}
showFreezeMode();
ui.auto.addEventListener('click', () => {
  state.freezeMode = FREEZE_MODES[(FREEZE_MODES.indexOf(state.freezeMode) + 1) % FREEZE_MODES.length];
  showFreezeMode();
  toast(FREEZE_TOASTS[state.freezeMode], 1400);
});
ui.invert.addEventListener('click', () => {
  state.invert = !state.invert;
  ui.invert.classList.toggle('on', state.invert);
  toast(state.invert ? 'The effect goes on the objects' : 'The effect goes on the world', 1400);
});
ui.filters.querySelectorAll('[data-cat]').forEach((btn) => {
  btn.addEventListener('click', () => {
    const cat = btn.dataset.cat;
    state.classes[cat] = !state.classes[cat];
    btn.classList.toggle('on', state.classes[cat]);
    tracker.tracks = tracker.tracks.filter((t) => state.classes[categoryOf(t.label)]);
  });
});
const echoLabel = (ms) => (ms ? `echo ${ms / 1000}s` : 'echo ∞');
ui.echo.textContent = echoLabel(state.echo);
if (!ECHO_ENABLED) ui.echo.classList.add('hidden');
ui.echo.addEventListener('click', () => {
  state.echo = ECHO_STEPS[(ECHO_STEPS.indexOf(state.echo) + 1) % ECHO_STEPS.length];
  ui.echo.textContent = echoLabel(state.echo);
  toast(state.echo ? `Frozen objects fade after ${state.echo / 1000} s` : 'Frozen objects stay until "clear"', 1400);
});

// handy for debugging from the console
window.__walk = { state, tracker, stats, detector };
