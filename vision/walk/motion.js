// walk — how far the picture moved since the previous camera frame.
// The frame is shrunk to ~96 px, turned grey, and compared with the previous one at
// many small shifts (coarse, then fine with sub-pixel refinement). The best shift is
// the camera motion; frozen objects are moved by it so they stay "where they were"
// in the world while the phone pans. Costs about a millisecond per frame.

function grayBlur(data, W, H, out, tmp) {
  for (let i = 0, p = 0; i < W * H; i++, p += 4) {
    tmp[i] = 0.299 * data[p] + 0.587 * data[p + 1] + 0.114 * data[p + 2];
  }
  // 3×3 box blur (separable), removes the aliasing of the tiny downscale
  for (let y = 0; y < H; y++) {
    const r = y * W;
    for (let x = 0; x < W; x++) {
      const a = tmp[r + Math.max(0, x - 1)];
      const c = tmp[r + Math.min(W - 1, x + 1)];
      out[r + x] = (a + tmp[r + x] + c) / 3;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      const a = out[Math.max(0, y - 1) * W + x];
      const c = out[Math.min(H - 1, y + 1) * W + x];
      tmp[y * W + x] = (a + out[y * W + x] + c) / 3;
    }
  }
  // zero mean, so auto-exposure changes do not look like motion
  let mean = 0;
  for (let i = 0; i < W * H; i++) mean += tmp[i];
  mean /= W * H;
  let varSum = 0;
  for (let i = 0; i < W * H; i++) { const v = tmp[i] - mean; out[i] = v; varSum += v * v; }
  return Math.sqrt(varSum / (W * H));
}

function half(src, W, H) {
  const w = W >> 1, h = H >> 1;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = 2 * y * W + 2 * x;
      out[y * w + x] = (src[i] + src[i + 1] + src[i + W] + src[i + W + 1]) * 0.25;
    }
  }
  return out;
}

// mean |cur(x,y) − prev(x−u, y−v)| over a fixed inner window, for every shift around (cu, cv)
function search(cur, prev, W, H, R, cu, cv) {
  const B = R + Math.max(Math.abs(cu), Math.abs(cv)) + 1;
  const x0 = B, x1 = W - B, y0 = B, y1 = H - B;
  if (x1 - x0 < 8 || y1 - y0 < 8) return null;
  const n = 2 * R + 1;
  const sad = new Float32Array(n * n);
  let best = Infinity, bu = 0, bv = 0;
  for (let j = 0; j < n; j++) {
    const v = cv + j - R;
    for (let i = 0; i < n; i++) {
      const u = cu + i - R;
      let s = 0;
      for (let y = y0; y < y1; y++) {
        const rc = y * W;
        const rp = (y - v) * W - u;
        for (let x = x0; x < x1; x++) {
          const d = cur[rc + x] - prev[rp + x];
          s += d < 0 ? -d : d;
        }
      }
      s /= (x1 - x0) * (y1 - y0);
      sad[j * n + i] = s;
      if (s < best) { best = s; bu = i; bv = j; }
    }
  }
  return { sad, n, best, bi: bu, bj: bv, u: cu + bu - R, v: cv + bv - R };
}

function subpixel(a, b, c) {
  const den = a - 2 * b + c;
  if (den <= 1e-6) return 0;
  return Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den)));
}

export class MotionEstimator {
  constructor(width = 96) {
    this.W = width;
    this.canvas = document.createElement('canvas');
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    this.prev = null;
    this.prevHalf = null;
  }

  reset() {
    this.prev = null;
    this.prevHalf = null;
  }

  // → {dx, dy, ok}: shift of the picture as a fraction of the frame width / height
  update(source, sw, sh) {
    if (!sw || !sh) return { dx: 0, dy: 0, ok: false };
    const W = this.W & ~1;
    const H = Math.max(16, Math.round((W * sh) / sw)) & ~1;
    if (this.canvas.width !== W || this.canvas.height !== H) {
      this.canvas.width = W;
      this.canvas.height = H;
      this.tmp = new Float32Array(W * H);
      this.reset();
    }
    this.ctx.drawImage(source, 0, 0, W, H);
    const data = this.ctx.getImageData(0, 0, W, H).data;
    const cur = new Float32Array(W * H);
    const contrast = grayBlur(data, W, H, cur, this.tmp);
    const curHalf = half(cur, W, H);

    const prev = this.prev;
    const prevHalf = this.prevHalf;
    this.prev = cur;
    this.prevHalf = curHalf;
    if (!prev) return { dx: 0, dy: 0, ok: false };
    if (contrast < 4) return { dx: 0, dy: 0, ok: false }; // blank wall / covered lens

    // coarse: half size, ±6 px (= ±12 px at full size, ~12% of the frame per frame)
    const c = search(curHalf, prevHalf, W >> 1, H >> 1, 6, 0, 0);
    if (!c) return { dx: 0, dy: 0, ok: false };
    // fine: full size, ±2 px around the doubled coarse result
    const f = search(cur, prev, W, H, 2, c.u * 2, c.v * 2);
    if (!f) return { dx: 0, dy: 0, ok: false };

    // the best match must stand out from the rest, otherwise the shift is a guess
    let mean = 0;
    for (let i = 0; i < c.sad.length; i++) mean += c.sad[i];
    mean /= c.sad.length;
    if (c.best > 0.8 * mean) return { dx: 0, dy: 0, ok: false };

    let u = f.u, v = f.v;
    const { sad, n, bi, bj } = f;
    if (bi > 0 && bi < n - 1) u += subpixel(sad[bj * n + bi - 1], sad[bj * n + bi], sad[bj * n + bi + 1]);
    if (bj > 0 && bj < n - 1) v += subpixel(sad[(bj - 1) * n + bi], sad[bj * n + bi], sad[(bj + 1) * n + bi]);
    return { dx: u / W, dy: v / H, ok: true };
  }
}
