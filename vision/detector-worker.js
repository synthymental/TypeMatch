// vision — object detector running in its own thread (module worker), so the page
// keeps drawing and stays responsive while the network loads and thinks.
// MediaPipe Tasks Vision ObjectDetector (EfficientDet-Lite0, 80 COCO classes).
// Used by vision/ and vision/walk/ through detector.js.
//
// main → worker: {type:'init', scoreThreshold, maxResults, cpuOnly}
//                {type:'frame', id, bitmap, ts}       (bitmap is transferred)
// worker → main: {type:'ready', delegate} | {type:'error', message, delegate}
//                {type:'result', id, ms, detections:[{label, score, x, y, w, h}]}
//                (boxes normalized 0..1 to the frame)
//
// One detector per worker: MediaPipe loads its wasm loader once per thread, so a second
// detector (say, CPU after GPU failed) cannot be created here. detector.js starts a fresh
// worker with cpuOnly instead.

const MP_VERSION = '1.2.3';
const MP_BASE = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MP_VERSION}`;
const MODEL_BASE = 'https://storage.googleapis.com/mediapipe-models/object_detector/efficientdet_lite0';
// float16 runs well on the GPU, int8 is the fast one on the CPU
const MODELS = {
  GPU: `${MODEL_BASE}/float16/1/efficientdet_lite0.tflite`,
  CPU: `${MODEL_BASE}/int8/1/efficientdet_lite0.tflite`,
};

let detector = null;
let lastTs = 0;

async function init({ scoreThreshold = 0.35, maxResults = 16, cpuOnly = false } = {}) {
  const { FilesetResolver, ObjectDetector } = await import(`${MP_BASE}/vision_bundle.mjs`);
  // true = ES-module build of the wasm loader (a module worker cannot importScripts)
  const fileset = await FilesetResolver.forVisionTasks(`${MP_BASE}/wasm`, true);

  const delegate = cpuOnly ? 'CPU' : 'GPU';
  const d = await ObjectDetector.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: MODELS[delegate], delegate },
    runningMode: 'VIDEO',
    scoreThreshold,
    maxResults,
  });
  // warm-up run: a GPU delegate can initialise fine and still fail on the first frame
  const probe = new OffscreenCanvas(64, 64);
  probe.getContext('2d').fillRect(0, 0, 64, 64);
  d.detectForVideo(probe, nextTs(performance.now()));
  detector = d;
  return delegate;
}

// VIDEO mode needs strictly increasing timestamps
function nextTs(ts) {
  lastTs = Math.max(ts, lastTs + 1);
  return lastTs;
}

function detect({ id, bitmap, ts }) {
  const w = bitmap.width;
  const h = bitmap.height;
  const t0 = performance.now();
  let detections = [];
  try {
    const result = detector.detectForVideo(bitmap, nextTs(ts));
    detections = result.detections.map((d) => {
      const c = d.categories[0] || {};
      const b = d.boundingBox;
      return {
        label: c.categoryName || c.displayName || 'object',
        score: c.score || 0,
        x: b.originX / w,
        y: b.originY / h,
        w: b.width / w,
        h: b.height / h,
      };
    });
  } catch (err) {
    console.warn('[vision] detect failed', err);
  } finally {
    bitmap.close();
  }
  self.postMessage({ type: 'result', id, ms: performance.now() - t0, detections });
}

self.onmessage = async (e) => {
  const msg = e.data;
  if (msg.type === 'init') {
    try {
      const delegate = await init(msg);
      self.postMessage({ type: 'ready', delegate });
    } catch (err) {
      console.warn('[vision] detector init failed', err);
      self.postMessage({ type: 'error', message: String((err && err.message) || err), delegate: msg.cpuOnly ? 'CPU' : 'GPU' });
    }
  } else if (msg.type === 'frame') {
    if (!detector) { msg.bitmap.close(); self.postMessage({ type: 'result', id: msg.id, ms: 0, detections: [] }); return; }
    detect(msg);
  }
};
