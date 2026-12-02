// walk — walk with the camera; objects are detected, tracked and frozen in space.
//
//   camera ──► WebGL effect (every frame) ──────────────────────────► screen
//      ├──► motion estimate (every frame, ~1 ms) ──► camera shift ──┘
//      └──► detector worker (10–20/s) ──► tracker (IDs, smoothing) ──► boxes, frozen cards

import { Renderer, EFFECTS } from './gl.js';
import { Tracker } from './tracker.js';
import { MotionEstimator } from './motion.js';

const DET_SIZE = 512;          // longest side of the frame sent to the detector
const DET_MIN_INTERVAL = 50;   // ms, at most ~20 detections a second (battery, heat)
const MAX_CARDS = 30;          // frozen objects kept at once (oldest go first)
const AUTO_EVERY = 2500;       // ms, an object is frozen again at most this often…
const AUTO_GAP = 300;          // …and at most one auto-freeze per this many ms overall
const TRAIL_AMOUNT = 0.16;     // how fast the "trails" effect forgets (lower = longer trails)

const FILTERS = {
  all: null,
  people: ['person'],
  vehicles: ['bicycle', 'car', 'motorcycle', 'bus', 'train', 'truck', 'boat', 'airplane'],
  animals: ['bird', 'cat', 'dog', 'horse', 'sheep', 'cow', 'elephant', 'bear', 'zebra', 'giraffe'],
};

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
  effect: $('btn-effect'), auto: $('btn-auto'), freeze: $('btn-freeze'), clear: $('btn-clear'),
  photo: $('btn-photo'), rec: $('btn-rec'), recLabel: $('rec-label'), filters: $('filters'),
};

const state = {
  effect: 'reveal',
  filter: 'all',
  auto: true,
  running: false,
  detReady: false,
  detError: null,
  delegate: '',
  cam: { x: 0, y: 0 },        // accumulated camera shift, CSS px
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

const toScreen = (b) => ({ x: b.x + state.cam.x, y: b.y + state.cam.y, w: b.w, h: b.h });

// ---------------------------------------------------------------- detector worker
// ?cpu runs the network on the CPU, ?gpu keeps it on the GPU even when drawing gets slow
const params = new URLSearchParams(location.search);
const DET_OPTIONS = { scoreThreshold: 0.35, maxResults: 16 };
const pending = new Map();
let worker = null;
let frameSeq = 0;
let detBusy = false;
let lastDetStart = 0;
const stats = { frames: 0, dets: 0, detMs: 0, fps: 0, detFps: 0 };

function startWorker(cpuOnly) {
  if (worker) worker.terminate();
  pending.clear();
  detBusy = false;
  state.detReady = false;
  state.delegate = '';
  stats.detMs = 0;
  worker = new Worker(new URL('./detector-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = onWorkerMessage;
  worker.onerror = onWorkerError;
  worker.postMessage({ type: 'init', ...DET_OPTIONS, cpuOnly });
}

function onWorkerMessage(e) {
  const msg = e.data;
  if (msg.type === 'ready') {
    state.detReady = true;
    state.delegate = msg.delegate;
    setIntroStatus(`Model ready (${msg.delegate === 'GPU' ? 'GPU' : 'CPU'})`);
  } else if (msg.type === 'error' && msg.delegate === 'GPU') {
    console.warn('[walk] GPU detector failed, trying the CPU:', msg.message);
    startWorker(true);
  } else if (msg.type === 'error') {
    state.detError = msg.message;
    showIntroError('The detection model could not load. Check the connection and reload the page.');
    toast('Detection model failed to load', 4000);
    console.error('[walk] detector:', msg.message);
  } else if (msg.type === 'result') {
    detBusy = false;
    const meta = pending.get(msg.id);
    pending.delete(msg.id);
    if (!meta || !state.running) return;
    stats.dets++;
    stats.detMs = stats.detMs ? stats.detMs * 0.8 + msg.ms * 0.2 : msg.ms;
    onDetections(msg.detections, meta);
  }
}

function onWorkerError(e) {
  state.detError = e.message || 'worker error';
  showIntroError('The detector could not start in this browser.');
  console.error('[walk] worker', e);
}

startWorker(params.has('cpu'));

// On some devices the GPU is busy with the network for so long that the picture stutters.
// The CPU version finds objects a bit less often but leaves the GPU to the drawing.
let slowWindows = 0;
function checkDelegate() {
  if (state.delegate !== 'GPU' || params.has('gpu') || !state.running) return;
  if (stats.fps < 24 && stats.detMs > 60) slowWindows++;
  else slowWindows = 0;
  if (slowWindows >= 4) {
    slowWindows = 0;
    startWorker(true);
    toast('Slow GPU: the detector moves to the CPU', 2500);
  }
}

async function maybeDetect(now) {
  if (!state.detReady || detBusy || video.readyState < 2) return;
  if (now - lastDetStart < DET_MIN_INTERVAL) return;
  detBusy = true;
  lastDetStart = now;
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  const k = Math.min(1, DET_SIZE / Math.max(vw, vh));
  // the camera shift at the moment of this frame: boxes are placed in the world with it
  const meta = { cam: { ...state.cam } };
  let bitmap;
  try {
    bitmap = await createImageBitmap(video, {
      resizeWidth: Math.round(vw * k), resizeHeight: Math.round(vh * k), resizeQuality: 'low',
    });
  } catch {
    try { bitmap = await createImageBitmap(video); } catch { detBusy = false; return; }
  }
  const id = ++frameSeq;
  pending.set(id, meta);
  worker.postMessage({ type: 'frame', id, bitmap, ts: now }, [bitmap]);
}

function onDetections(detections, meta) {
  const L = cover();
  const allow = FILTERS[state.filter];
  const dets = [];
  for (const d of detections) {
    if (allow && !allow.includes(d.label)) continue;
    dets.push({
      label: d.label,
      score: d.score,
      x: L.ox + d.x * L.dw - meta.cam.x,
      y: L.oy + d.y * L.dh - meta.cam.y,
      w: d.w * L.dw,
      h: d.h * L.dh,
    });
  }
  tracker.update(dets, performance.now());
}

// ---------------------------------------------------------------- camera
async function startCamera() {
  if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showIntroError('The camera needs a secure (https) page and a recent browser.');
    return;
  }
  ui.start.classList.add('dim');
  setIntroStatus('Starting the camera… allow access if the browser asks');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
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
  if (!state.detReady) toast(state.detError ? 'Detection model failed to load' : 'Loading the model…', 2500);
  keepScreenOn();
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
  // the part of the box that is actually inside the camera frame, in video pixels
  const x0 = Math.max(0, (b.x - L.ox) / L.s);
  const y0 = Math.max(0, (b.y - L.oy) / L.s);
  const x1 = Math.min(L.vw, (b.x + b.w - L.ox) / L.s);
  const y1 = Math.min(L.vh, (b.y + b.h - L.oy) / L.s);
  if (x1 - x0 < 6 || y1 - y0 < 6) return false;

  const world = {
    x: L.ox + x0 * L.s - state.cam.x,
    y: L.oy + y0 * L.s - state.cam.y,
    w: (x1 - x0) * L.s,
    h: (y1 - y0) * L.s,
  };
  const scale = Math.min(1, 512 / Math.max(world.w * ratio, world.h * ratio));
  const crop = document.createElement('canvas');
  crop.width = Math.max(2, Math.round(world.w * ratio * scale));
  crop.height = Math.max(2, Math.round(world.h * ratio * scale));
  crop.getContext('2d').drawImage(video, x0, y0, x1 - x0, y1 - y0, 0, 0, crop.width, crop.height);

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

function freezeAll() {
  const now = performance.now();
  let n = 0;
  for (const t of tracker.visible()) if (t.alpha > 0.5 && freeze(t, now)) n++;
  flashUntil = now + 120;
  if (!n) toast(state.detReady ? 'Nothing in view yet' : 'The model is still loading', 1400);
}

function autoFreeze(now) {
  if (!state.auto || now - state.lastAutoFreeze < AUTO_GAP) return;
  for (const t of tracker.visible()) {
    if (t.alpha < 0.9 || t.misses > 0 || now - t.born < 700 || now - t.lastFreeze < AUTO_EVERY) continue;
    const d = t.display;
    // a parked car is frozen once; something that walks away gets frozen again
    if (t.freezeBox) {
      const f = t.freezeBox;
      const moved = Math.hypot(d.x + d.w / 2 - (f.x + f.w / 2), d.y + d.h / 2 - (f.y + f.h / 2));
      if (moved < 0.6 * Math.max(d.w, d.h)) continue;
    }
    const s = toScreen(d);
    if (s.x < 0 || s.y < 0 || s.x + s.w > W || s.y + s.h > H) continue; // only whole objects
    if (freeze(t, now)) { state.lastAutoFreeze = now; return; }
  }
}

function clearCards() {
  for (const c of state.cards) renderer.deleteTexture(c.tex);
  state.cards = [];
}

// tap a box to freeze just that object
$('stage').addEventListener('pointerdown', (e) => {
  if (!state.running) return;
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
      state.cam.x += m.dx * L.dw;
      state.cam.y += m.dy * L.dh;
    }
    renderer.uploadVideo(video);
  }

  maybeDetect(now);
  tracker.step(dt, now);
  autoFreeze(now);

  const L = cover();
  const live = tracker.visible();
  const boxes = live.filter((t) => t.alpha > 0.5).map((t) => {
    const b = toScreen(t.display);
    return [b.x / W, b.y / H, (b.x + b.w) / W, (b.y + b.h) / H];
  });

  const cards = [];
  for (const c of state.cards) {
    const b = toScreen(c.world);
    if (b.x > W || b.y > H || b.x + b.w < 0 || b.y + b.h < 0) continue;
    const age = now - c.born;
    cards.push({
      tex: c.tex,
      rect: [b.x / W, b.y / H, (b.x + b.w) / W, (b.y + b.h) / H],
      sizePx: [b.w * ratio, b.h * ratio],
      color: c.color,
      alpha: Math.min(1, 0.4 + age / 200),
      flash: Math.max(0, 1 - age / 260) * 0.85,
    });
  }

  renderer.render({
    mode: state.effect,
    cover: [W / L.dw, H / L.dh, -L.ox / L.dw, -L.oy / L.dh],
    boxes,
    cards,
    trailAmount: TRAIL_AMOUNT,
    time: now / 1000,
    pixelRatio: ratio,
  });
  drawOverlay(now, live);

  if (recorder) composite(recorder.ctx, recorder.canvas);
  if (photoRequested) { photoRequested = false; savePhoto(); flashUntil = now + 90; }
  updateStats(now, live.length);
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
  for (const c of state.cards) {
    if (!byId.has(c.id)) byId.set(c.id, []);
    byId.get(c.id).push(c);
  }
  octx.setLineDash([3, 4]);
  octx.lineWidth = 1;
  for (const list of byId.values()) {
    if (list.length < 2) continue;
    octx.globalAlpha = 0.7;
    octx.strokeStyle = list[0].color;
    octx.beginPath();
    list.forEach((c, i) => {
      const b = toScreen(c.world);
      const cx = b.x + b.w / 2, cy = b.y + b.h / 2;
      if (i) octx.lineTo(cx, cy); else octx.moveTo(cx, cy);
    });
    octx.stroke();
  }
  octx.setLineDash([]);

  // frozen cards: small tag on top
  for (const c of state.cards) {
    const b = toScreen(c.world);
    if (b.x > W || b.y > H || b.x + b.w < 0 || b.y + b.h < 0) continue;
    tag(`${c.label} #${c.id}`, b.x, b.y, c.color, 0.9);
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
  const det = state.detReady
    ? `${state.delegate} · ${stats.detFps.toFixed(0)} det/s · ${stats.detMs.toFixed(0)} ms`
    : (state.detError ? 'model failed' : 'loading model…');
  ui.stats.textContent = `${det}\n${stats.fps.toFixed(0)} fps · ${nLive} live · ${state.cards.length} frozen`;
  checkDelegate();
}

// ---------------------------------------------------------------- photo & video
function composite(ctx, canvas) {
  ctx.drawImage(glCanvas, 0, 0, canvas.width, canvas.height);
  ctx.drawImage(overlay, 0, 0, canvas.width, canvas.height);
}

let photoRequested = false;
function savePhoto() {
  // runs right after a render, while the WebGL picture is still there to copy
  const c = document.createElement('canvas');
  c.width = glCanvas.width;
  c.height = glCanvas.height;
  composite(c.getContext('2d'), c);
  c.toBlob((blob) => blob && saveFile(blob, `walk-${stamp()}.png`), 'image/png');
}

let recorder = null;
let recTimer = null;
function toggleRecording() {
  if (recorder) { recorder.rec.stop(); return; }
  if (typeof MediaRecorder === 'undefined') { toast('This browser cannot record video', 2000); return; }
  const canvas = document.createElement('canvas');
  canvas.width = glCanvas.width;
  canvas.height = glCanvas.height;
  const ctx = canvas.getContext('2d');
  composite(ctx, canvas);
  const mime = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm']
    .find((t) => MediaRecorder.isTypeSupported(t));
  let rec;
  try {
    rec = new MediaRecorder(canvas.captureStream(30), mime ? { mimeType: mime, videoBitsPerSecond: 8e6 } : undefined);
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
  recorder = { rec, canvas, ctx, started: performance.now() };
  ui.rec.classList.add('recording');
  const tick = () => {
    if (!recorder) return;
    const s = Math.floor((performance.now() - recorder.started) / 1000);
    ui.recLabel.textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  };
  tick();
  recTimer = setInterval(tick, 500);
}

async function saveFile(blob, name) {
  // on phones the share sheet lets you put it straight into Photos
  const file = new File([blob], name, { type: blob.type });
  const phone = window.matchMedia('(pointer: coarse)').matches;
  if (phone && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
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
ui.freeze.addEventListener('click', freezeAll);
ui.clear.addEventListener('click', () => { clearCards(); toast('Cleared', 900); });
ui.photo.addEventListener('click', () => { photoRequested = true; });
ui.rec.addEventListener('click', toggleRecording);
ui.effect.textContent = state.effect;
ui.effect.addEventListener('click', () => {
  state.effect = EFFECTS[(EFFECTS.indexOf(state.effect) + 1) % EFFECTS.length];
  ui.effect.textContent = state.effect;
});
ui.auto.addEventListener('click', () => {
  state.auto = !state.auto;
  ui.auto.classList.toggle('on', state.auto);
  toast(state.auto ? 'Auto-freeze on' : 'Auto-freeze off', 1000);
});
ui.filters.querySelectorAll('[data-filter]').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.filter = btn.dataset.filter;
    ui.filters.querySelectorAll('[data-filter]').forEach((b) => b.classList.toggle('on', b === btn));
    tracker.clear();
  });
});

// handy for debugging from the console
window.__walk = { state, tracker, stats };
