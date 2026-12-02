// vision — the page side of the object detector (used by vision/ and vision/walk/).
// Runs detector-worker.js, sends it frames, and moves the network from the GPU to the
// CPU when the GPU version fails or makes the page stutter.
//
//   const detector = new Detector({ onReady, onError });
//   detector.start();                       // or start(true) for CPU only
//   const res = await detector.detect(video, video.videoWidth, video.videoHeight);
//   // res: null (not ready / busy) or {ms, detections:[{label, score, x, y, w, h}]}, boxes 0..1

const SLOW_FPS = 24;        // the page draws slower than this…
const SLOW_MS = 60;         // …while one detection takes longer than this…
const SLOW_CHECKS = 4;      // …in this many checks in a row → move to the CPU

export class Detector {
  constructor({ scoreThreshold = 0.35, maxResults = 16, onReady, onError, onSwitch } = {}) {
    this.options = { scoreThreshold, maxResults };
    this.onReady = onReady;
    this.onError = onError;
    this.onSwitch = onSwitch;
    this.worker = null;
    this.waiting = new Map();
    this.seq = 0;
    this.slowChecks = 0;
    this.keepGpu = false;
    this.reset();
  }

  reset() {
    this.ready = false;
    this.busy = false;
    this.delegate = '';
    this.failed = null;
    this.ms = 0;           // smoothed time of one detection
  }

  start(cpuOnly = false) {
    if (this.worker) this.worker.terminate();
    for (const resolve of this.waiting.values()) resolve(null);
    this.waiting.clear();
    this.reset();
    const worker = new Worker(new URL('./detector-worker.js', import.meta.url), { type: 'module' });
    this.worker = worker;
    worker.onmessage = (e) => { if (worker === this.worker) this.handle(e.data); };
    worker.onerror = (e) => {
      if (worker !== this.worker) return;
      this.failed = e.message || 'The detector could not start';
      console.error('[vision] detector worker', e);
      if (this.onError) this.onError(this.failed);
    };
    worker.postMessage({ type: 'init', ...this.options, cpuOnly });
  }

  handle(msg) {
    if (msg.type === 'ready') {
      this.ready = true;
      this.delegate = msg.delegate;
      if (this.onReady) this.onReady(msg.delegate);
    } else if (msg.type === 'error' && msg.delegate === 'GPU') {
      console.warn('[vision] GPU detector failed, using the CPU:', msg.message);
      this.start(true);
    } else if (msg.type === 'error') {
      this.failed = msg.message;
      console.error('[vision] detector:', msg.message);
      if (this.onError) this.onError(msg.message);
    } else if (msg.type === 'result') {
      this.busy = false;
      this.ms = this.ms ? this.ms * 0.8 + msg.ms * 0.2 : msg.ms;
      const resolve = this.waiting.get(msg.id);
      this.waiting.delete(msg.id);
      if (resolve) resolve({ ms: msg.ms, detections: msg.detections });
    }
  }

  // source: a video, canvas, image or bitmap; sw × sh its size in pixels.
  // The frame is shrunk to maxSide before it goes to the worker (the network looks at 320 px anyway).
  async detect(source, sw, sh, maxSide = 512) {
    if (!this.ready || this.busy || !sw || !sh) return null;
    this.busy = true;
    const worker = this.worker;
    const k = Math.min(1, maxSide / Math.max(sw, sh));
    let bitmap;
    try {
      bitmap = await createImageBitmap(source, {
        resizeWidth: Math.max(1, Math.round(sw * k)),
        resizeHeight: Math.max(1, Math.round(sh * k)),
        resizeQuality: 'low',
      });
    } catch {
      try { bitmap = await createImageBitmap(source); } catch { if (worker === this.worker) this.busy = false; return null; }
    }
    if (worker !== this.worker) { bitmap.close(); return null; } // switched to the CPU meanwhile
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      worker.postMessage({ type: 'frame', id, bitmap, ts: performance.now() }, [bitmap]);
    });
  }

  // Call about twice a second with the page's frame rate. On some phones the GPU is busy with
  // the network for so long that the picture stutters; the CPU version finds objects a bit
  // less often but leaves the GPU to the drawing. Returns true when it switched.
  checkSpeed(fps) {
    if (this.delegate !== 'GPU' || this.keepGpu) return false;
    this.slowChecks = fps < SLOW_FPS && this.ms > SLOW_MS ? this.slowChecks + 1 : 0;
    if (this.slowChecks < SLOW_CHECKS) return false;
    this.slowChecks = 0;
    this.start(true);
    if (this.onSwitch) this.onSwitch('CPU');
    return true;
  }
}

// ?cpu runs the network on the CPU from the start, ?gpu never leaves the GPU
export function detectorFromUrl(opts) {
  const params = new URLSearchParams(location.search);
  const detector = new Detector(opts);
  detector.keepGpu = params.has('gpu');
  detector.start(params.has('cpu'));
  return detector;
}
