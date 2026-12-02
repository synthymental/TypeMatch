// flex it — a dynamic grid driven by Perlin noise.
// Rows and the cells inside each row (or columns, in "Columns" direction) change their size
// with noise over time. The content of every cell — a letter, a slice of a text poster or a
// slice of an uploaded image — is stretched to the cell's current size.
// p5.js global mode; drawing goes through the native canvas context for speed.

const FORMATS = {
  '1:1': [1080, 1080],
  '4:5': [1080, 1350],
  '9:16': [1080, 1920],
  '16:9': [1920, 1080],
};

// Fonts for the text modes: weight for single letters and for the poster
const FONTS = {
  inter: { family: 'Inter', letter: 500, poster: 800 },
  grotesk: { family: 'Space Grotesk', letter: 500, poster: 700 },
  mono: { family: 'Space Mono', letter: 400, poster: 700 },
  serif: { family: 'Playfair Display', letter: 500, poster: 800 },
  condensed: { family: 'Bebas Neue', letter: 400, poster: 400 },
};

const S = {
  source: 'text',      // 'text' | 'image' | 'camera'
  text: 'FLEX IT',
  font: 'inter',       // key of FONTS
  mirror: true,        // camera: mirror like a selfie
  layout: 'letters',   // 'letters' | 'poster'
  order: 'sequence',   // 'sequence' | 'random'
  rows: 12,
  cols: 10,
  flex: 60,            // 0..100 — how much sizes differ
  speed: 30,           // 0..100
  chaos: 35,           // 0..100 — how independent neighbouring cells are
  direction: 'rows',   // 'rows' | 'columns'
  style: 'keys',       // 'keys' | 'flat'
  letterSize: 35,      // % of the cell height
  gap: 4,
  radius: 12,
  bg: '#c8c8c8',
  cell: '#f3f3f3',
  ink: '#555555',
  format: '1:1',
  playing: true,
};

let cnv;
let t = 0;
let seed = 1;
let userImg = null;               // p5.Image from upload / drop / paste
const glyphCache = new Map();     // char -> canvas with a tightly cropped glyph in ink colour
let glyphKey = '';
let posterCanvas = null;          // text rendered as a poster (source for slicing)
let posterKey = '';
let fontsReady = false;
let baseCellAspect = 1;           // width/height of a cell in an even (unflexed) grid
let recorder = null;
let recordTimer = null;
let camVideo = null;              // <video> with the camera stream
let camCanvas = null;             // current camera frame (mirrored if needed) — source for slicing
let camError = false;

// ---------------------------------------------------------------- p5 lifecycle

function setup() {
  const [w, h] = FORMATS[S.format];
  pixelDensity(1);
  cnv = createCanvas(w, h);
  cnv.parent('canvasContainer');
  frameRate(60);
  noiseDetail(3, 0.5);
  noiseSeed(seed);

  bindUI();

  if (document.fonts && document.fonts.load) {
    Promise.all([
      document.fonts.load('500 200px Inter'),
      document.fonts.load('800 200px Inter'),
    ]).then(() => { fontsReady = true; glyphKey = ''; posterKey = ''; })
      .catch(() => { fontsReady = true; });
  } else {
    fontsReady = true;
  }
}

function draw() {
  if (S.playing) t += (S.speed / 100) * 0.035 * Math.min(deltaTime / 16.67, 4);

  const ctx = drawingContext;
  ctx.fillStyle = S.bg;
  ctx.fillRect(0, 0, width, height);

  const mode = contentMode();
  const src = mode === 'slices' ? sliceSource() : null;
  if (mode === 'letters') ensureGlyphs();
  baseCellAspect = (width / S.cols) / (height / S.rows);

  const byRows = S.direction === 'rows';
  const outerN = byRows ? S.rows : S.cols;
  const innerN = byRows ? S.cols : S.rows;
  const outerLen = byRows ? height : width;
  const innerLen = byRows ? width : height;
  // Chaos: small noise step = neighbours move together (waves), big step = every cell on its own.
  const step = lerp(0.04, 1.1, Math.pow(S.chaos / 100, 1.5));

  const outer = flexSizes(outerN, step, 913.7);
  const keyShades = mode === 'letters' && S.style === 'keys' ? shadesFor(S.cell) : null;

  let o = 0;
  for (let i = 0; i < outerN; i++) {
    const os = outer[i] * outerLen;
    const inner = flexSizes(innerN, step, 37.1 + i * step * 1.7);
    let p = 0;
    for (let j = 0; j < innerN; j++) {
      const is = inner[j] * innerLen;
      const r = byRows ? i : j;
      const c = byRows ? j : i;
      const x = byRows ? p : o;
      const y = byRows ? o : p;
      const w = byRows ? is : os;
      const h = byRows ? os : is;
      if (mode === 'letters') drawLetterCell(ctx, x, y, w, h, r, c, keyShades);
      else drawSliceCell(ctx, src, x, y, w, h, r, c);
      p += is;
    }
    o += os;
  }
}

// ---------------------------------------------------------------- grid

// n sizes that sum to 1; each comes from Perlin noise, pushed apart by the Flex amount.
function flexSizes(n, step, lane) {
  const amount = (S.flex / 100) * 9;
  const out = new Array(n);
  let sum = 0;
  for (let k = 0; k < n; k++) {
    const v = Math.exp(amount * (noise(k * step + 11.3, lane, t) - 0.5));
    out[k] = v;
    sum += v;
  }
  for (let k = 0; k < n; k++) out[k] /= sum;
  return out;
}

function contentMode() {
  if (S.source === 'text' && S.layout === 'letters') return 'letters';
  return 'slices';
}

// ---------------------------------------------------------------- letters

// Characters of the text (cached until the text changes) and the same list without spaces.
let charsKey = null, charsList = [' '], charsPool = [' '];
function chars() {
  if (charsKey !== S.text) {
    charsKey = S.text;
    const all = Array.from(S.text.replace(/\r?\n/g, ' '));
    charsList = all.length ? all : [' '];
    const pool = charsList.filter((ch) => ch.trim() !== '');
    charsPool = pool.length ? pool : charsList;
  }
  return charsList;
}

function charFor(r, c) {
  const list = chars();
  if (S.order === 'random') {
    return charsPool[hash(r, c, seed) % charsPool.length];
  }
  return list[(r * S.cols + c) % list.length];
}

function hash(a, b, s) {
  let h = (a * 374761393 + b * 668265263 + s * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return (h ^ (h >>> 16)) >>> 0;
}

// CSS font string for the chosen font: kind = 'letter' | 'poster'
function fontCss(kind, size) {
  const f = FONTS[S.font] || FONTS.inter;
  return `${f[kind]} ${size}px "${f.family}", Inter, Arial, sans-serif`;
}

// Load the chosen font, then rebuild letters / poster with it
function loadChosenFont() {
  if (!document.fonts || !document.fonts.load) return;
  Promise.all([document.fonts.load(fontCss('letter', 200)), document.fonts.load(fontCss('poster', 200))])
    .then(() => { glyphKey = ''; posterKey = ''; })
    .catch(() => {});
}

function ensureGlyphs() {
  const key = S.text + '|' + S.ink + '|' + S.font + '|' + fontsReady;
  if (key === glyphKey) return;
  glyphKey = key;
  glyphCache.clear();
  for (const ch of new Set(chars())) glyphCache.set(ch, makeGlyph(ch));
}

function makeGlyph(ch) {
  if (ch.trim() === '') return null;
  const size = 220;
  const font = fontCss('letter', size);
  const c = document.createElement('canvas');
  let g = c.getContext('2d');
  g.font = font;
  const m = g.measureText(ch);
  const left = Math.ceil(m.actualBoundingBoxLeft || 0);
  const right = Math.ceil(m.actualBoundingBoxRight || m.width);
  const asc = Math.ceil(m.actualBoundingBoxAscent || size * 0.75);
  const desc = Math.ceil(m.actualBoundingBoxDescent || 0);
  c.width = Math.max(1, left + right + 4);
  c.height = Math.max(1, asc + desc + 4);
  g = c.getContext('2d');
  g.font = font;
  g.fillStyle = S.ink;
  g.textBaseline = 'alphabetic';
  g.fillText(ch, left + 2, asc + 2);
  return c;
}

function drawLetterCell(ctx, x, y, w, h, r, c, shades) {
  const gap = S.gap;
  const x0 = x + gap / 2, y0 = y + gap / 2;
  const w0 = w - gap, h0 = h - gap;
  if (w0 < 1 || h0 < 1) return;
  const rad = Math.max(0, Math.min(S.radius, w0 / 2, h0 / 2));

  // face = the area the letter sits on
  let fx = x0, fy = y0, fw = w0, fh = h0;
  if (shades) {
    const edge = Math.min(7, h0 * 0.14);
    ctx.fillStyle = shades.outline;
    roundRect(ctx, x0, y0, w0, h0, rad);
    ctx.fill();
    if (w0 > 3 && h0 > 3) {
      ctx.fillStyle = shades.side;
      roundRect(ctx, x0 + 1, y0 + 1, w0 - 2, h0 - 2, Math.max(0, rad - 1));
      ctx.fill();
      fx = x0 + 1.5; fy = y0 + 1.5; fw = w0 - 3; fh = Math.max(1, h0 - 3 - edge);
      ctx.fillStyle = S.cell;
      roundRect(ctx, fx, fy, fw, fh, Math.max(0, rad - 1.5));
      ctx.fill();
    }
  } else {
    ctx.fillStyle = S.cell;
    roundRect(ctx, x0, y0, w0, h0, rad);
    ctx.fill();
  }

  const glyph = glyphCache.get(charFor(r, c));
  if (!glyph) return;
  // Letter height follows the cell; its width keeps the glyph's own proportions and is
  // stretched only as much as this cell is wider/narrower than an even grid cell.
  const k = S.letterSize / 100;
  const bh = fh * k;
  const stretch = (fw / fh) / baseCellAspect;
  const bw = Math.min(fw * 0.92, (glyph.width / glyph.height) * bh * stretch);
  if (bw < 0.5 || bh < 0.5) return;
  ctx.drawImage(glyph, fx + (fw - bw) / 2, fy + (fh - bh) / 2, bw, bh);
}

// Darker tones of the cell colour for the "keys" look (outline + key side).
let shadeCache = { color: '', value: null };
function shadesFor(hex) {
  if (shadeCache.color === hex) return shadeCache.value;
  const rgb = hexToRgb(hex);
  const mix = (f) => `rgb(${Math.round(rgb[0] * f)},${Math.round(rgb[1] * f)},${Math.round(rgb[2] * f)})`;
  shadeCache = { color: hex, value: { outline: mix(0.55), side: mix(0.8) } };
  return shadeCache.value;
}

function hexToRgb(hex) {
  const v = parseInt(hex.replace('#', ''), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

// ---------------------------------------------------------------- slices (image / poster)

function sliceSource() {
  if (S.source === 'image' && userImg) return { el: userImg.canvas, w: userImg.width, h: userImg.height };
  if (S.source === 'camera' && camVideo && camVideo.videoWidth > 0) {
    const w = camVideo.videoWidth, h = camVideo.videoHeight;
    if (!camCanvas) camCanvas = document.createElement('canvas');
    if (camCanvas.width !== w || camCanvas.height !== h) { camCanvas.width = w; camCanvas.height = h; }
    const g = camCanvas.getContext('2d');
    if (S.mirror) g.setTransform(-1, 0, 0, 1, w, 0);
    g.drawImage(camVideo, 0, 0, w, h);
    g.setTransform(1, 0, 0, 1, 0, 0);
    return { el: camCanvas, w, h };
  }
  let text = S.text;
  if (S.source === 'image') text = 'DROP\nIMAGE';
  if (S.source === 'camera') text = camError ? 'NO\nCAMERA' : 'CAMERA';
  const poster = ensurePoster(text);
  return { el: poster, w: poster.width, h: poster.height };
}

function ensurePoster(text) {
  const key = [text, S.cell, S.ink, S.font, width, height, fontsReady].join('|');
  if (key === posterKey && posterCanvas) return posterCanvas;
  posterKey = key;
  if (!posterCanvas) posterCanvas = document.createElement('canvas');
  posterCanvas.width = width;
  posterCanvas.height = height;
  const g = posterCanvas.getContext('2d');
  g.fillStyle = S.cell;
  g.fillRect(0, 0, width, height);

  let lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (lines.length === 1 && lines[0].includes(' ')) lines = lines[0].split(/\s+/);
  if (!lines.length) return posterCanvas;

  const pad = Math.min(width, height) * 0.03;
  const lineH = (height - pad * 2) / lines.length;
  const font = fontCss('poster', 200);
  g.fillStyle = S.ink;
  g.textBaseline = 'alphabetic';
  lines.forEach((line, i) => {
    g.font = font;
    const m = g.measureText(line);
    const left = m.actualBoundingBoxLeft || 0;
    const bw = (m.actualBoundingBoxRight || m.width) + left;
    const asc = m.actualBoundingBoxAscent || 150;
    const bh = asc + (m.actualBoundingBoxDescent || 0);
    if (bw <= 0 || bh <= 0) return;
    const boxW = width - pad * 2;
    const boxH = lineH - pad * 0.6;
    g.save();
    g.translate(pad, pad + i * lineH + pad * 0.3);
    g.scale(boxW / bw, boxH / bh);
    g.fillText(line, left, asc);
    g.restore();
  });
  return posterCanvas;
}

function drawSliceCell(ctx, src, x, y, w, h, r, c) {
  const gap = S.gap;
  const x0 = x + gap / 2, y0 = y + gap / 2;
  // with no gap, overlap by half a pixel so no hairline seams show between cells
  const seam = gap === 0 ? 0.6 : 0;
  const w0 = w - gap + seam, h0 = h - gap + seam;
  if (w0 < 0.5 || h0 < 0.5) return;

  // "cover" crop of the source to the canvas proportions, cut into an even grid
  const crop = coverCrop(src.w, src.h, width, height);
  const sw = crop.w / S.cols, sh = crop.h / S.rows;
  const sx = crop.x + c * sw, sy = crop.y + r * sh;

  const rad = Math.max(0, Math.min(S.radius, w0 / 2, h0 / 2));
  if (rad > 0.5) {
    ctx.save();
    roundRect(ctx, x0, y0, w0, h0, rad);
    ctx.clip();
    ctx.drawImage(src.el, sx, sy, sw, sh, x0, y0, w0, h0);
    ctx.restore();
  } else {
    ctx.drawImage(src.el, sx, sy, sw, sh, x0, y0, w0, h0);
  }
}

function coverCrop(sw, sh, tw, th) {
  const s = Math.max(tw / sw, th / sh);
  const w = tw / s, h = th / s;
  return { x: (sw - w) / 2, y: (sh - h) / 2, w, h };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  if (ctx.roundRect) ctx.roundRect(x, y, w, h, r);
  else ctx.rect(x, y, w, h);
}

// ---------------------------------------------------------------- image input

function loadUserFile(file) {
  if (!file || !file.type || !file.type.startsWith('image/')) return;
  const url = URL.createObjectURL(file);
  loadImage(url, (img) => {
    const maxSide = 2400;
    if (img.width > maxSide || img.height > maxSide) {
      if (img.width >= img.height) img.resize(maxSide, 0);
      else img.resize(0, maxSide);
    }
    userImg = img;
    URL.revokeObjectURL(url);
    setSegmented('source', 'image');
  }, () => URL.revokeObjectURL(url));
}

// ---------------------------------------------------------------- camera

async function startCamera() {
  if (camVideo) return;
  camError = false;
  setCamStatus('Starting the camera… allow access if the browser asks');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    camError = true;
    setCamStatus('This browser cannot use the camera.', true);
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    if (S.source !== 'camera') { stream.getTracks().forEach((tr) => tr.stop()); return; } // switched away meanwhile
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.srcObject = stream;
    await v.play();
    camVideo = v;
    setCamStatus('');
  } catch (err) {
    camError = true;
    setCamStatus(cameraErrorText(err), true);
  }
}

function stopCamera() {
  if (camVideo && camVideo.srcObject) camVideo.srcObject.getTracks().forEach((tr) => tr.stop());
  camVideo = null;
}

function cameraErrorText(err) {
  const name = err && err.name;
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return 'Camera access is blocked. Allow it in the browser (camera icon in the address bar) and choose Camera again.';
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'No camera found on this device.';
  return 'The camera could not start. Close other apps that use it and try again.';
}

function setCamStatus(text, isError = false) {
  const el = document.getElementById('camStatus');
  if (!el) return;
  el.textContent = text;
  el.classList.toggle('error', isError);
  el.classList.toggle('hidden', !text);
}

// ---------------------------------------------------------------- export

function savePNG() {
  saveCanvas(cnv, 'flexit', 'png');
}

function toggleRecord() {
  const btn = document.getElementById('recordBtn');
  if (recorder) { recorder.stop(); return; }
  if (!window.MediaRecorder || !cnv.elt.captureStream) {
    alert('Video recording is not supported in this browser.');
    return;
  }
  const types = ['video/mp4;codecs=avc1.42E01E', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm'];
  const type = types.find((x) => MediaRecorder.isTypeSupported(x));
  if (!type) { alert('Video recording is not supported in this browser.'); return; }

  const chunks = [];
  const stream = cnv.elt.captureStream(60);
  recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 16000000 });
  recorder.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
  recorder.onstop = () => {
    clearInterval(recordTimer);
    stream.getTracks().forEach((tr) => tr.stop());
    const blob = new Blob(chunks, { type });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'flexit.' + (type.startsWith('video/mp4') ? 'mp4' : 'webm');
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    recorder = null;
    btn.classList.remove('recording');
    btn.textContent = 'Record video';
  };
  recorder.start(250);
  const started = Date.now();
  btn.classList.add('recording');
  const tick = () => {
    const s = Math.floor((Date.now() - started) / 1000);
    btn.textContent = `Stop ● 0:${String(s).padStart(2, '0')}`;
    if (s >= 30 && recorder) recorder.stop();   // safety limit
  };
  tick();
  recordTimer = setInterval(tick, 250);
}

// ---------------------------------------------------------------- UI

function bindUI() {
  bindSegmented('source', 'source');
  bindSegmented('layout', 'layout');
  bindSegmented('order', 'order');
  bindSegmented('direction', 'direction');
  bindSegmented('style', 'style');

  ['rows', 'cols', 'flex', 'speed', 'chaos', 'letterSize', 'gap', 'radius'].forEach((id) => {
    const el = document.getElementById(id);
    const out = document.getElementById(id + 'Val');
    const update = () => {
      S[id] = Number(el.value);
      if (out) out.textContent = el.value;
    };
    el.addEventListener('input', update);
    update();
  });

  ['bg', 'cell', 'ink'].forEach((id) => {
    const el = document.getElementById(id);
    el.addEventListener('input', () => { S[id] = el.value; });
    S[id] = el.value;
  });

  const textInput = document.getElementById('textInput');
  textInput.addEventListener('input', () => { S.text = textInput.value; });
  S.text = textInput.value;

  const fontSelect = document.getElementById('font');
  fontSelect.addEventListener('change', () => { S.font = fontSelect.value; loadChosenFont(); });
  S.font = fontSelect.value;

  const mirror = document.getElementById('camMirror');
  mirror.addEventListener('change', () => { S.mirror = mirror.checked; });
  S.mirror = mirror.checked;

  const applyFormat = () => {
    const [w, h] = FORMATS[S.format];
    if (width !== w || height !== h) resizeCanvas(w, h);
    document.getElementById('canvasContainer').style.setProperty('--ar', `${w} / ${h}`);
  };
  document.getElementById('format').addEventListener('change', (e) => {
    S.format = e.target.value;
    applyFormat();
  });
  applyFormat();

  const playBtn = document.getElementById('playBtn');
  const togglePlay = () => {
    S.playing = !S.playing;
    playBtn.textContent = S.playing ? 'Pause' : 'Play';
  };
  const shuffle = () => {
    seed = Math.floor(Math.random() * 100000);
    noiseSeed(seed);
  };
  playBtn.addEventListener('click', togglePlay);
  document.getElementById('shuffleBtn').addEventListener('click', shuffle);
  document.getElementById('saveBtn').addEventListener('click', savePNG);
  document.getElementById('recordBtn').addEventListener('click', toggleRecord);

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'textarea' || tag === 'input' || tag === 'select') return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    if (e.key === 'r' || e.key === 'R') shuffle();
  });

  document.getElementById('imageInput').addEventListener('change', (e) => {
    loadUserFile(e.target.files[0]);
    e.target.value = '';
  });

  const area = document.getElementById('canvasContainer');
  area.addEventListener('dragover', (e) => { e.preventDefault(); area.classList.add('drag-over'); });
  area.addEventListener('dragleave', () => area.classList.remove('drag-over'));
  area.addEventListener('drop', (e) => {
    e.preventDefault();
    area.classList.remove('drag-over');
    loadUserFile(e.dataTransfer.files && e.dataTransfer.files[0]);
  });
  window.addEventListener('paste', (e) => {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    for (const it of items) {
      if (it.type && it.type.startsWith('image/')) { loadUserFile(it.getAsFile()); break; }
    }
  });

  updateVisibility();
}

function bindSegmented(id, key) {
  const box = document.getElementById(id);
  box.querySelectorAll('button').forEach((b) => {
    b.addEventListener('click', () => setSegmented(id, b.dataset.value, key));
  });
}

function setSegmented(id, value, key = id) {
  const box = document.getElementById(id);
  box.querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.value === value));
  S[key] = value;
  if (key === 'source') {
    if (value === 'camera') startCamera();
    else stopCamera();
  }
  updateVisibility();
}

function updateVisibility() {
  const isText = S.source === 'text';
  const letters = isText && S.layout === 'letters';
  document.querySelectorAll('.only-text').forEach((el) => el.classList.toggle('hidden', !isText));
  document.querySelectorAll('.only-image').forEach((el) => el.classList.toggle('hidden', S.source !== 'image'));
  document.querySelectorAll('.only-camera').forEach((el) => el.classList.toggle('hidden', S.source !== 'camera'));
  document.querySelectorAll('.only-letters').forEach((el) => el.classList.toggle('hidden', !letters));
}
