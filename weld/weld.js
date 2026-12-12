// weld — draw with a welding torch on a metal plate.
// Two canvases: #plate keeps everything that stays (the metal, heat tint, cooled beads, spatter)
// and is what "Save PNG" exports; #fx is redrawn every frame (hot glowing bead, arc light, sparks).
// A bead is a row of overlapping round "dabs": each new dab covers the front of the previous one,
// so the rims that stay visible make the ripples ("stacked dimes").
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const lerp = (a, b, t) => a + (b - a) * t;
  const mix = (c1, c2, t) => [lerp(c1[0], c2[0], t), lerp(c1[1], c2[1], t), lerp(c1[2], c2[2], t)];
  const rgb = (c, a = 1) => `rgba(${c[0] | 0},${c[1] | 0},${c[2] | 0},${a})`;
  const makeCanvas = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };

  const FORMATS = { '4:5': [1080, 1350], '1:1': [1080, 1080], '9:16': [1080, 1920], '16:9': [1920, 1080], '3:4': [1500, 2000] };

  const FONTS = {
    inter: { family: 'Inter', weight: 800, lh: 1.0 },
    bebas: { family: 'Bebas Neue', weight: 400, lh: 0.95 },
    script: { family: 'Pacifico', weight: 400, lh: 1.25 },
    mono: { family: 'Space Mono', weight: 700, lh: 1.1 },
    serif: { family: 'Playfair Display', weight: 800, lh: 1.05 },
    black: { family: 'UnifrakturMaguntia', weight: 400, lh: 1.05 },
  };

  // Heat tint stops from the bead outwards (hottest first). "multiply" keeps the brushed texture.
  const RAINBOW = [
    [0.00, [110, 116, 128]], [0.30, [104, 116, 150]], [0.40, [96, 130, 205]], [0.52, [150, 110, 185]],
    [0.64, [200, 130, 76]], [0.78, [236, 196, 128]], [1.00, [255, 255, 255]],
  ];
  const MATERIALS = {
    steel: {
      plate: { base: [140, 144, 149], streaks: 0.4, blotch: 0.08, grain: 0.05 },
      bead: { base: [150, 152, 156], hi: [246, 247, 248], lo: [58, 58, 64] },
      ramp: [[170, 170, 172], [215, 190, 135], [190, 140, 95], [130, 115, 160], [110, 130, 170]], tint: 0.45,
      haz: RAINBOW, hazOp: 'multiply', hazGain: 1.0, spatter: 1,
    },
    stainless: {
      plate: { base: [188, 192, 197], streaks: 0.55, blotch: 0.04, grain: 0.04 },
      bead: { base: [168, 170, 174], hi: [252, 252, 252], lo: [60, 60, 68] },
      ramp: [[170, 170, 172], [225, 185, 100], [180, 100, 70], [120, 80, 160], [70, 110, 190]], tint: 0.45,
      haz: RAINBOW, hazOp: 'multiply', hazGain: 1.5, spatter: 0.5,
    },
    mill: {
      plate: { base: [58, 64, 72], streaks: 0.15, blotch: 0.35, grain: 0.1, scale: true },
      bead: { base: [140, 142, 146], hi: [236, 238, 240], lo: [40, 40, 46] },
      ramp: [[140, 140, 140], [180, 150, 100], [140, 95, 70], [95, 80, 120], [75, 90, 130]], tint: 0.35,
      haz: [[0, [70, 66, 70]], [0.35, [90, 100, 135]], [0.6, [160, 125, 100]], [1, [255, 255, 255]]],
      hazOp: 'multiply', hazGain: 0.8, spatter: 1,
    },
    rust: {
      plate: { base: [92, 56, 38], streaks: 0.08, blotch: 0.45, grain: 0.15, rust: true },
      bead: { base: [112, 112, 116], hi: [215, 215, 218], lo: [24, 22, 24] },
      ramp: [[125, 125, 128], [160, 135, 100], [120, 85, 70], [85, 75, 100], [70, 80, 110]], tint: 0.3,
      haz: [[0, [40, 32, 30]], [0.4, [70, 52, 46]], [0.7, [140, 110, 95]], [1, [255, 255, 255]]],
      hazOp: 'multiply', hazGain: 1.1, spatter: 1.2,
    },
    alu: {
      plate: { base: [200, 203, 206], streaks: 0.18, blotch: 0.04, grain: 0.14 },
      bead: { base: [196, 198, 202], hi: [255, 255, 255], lo: [92, 94, 100] },
      ramp: [[200, 200, 204], [205, 205, 210], [190, 190, 196], [180, 180, 186], [170, 170, 176]], tint: 0.2,
      // the arc cleans a frosty white band next to the bead, soot lies further out
      haz: [[0, [245, 245, 245]], [0.35, [240, 240, 242]], [0.5, [150, 150, 152]], [0.8, [215, 215, 215]], [1, [255, 255, 255]]],
      hazOp: 'multiply', hazGain: 0.6, spatter: 0.25,
    },
  };

  // ---------------------------------------------------------------- state
  const ui = {
    material: $('material'), format: $('format'), width: $('width'), ripple: $('ripple'),
    text: $('text'), font: $('font'), size: $('size'), speed: $('speed'),
    heat: $('heat'), sparks: $('sparks'), cool: $('cool'), spatter: $('spatter'),
  };
  const seg = { weave: 'straight', style: 'bead' };

  const plate = $('plate'), fx = $('fx'), stage = $('stage'), area = $('area');
  const pg = plate.getContext('2d'), fg = fx.getContext('2d');
  let W = 1080, H = 1350, K = 1;           // canvas size, K = scale to the 1080 px basis
  let mat = MATERIALS.steel;
  let sprites = null;                      // bead / haz / glow / spatter sprites for the material

  const torch = {
    on: false, x: 0, y: 0, carry: 0, travel: 0, r: 8, ux: 1, uy: 0,
    vx: 0, vy: 0, speed: 0, lastMove: 0, lastPuddle: 0, dwell: 0, fxX: 0, fxY: 0, auto: false, nextRidge: 0, kink: 0,
  };
  let hot = [];                            // recent dabs, still glowing: {x, y, r, t}
  let sparks = [];
  let job = null;                          // robot welding text
  let undo = [];
  let flicker = 1;

  // ---------------------------------------------------------------- plate
  function noiseCanvas(cw, ch, fn) {
    const c = makeCanvas(cw, ch), g = c.getContext('2d');
    const id = g.createImageData(cw, ch), d = id.data;
    for (let i = 0; i < cw * ch; i++) {
      const v = fn(Math.random());
      d[i * 4] = v[0]; d[i * 4 + 1] = v[1]; d[i * 4 + 2] = v[2]; d[i * 4 + 3] = v[3];
    }
    g.putImageData(id, 0, 0);
    return c;
  }
  const grey = (r) => { const v = r * 255; return [v, v, v, 255]; };

  function layer(g, src, alpha, op, smooth = true) {
    g.save();
    g.globalAlpha = alpha; g.globalCompositeOperation = op;
    g.imageSmoothingEnabled = smooth; g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, W, H);
    g.restore();
  }

  function paintPlate(g) {
    const p = mat.plate;
    g.save();
    g.globalCompositeOperation = 'source-over';
    g.fillStyle = rgb(p.base); g.fillRect(0, 0, W, H);
    // soft blotches at a few sizes
    for (const cells of [6, 18, 60]) {
      layer(g, noiseCanvas(cells, Math.ceil(cells * H / W), grey), p.blotch * (cells === 60 ? 0.5 : 1), 'overlay');
    }
    if (p.scale) {
      // mill scale: darker bluish flakes with lighter worn patches
      layer(g, noiseCanvas(40, Math.ceil(40 * H / W), (r) => [30, 36, 48, r > 0.55 ? (r - 0.55) * 400 : 0]), 0.7, 'source-over');
      layer(g, noiseCanvas(24, Math.ceil(24 * H / W), (r) => [120, 124, 128, r > 0.8 ? (r - 0.8) * 900 : 0]), 0.35, 'source-over');
    }
    if (p.rust) {
      layer(g, noiseCanvas(30, Math.ceil(30 * H / W), (r) => [178, 86, 34, r > 0.45 ? (r - 0.45) * 460 : 0]), 0.8, 'source-over');
      layer(g, noiseCanvas(90, Math.ceil(90 * H / W), (r) => [210, 120, 50, r > 0.7 ? (r - 0.7) * 800 : 0]), 0.5, 'source-over');
      layer(g, noiseCanvas(20, Math.ceil(20 * H / W), (r) => [26, 16, 12, r > 0.62 ? (r - 0.62) * 600 : 0]), 0.6, 'source-over');
    }
    // brushing: noise a few pixels wide, stretched sideways = horizontal streaks
    if (p.streaks > 0) {
      layer(g, noiseCanvas(12, Math.round(H / 1.5), grey), p.streaks * 0.6, 'overlay');
      layer(g, noiseCanvas(4, Math.round(H / 3), grey), p.streaks * 0.35, 'soft-light');
      g.globalCompositeOperation = 'overlay';
      for (let i = 0; i < 260 * p.streaks * (H / 1350); i++) {
        const y = Math.random() * H, x = Math.random() * W * 0.8 - W * 0.1, len = W * (0.15 + Math.random() * 0.7);
        g.fillStyle = Math.random() < 0.5 ? `rgba(255,255,255,${0.05 + Math.random() * 0.12})` : `rgba(0,0,0,${0.05 + Math.random() * 0.12})`;
        g.fillRect(x, y, len, Math.max(1, K * Math.random() * 1.6));
      }
    }
    // grain (full resolution noise)
    layer(g, noiseCanvas(Math.round(W / 2), Math.round(H / 2), grey), p.grain, 'overlay', false);
    // light from the top left, darker corners
    g.globalCompositeOperation = 'soft-light';
    let gr = g.createLinearGradient(0, 0, W, H);
    gr.addColorStop(0, 'rgba(255,255,255,0.55)'); gr.addColorStop(0.55, 'rgba(128,128,128,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.55)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    g.globalCompositeOperation = 'source-over';
    gr = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.35, W / 2, H / 2, Math.hypot(W, H) * 0.6);
    gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(0,0,0,0.38)');
    g.fillStyle = gr; g.fillRect(0, 0, W, H);
    g.restore();
  }

  // ---------------------------------------------------------------- sprites
  const S = 128;      // sprite size
  const GLOWS = 24;   // glow colours from white hot to dark red

  function rampColor(ramp, t) {
    const f = clamp(t, 0, 1) * (ramp.length - 1), i = Math.min(ramp.length - 2, Math.floor(f));
    return mix(ramp[i], ramp[i + 1], f - i);
  }

  // heat tint around the bead; three variants with the colour rings a bit closer / further
  function hazSprite(scale) {
    const c = makeCanvas(S, S), g = c.getContext('2d');
    const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    for (const [p, col] of mat.haz) gr.addColorStop(p >= 1 ? 1 : clamp(p * scale, 0, 0.99), rgb(col, p >= 1 ? 0 : 1));
    g.fillStyle = gr; g.fillRect(0, 0, S, S);
    return c;
  }

  function glowColor(t) { // t: 1 white hot … 0 cold
    const ramp = [[60, 6, 0], [150, 24, 0], [235, 80, 8], [255, 155, 40], [255, 225, 130], [255, 252, 235]];
    return rampColor(ramp, t);
  }
  function glowSprite(t) {
    const c = makeCanvas(S, S), g = c.getContext('2d'), col = glowColor(t);
    const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    gr.addColorStop(0, rgb(col, 1)); gr.addColorStop(0.35, rgb(col, 0.85)); gr.addColorStop(0.62, rgb(col, 0.25)); gr.addColorStop(1, rgb(col, 0));
    g.fillStyle = gr; g.fillRect(0, 0, S, S);
    return c;
  }

  let lut = [];   // bead colour by heat (0 … 1), 64 steps
  function buildSprites() {
    sprites = {
      haz: [0.82, 1, 1.18].map(hazSprite),
      glow: Array.from({ length: GLOWS }, (_, i) => glowSprite(i / (GLOWS - 1))),
    };
    lut = Array.from({ length: 64 }, (_, i) => {
      const t = i / 63;
      return mix(mat.bead.base, rampColor(mat.ramp, t), clamp(mat.tint * 1.7 * t, 0, 0.9));
    });
  }

  // ---------------------------------------------------------------- the metal model
  // The weld is a height map, not a pile of circles: every dab melts what is under the pool,
  // flows into it with a smooth union (so crossing beads fuse), and leaves a ripple arc behind
  // where the pool freezes. hm = height, tm = how hot the metal got (oxide colour),
  // nm = a fixed noise field that makes the heat colours patchy. The visible plate = bg (metal +
  // heat tint, drawn with 2D) lit with the normals of hm; only the changed rectangle is redrawn.
  const bgc = makeCanvas(1, 1), bg = bgc.getContext('2d', { willReadFrequently: true });
  let hm = new Float32Array(1), tm = new Float32Array(1), nm = new Float32Array(1);
  let dirty = null;

  function markDirty(x0, y0, x1, y1) {
    x0 = Math.max(1, Math.floor(x0)); y0 = Math.max(1, Math.floor(y0));
    x1 = Math.min(W - 2, Math.ceil(x1)); y1 = Math.min(H - 2, Math.ceil(y1));
    if (x1 < x0 || y1 < y0) return;
    if (!dirty) dirty = [x0, y0, x1, y1];
    else { dirty[0] = Math.min(dirty[0], x0); dirty[1] = Math.min(dirty[1], y0); dirty[2] = Math.max(dirty[2], x1); dirty[3] = Math.max(dirty[3], y1); }
  }

  function noiseField(cell) {
    const gw = Math.ceil(W / cell) + 2, gh = Math.ceil(H / cell) + 2;
    const g = Float32Array.from({ length: gw * gh }, Math.random);
    return (x, y) => {
      const fx = x / cell, fy = y / cell, ix = fx | 0, iy = fy | 0;
      let tx = fx - ix, ty = fy - iy;
      tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
      const a = g[iy * gw + ix], b = g[iy * gw + ix + 1], c = g[(iy + 1) * gw + ix], d = g[(iy + 1) * gw + ix + 1];
      return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
    };
  }
  function buildNoise() {
    nm = new Float32Array(W * H);
    const a = noiseField(90 * K), b = noiseField(26 * K), c = noiseField(8 * K);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) nm[y * W + x] = a(x, y) * 0.55 + b(x, y) * 0.3 + c(x, y) * 0.15;
  }
  const noiseAt = (x, y) => nm[clamp(y | 0, 0, H - 1) * W + clamp(x | 0, 0, W - 1)];

  const N1 = Array.from({ length: 256 }, Math.random);
  function noise1(t) {
    const i = Math.floor(t), f = t - i, s = f * f * (3 - 2 * f);
    return lerp(N1[i & 255], N1[(i + 1) & 255], s);
  }

  // add a dome of molten metal (radius r) at (x, y)
  function deposit(x, y, r, heat, ux, uy, ridge) {
    const hgt = r * 0.4, R2 = r * r;
    const x0 = Math.max(1, Math.floor(x - r - 1)), x1 = Math.min(W - 2, Math.ceil(x + r + 1));
    const y0 = Math.max(1, Math.floor(y - r - 1)), y1 = Math.min(H - 2, Math.ceil(y + r + 1));
    // the pool melts what is already there: old ripples and edges under it flow together
    const m2 = R2 * 0.55;
    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - y;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - x, d2 = dx * dx + dy * dy;
        if (d2 > m2) continue;
        const i = yy * W + xx, h0 = hm[i];
        if (h0 <= 0) continue;
        const avg = (hm[i - 1] + hm[i + 1] + hm[i - W] + hm[i + W]) * 0.25;
        hm[i] = h0 + (avg - h0) * 0.6;
      }
    }
    for (let yy = y0; yy <= y1; yy++) {
      const dy = yy - y;
      for (let xx = x0; xx <= x1; xx++) {
        const dx = xx - x, d2 = dx * dx + dy * dy;
        if (d2 >= R2) continue;
        const i = yy * W + xx, a = hm[i];
        const dome = hgt * Math.sqrt(1 - d2 / R2);
        // smooth union: a fillet where the new metal meets the old one
        const k = 0.6 * Math.min(a, dome);
        let nh = Math.max(a, dome);
        if (k > 0.01) { const q = Math.max(k - Math.abs(a - dome), 0) / k; nh += q * q * k * 0.25; }
        hm[i] = nh;
        const w = dome / hgt;
        tm[i] += (heat - tm[i]) * w * w;
        // the edge of the pool where it freezes: a ripple arc behind the torch
        if (ridge) {
          const rho = Math.sqrt(d2), proj = -(dx * ux + dy * uy) / (rho || 1);
          if (proj > 0) {
            const e = (rho - 0.8 * r) / (0.14 * r);
            hm[i] += Math.exp(-e * e) * Math.pow(proj, 1.5) * hgt * 0.085 * ridge;
          }
        }
      }
    }
  }

  // a spatter drop: a tiny bead of its own
  function blob(x, y, r) {
    const x0 = Math.max(1, Math.floor(x - r)), x1 = Math.min(W - 2, Math.ceil(x + r));
    const y0 = Math.max(1, Math.floor(y - r)), y1 = Math.min(H - 2, Math.ceil(y + r));
    for (let yy = y0; yy <= y1; yy++) for (let xx = x0; xx <= x1; xx++) {
      const d2 = (xx - x) ** 2 + (yy - y) ** 2;
      if (d2 >= r * r) continue;
      const i = yy * W + xx, h = r * 0.75 * Math.sqrt(1 - d2 / (r * r));
      if (h > hm[i]) { hm[i] = h; tm[i] = 0.15; }
    }
    markDirty(x - r - 4 * K, y - r - 4 * K, x + r + 4 * K, y + r + 4 * K);
  }

  // light from the top left, a little toward the viewer
  const LV = (() => { const v = [-0.5, -0.62, 0.6], l = Math.hypot(...v); return v.map((c) => c / l); })();
  const HV = (() => { const v = [LV[0], LV[1], LV[2] + 1], l = Math.hypot(...v); return v.map((c) => c / l); })();

  function render() {
    if (!dirty) return;
    const [x0, y0, x1, y1] = dirty;
    dirty = null;
    const w = x1 - x0 + 1, h = y1 - y0 + 1;
    const img = bg.getImageData(x0, y0, w, h), d = img.data;
    const sx = Math.max(1, Math.round(2 * K)), sy = Math.max(1, Math.round(3 * K));
    const hi = mat.bead.hi, inv = 1 / K;
    for (let yy = 0; yy < h; yy++) {
      const y = y0 + yy;
      for (let xx = 0; xx < w; xx++) {
        const x = x0 + xx, i = y * W + x, o = (yy * w + xx) * 4;
        const hv = hm[i];
        // contact shadow, cast toward the bottom right
        const xs = x - sx, ys = y - sy;
        const sh = xs >= 0 && ys >= 0 ? hm[ys * W + xs] - hv : 0;
        const shade = 1 - clamp(sh * 0.07 * inv, 0, 0.55);
        let r0 = d[o] * shade, g0 = d[o + 1] * shade, b0 = d[o + 2] * shade;
        if (hv > 0.02) {
          const gx = (hm[i + 1] - hm[i - 1]) * 0.5, gy = (hm[i + W] - hm[i - W]) * 0.5;
          const nl = 1 / Math.sqrt(gx * gx + gy * gy + 1);
          const nx = -gx * nl, ny = -gy * nl, nz = nl;
          const diff = Math.max(0, nx * LV[0] + ny * LV[1] + nz * LV[2]);
          const sd = Math.max(0, nx * HV[0] + ny * HV[1] + nz * HV[2]);
          const spec = Math.pow(sd, 22);
          // valleys between ripples and fused beads stay a bit darker
          const lap = hm[i - 1] + hm[i + 1] + hm[i - W] + hm[i + W] - 4 * hv;
          const ao = 1 - clamp(lap * 0.6, 0, 0.45);
          const t = clamp(tm[i] * 0.7 + (nm[i] - 0.5) * 1.5 + 0.1, 0, 1);
          const col = lut[(t * 63) | 0];
          const lit = (0.3 + 0.85 * diff) * ao;
          const a = clamp(hv * 1.6, 0, 1);
          r0 += (col[0] * lit + hi[0] * spec * 0.9 - r0) * a;
          g0 += (col[1] * lit + hi[1] * spec * 0.9 - g0) * a;
          b0 += (col[2] * lit + hi[2] * spec * 0.9 - b0) * a;
        }
        d[o] = r0; d[o + 1] = g0; d[o + 2] = b0;
      }
    }
    pg.putImageData(img, x0, y0);
  }
  function renderAll() {
    pg.globalCompositeOperation = 'source-over';
    pg.drawImage(bgc, 0, 0);
    dirty = null;
    markDirty(1, 1, W - 2, H - 2);
    render();
  }

  // ---------------------------------------------------------------- welding
  const baseR = () => (+ui.width.value / 2) * K;
  const rippleK = () => lerp(0.22, 1.1, (+ui.ripple.value - 1) / 99);   // distance between ripples / radius
  const coolTime = () => +ui.cool.value / 10;                           // seconds
  const STEP = 0.2;                                                     // dab spacing / radius

  // lay one dab: patchy heat tint on the plate, molten metal into the height map, remember it as hot
  function dab(x, y, r, heat, glow = true, ux = torch.ux, uy = torch.uy, ridge = 0) {
    const n = noiseAt(x, y);
    const hazR = r * 3.6 * (0.85 + n * 0.3);
    bg.save();
    bg.globalCompositeOperation = mat.hazOp;
    bg.globalAlpha = clamp((+ui.heat.value / 100) * mat.hazGain * STEP * 0.3 * (0.6 + heat * 0.8) * (0.25 + n * 1.5), 0, 1);
    bg.drawImage(sprites.haz[clamp((n * 3) | 0, 0, 2)], x - hazR, y - hazR, hazR * 2, hazR * 2);
    bg.restore();

    deposit(x, y, r, heat, ux, uy, ridge);
    markDirty(x - hazR - 4 * K, y - hazR - 4 * K, x + hazR + 4 * K, y + hazR + 4 * K);

    if (glow) {
      hot.push({ x, y, r, t: performance.now() });
      if (hot.length > 2500) hot.splice(0, hot.length - 2500);
    }
    torch.fxX = x; torch.fxY = y;
  }

  const weaveK = () => (seg.weave === 'straight' ? 1 : 0.55); // weaving moves the tip further: lay dabs closer

  // weave: offset across (and for loops along) the direction of travel
  function weaveOffset(travel, r) {
    if (seg.weave === 'straight') return [0, 0];
    const period = r * 2.4, ph = travel / period;
    if (seg.weave === 'zigzag') {
      const tri = 2 * Math.abs(2 * (ph - Math.floor(ph + 0.5))) - 1;
      return [0, tri * r * 1.1];
    }
    const a = ph * Math.PI * 2;
    return [Math.cos(a) * r * 0.9, Math.sin(a) * r * 1.0];
  }

  // move the torch in a straight line to (x, y), laying dabs every step.
  // A real hand drifts a little, the width breathes, and a jerk throws the bead aside (torch.kink).
  function layTo(x, y, opts) {
    const dx = x - torch.x, dy = y - torch.y, d = Math.hypot(dx, dy);
    if (d < 1e-6) return;
    const ux = dx / d, uy = dy / d;
    const step = Math.max(0.6, opts.r * STEP * weaveK());
    let pos = torch.carry;
    while (pos <= d) {
      const px = torch.x + ux * pos, py = torch.y + uy * pos;
      const travel = torch.travel + pos;
      if (Math.random() < (opts.auto ? 0.004 : 0.002)) torch.kink += (Math.random() - 0.5) * opts.r * 0.9;
      torch.kink *= Math.exp(-step / (opts.r * 2.5));
      const wander = (noise1(travel / (opts.r * 7)) - 0.5) * opts.r * 0.4;
      const r = opts.r * (1 + (noise1(travel / (opts.r * 3) + 97) - 0.5) * 0.3) * (1 - Math.min(0.3, Math.abs(torch.kink) / opts.r * 0.3));
      const [oa, oc0] = weaveOffset(travel, opts.r);
      const oc = oc0 + wander + torch.kink;
      let ridge = 0;
      if (travel >= torch.nextRidge) {
        ridge = 0.7 + Math.random() * 0.6;
        torch.nextRidge = travel + opts.r * rippleK() * (0.8 + Math.random() * 0.4);
      }
      dab(px + ux * oa - uy * oc, py + uy * oa + ux * oc, r, opts.heat + (Math.random() - 0.5) * 0.1, opts.glow, ux, uy, ridge);
      pos += step;
    }
    torch.carry = pos - d;
    torch.travel += d;
    torch.x = x; torch.y = y; torch.ux = ux; torch.uy = uy;
  }

  // hand welding: slow = wide and hot, fast = thin and cool
  function handOpts() {
    const s = torch.speed / K;                       // px/s on the 1080 basis
    const f = clamp(1.3 - s / 1600, 0.55, 1.3) * (1 + torch.dwell * 0.35);
    const target = baseR() * f;
    torch.r = lerp(torch.r, target, 0.25);
    return { r: torch.r, heat: clamp(1 - s / 1800, 0, 1) * 0.75 + torch.dwell * 0.25, glow: true };
  }

  // ---------------------------------------------------------------- sparks
  function emitSparks(dt) {
    const amount = +ui.sparks.value / 100;
    if (amount <= 0) return;
    const n = Math.round(amount * 260 * dt * (0.4 + Math.random() * 1.2));
    for (let i = 0; i < n; i++) {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 1.7;
      const sp = (250 + Math.random() * Math.random() * 1300) * K;
      sparks.push({
        x: torch.fxX, y: torch.fxY, px: torch.fxX, py: torch.fxY,
        vx: Math.cos(a) * sp - torch.vx * 0.15, vy: Math.sin(a) * sp - torch.vy * 0.15,
        life: 0, max: 0.15 + Math.random() * Math.random() * 1.1, w: (0.6 + Math.random() * 1.4) * K,
      });
    }
    if (sparks.length > 1500) sparks.splice(0, sparks.length - 1500);
  }

  function updateSparks(dt) {
    const g = 1500 * K, spat = ui.spatter.checked ? 0.06 * mat.spatter : 0;
    for (let i = sparks.length - 1; i >= 0; i--) {
      const s = sparks[i];
      s.px = s.x; s.py = s.y;
      s.vy += g * dt; s.vx *= 1 - 0.8 * dt; s.vy *= 1 - 0.3 * dt;
      s.x += s.vx * dt; s.y += s.vy * dt;
      s.life += dt;
      if (s.life >= s.max) {
        // a drop that lands on the plate and sticks: spatter
        if (Math.random() < spat && s.x > 0 && s.y > 0 && s.x < W && s.y < H) {
          blob(s.x, s.y, (1.2 + Math.random() * 2.6) * K);
        }
        sparks.splice(i, 1);
      }
    }
  }

  // ---------------------------------------------------------------- drawing the fx layer
  function drawFx(now) {
    fg.clearRect(0, 0, W, H);
    const cool = coolTime() * 1000;
    // drop dabs that have cooled
    let first = 0;
    while (first < hot.length && now - hot[first].t > cool) first++;
    if (first) hot.splice(0, first);

    fg.save();
    fg.globalCompositeOperation = 'lighter';
    for (const h of hot) {
      const t = clamp(1 - (now - h.t) / cool, 0, 1);    // 1 just laid … 0 cold
      const temp = Math.pow(t, 1.6);
      const spr = sprites.glow[Math.round(temp * (GLOWS - 1))];
      const s = h.r * (1.25 + temp * 0.5);
      fg.globalAlpha = clamp(Math.pow(t, 0.8) * 0.9, 0, 1);
      fg.drawImage(spr, h.x - s, h.y - s, s * 2, s * 2);
    }
    fg.restore();

    // sparks: short bright streaks
    if (sparks.length) {
      fg.save();
      fg.globalCompositeOperation = 'lighter';
      fg.lineCap = 'round';
      for (const s of sparks) {
        const t = 1 - s.life / s.max;
        fg.strokeStyle = rgb(glowColor(0.45 + t * 0.55), clamp(t * 1.4, 0, 1));
        fg.lineWidth = s.w;
        fg.beginPath();
        fg.moveTo(s.px - (s.x - s.px) * 0.8, s.py - (s.y - s.py) * 0.8);
        fg.lineTo(s.x, s.y);
        fg.stroke();
      }
      fg.restore();
    }

    // the arc: a flickering blue-white light that lights up the plate around it
    if (torch.on) {
      flicker = lerp(flicker, 0.6 + Math.random() * 0.8, 0.5);
      const x = torch.fxX, y = torch.fxY, r = Math.max(torch.r, baseR());
      fg.save();
      fg.globalCompositeOperation = 'lighter';
      let R = r * 26 * flicker;
      let gr = fg.createRadialGradient(x, y, 0, x, y, R);
      gr.addColorStop(0, 'rgba(190,215,255,0.38)'); gr.addColorStop(0.25, 'rgba(120,150,220,0.12)'); gr.addColorStop(1, 'rgba(60,80,140,0)');
      fg.fillStyle = gr; fg.fillRect(x - R, y - R, R * 2, R * 2);
      R = r * 4.2 * flicker;
      gr = fg.createRadialGradient(x, y, 0, x, y, R);
      gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(235,245,255,0.9)'); gr.addColorStop(0.6, 'rgba(150,190,255,0.3)'); gr.addColorStop(1, 'rgba(120,160,255,0)');
      fg.fillStyle = gr; fg.fillRect(x - R, y - R, R * 2, R * 2);
      fg.restore();
    }
  }

  // ---------------------------------------------------------------- sound (optional)
  const sound = { on: false, ctx: null, gain: null, hum: null };
  function initSound() {
    if (sound.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = new AC();
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    // crackly noise: white noise with random pops
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (Math.random() < 0.002 ? 3 : 0.5);
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 2600; bp.Q.value = 0.6;
    const gain = ctx.createGain(); gain.gain.value = 0;
    src.connect(bp).connect(gain).connect(ctx.destination); src.start();
    const osc = ctx.createOscillator(); osc.type = 'sawtooth'; osc.frequency.value = 100;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 400;
    const hum = ctx.createGain(); hum.gain.value = 0;
    osc.connect(lp).connect(hum).connect(ctx.destination); osc.start();
    Object.assign(sound, { ctx, gain, hum });
  }
  function updateSound() {
    if (!sound.ctx) return;
    const t = sound.ctx.currentTime, on = sound.on && torch.on;
    sound.gain.gain.setTargetAtTime(on ? 0.18 * (0.3 + Math.random() * 1.4) : 0, t, on ? 0.015 : 0.05);
    sound.hum.gain.setTargetAtTime(on ? 0.025 : 0, t, 0.05);
  }

  // ---------------------------------------------------------------- undo
  function pushUndo() {
    const c = makeCanvas(W, H);
    c.getContext('2d').drawImage(bgc, 0, 0);
    undo.push({ c, hm: hm.slice(), tm: tm.slice() });
    if (undo.length > 6) undo.shift();
  }
  function doUndo() {
    if (job || torch.on) return;
    const u = undo.pop();
    if (!u || u.c.width !== W || u.c.height !== H) return;
    bg.globalCompositeOperation = 'source-over';
    bg.drawImage(u.c, 0, 0);
    hm.set(u.hm); tm.set(u.tm);
    hot = [];
    renderAll();
  }

  // ---------------------------------------------------------------- pointer
  function toCanvas(e) {
    const r = plate.getBoundingClientRect();
    return [(e.clientX - r.left) / r.width * W, (e.clientY - r.top) / r.height * H];
  }
  let pointerId = null, lastT = 0;

  stage.addEventListener('pointerdown', (e) => {
    if (job || pointerId !== null) return;
    if (sound.on) { initSound(); sound.ctx && sound.ctx.resume(); }
    pointerId = e.pointerId;
    stage.setPointerCapture(e.pointerId);
    pushUndo();
    const [x, y] = toCanvas(e);
    Object.assign(torch, { on: true, auto: false, x, y, carry: 0, travel: 0, nextRidge: 0, kink: 0, speed: 0, vx: 0, vy: 0, dwell: 0, r: baseR() * 1.1 });
    lastT = torch.lastMove = performance.now();
    dab(x, y, torch.r, 0.8);
    e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointerId || !torch.on || torch.auto) return;
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of events.length ? events : [e]) {
      const now = ev.timeStamp || performance.now();
      const [x, y] = toCanvas(ev);
      const dt = Math.max(1, now - lastT) / 1000;
      const d = Math.hypot(x - torch.x, y - torch.y);
      if (d < 0.5) continue;
      const sp = d / dt;
      // a sharp change of the hand's velocity throws the bead off its line for a moment
      const nvx = (x - torch.x) / dt, nvy = (y - torch.y) / dt;
      const jerk = Math.hypot(nvx - torch.vx, nvy - torch.vy), lim = 2200 * K;
      if (jerk > lim && torch.travel > baseR() * 2) {
        const turn = Math.sign(torch.vx * nvy - torch.vy * nvx) || (Math.random() < 0.5 ? -1 : 1);
        torch.kink -= turn * Math.min(1, (jerk - lim) / (4000 * K)) * baseR() * (0.6 + Math.random() * 0.6);
      }
      torch.speed = lerp(torch.speed, Math.min(sp, 6000 * K), 0.2);
      torch.vx = lerp(torch.vx, (x - torch.x) / dt, 0.2); torch.vy = lerp(torch.vy, (y - torch.y) / dt, 0.2);
      torch.dwell = Math.max(0, torch.dwell - d / (baseR() * 6));
      lastT = now;
      torch.lastMove = performance.now();
      layTo(x, y, handOpts());
    }
  });
  const end = (e) => {
    if (e.pointerId !== pointerId) return;
    pointerId = null;
    torch.on = false;
  };
  stage.addEventListener('pointerup', end);
  stage.addEventListener('pointercancel', end);

  // ---------------------------------------------------------------- text → paths
  // Text is drawn into a mask at half size, then turned into lines for the robot:
  // bead = centre lines (thinning), outline = the edge of the letters, fill = rows inside each letter.
  async function textPaths() {
    const f = FONTS[ui.font.value];
    const text = ui.text.value.replace(/\r/g, '');
    const lines = text.split('\n');
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) return [];
    try { await document.fonts.load(`${f.weight} 100px "${f.family}"`, text); } catch (_) { /* fall back */ }

    const A = 0.5, w = Math.round(W * A), h = Math.round(H * A);
    const c = makeCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true });
    const font = (px) => `${f.weight} ${px}px "${f.family}", sans-serif`;
    g.font = font(100);
    let maxW = 1;
    for (const l of lines) maxW = Math.max(maxW, g.measureText(l).width);
    const fit = Math.min((w * 0.84) / maxW, (h * 0.8) / (f.lh * lines.length)) * 100;
    const px = fit * (+ui.size.value / 100);
    const lh = px * f.lh;
    g.font = font(px);
    g.fillStyle = '#fff'; g.textAlign = 'center'; g.textBaseline = 'middle';
    lines.forEach((l, i) => g.fillText(l, w / 2, h / 2 + (i - (lines.length - 1) / 2) * lh));

    const d = g.getImageData(0, 0, w, h).data, m = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) m[i] = d[i * 4 + 3] > 110 ? 1 : 0;
    // keep a 1 px empty border
    for (let x = 0; x < w; x++) { m[x] = 0; m[(h - 1) * w + x] = 0; }
    for (let y = 0; y < h; y++) { m[y * w] = 0; m[y * w + w - 1] = 0; }

    let paths;
    if (seg.style === 'fill') {
      paths = fillPaths(m, w, h, baseR() * A * 1.35);
    } else {
      let s = m;
      if (seg.style === 'outline') {
        s = new Uint8Array(w * h);
        for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          if (m[i] && (!m[i - 1] || !m[i + 1] || !m[i - w] || !m[i + w])) s[i] = 1;
        }
      }
      thin(s, w, h);
      paths = trace(s, w, h);
      paths = join(prune(paths, s, w, Math.max(4, px * 0.07)));
      paths = paths.map((p) => chaikin(rdp(p, 0.7), 2));
    }
    paths = paths.filter((p) => p.length > 1).map((p) => p.map(([x, y]) => [x / A, y / A]));
    return order(paths);
  }

  // Zhang–Suen thinning, in place
  function thin(m, w, h) {
    const del = [];
    let changed = true;
    while (changed) {
      changed = false;
      for (let pass = 0; pass < 2; pass++) {
        del.length = 0;
        for (let y = 1; y < h - 1; y++) {
          for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            if (!m[i]) continue;
            const p2 = m[i - w], p3 = m[i - w + 1], p4 = m[i + 1], p5 = m[i + w + 1];
            const p6 = m[i + w], p7 = m[i + w - 1], p8 = m[i - 1], p9 = m[i - w - 1];
            const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
            if (B < 2 || B > 6) continue;
            const A = (!p2 && p3) + (!p3 && p4) + (!p4 && p5) + (!p5 && p6) + (!p6 && p7) + (!p7 && p8) + (!p8 && p9) + (!p9 && p2);
            if (A !== 1) continue;
            if (pass === 0 ? (p2 && p4 && p6) || (p4 && p6 && p8) : (p2 && p4 && p8) || (p2 && p6 && p8)) continue;
            del.push(i);
          }
        }
        for (const i of del) m[i] = 0;
        if (del.length) changed = true;
      }
    }
  }

  // neighbours of a skeleton pixel; a diagonal step is skipped when a straight step reaches it too
  function neighbours(m, w, i) {
    const x = i % w, y = (i - x) / w, out = [];
    const on = (xx, yy) => m[yy * w + xx] === 1;
    for (const [dx, dy] of [[1, 0], [0, 1], [-1, 0], [0, -1]]) if (on(x + dx, y + dy)) out.push((y + dy) * w + x + dx);
    for (const [dx, dy] of [[1, 1], [-1, 1], [-1, -1], [1, -1]]) {
      if (on(x + dx, y + dy) && !on(x + dx, y) && !on(x, y + dy)) out.push((y + dy) * w + x + dx);
    }
    return out;
  }

  function trace(m, w, h) {
    const nb = new Map(), deg = (i) => nb.get(i).length;
    for (let i = 0; i < w * h; i++) if (m[i]) nb.set(i, neighbours(m, w, i));
    const seen = new Set(), key = (a, b) => (a < b ? a * w * h + b : b * w * h + a);
    const pt = (i) => [i % w, Math.floor(i / w)];
    const paths = [];
    const walk = (start, next) => {
      const path = [pt(start), pt(next)];
      seen.add(key(start, next));
      let prev = start, cur = next;
      while (deg(cur) === 2) {
        const n = nb.get(cur).find((j) => j !== prev && !seen.has(key(cur, j)));
        if (n === undefined) break;
        seen.add(key(cur, n));
        path.push(pt(n));
        prev = cur; cur = n;
      }
      path.ends = [start, cur];
      paths.push(path);
    };
    for (const [i, list] of nb) if (list.length !== 2) for (const j of list) if (!seen.has(key(i, j))) walk(i, j);
    for (const [i, list] of nb) for (const j of list) if (!seen.has(key(i, j))) walk(i, j); // loops (O, 0, …)
    for (const [i, list] of nb) if (!list.length) { const p = [pt(i), pt(i)]; p.ends = [i, i]; paths.push(p); }
    paths.deg = deg;
    return paths;
  }

  // remove short spurs (a free end that runs into a junction) and specks
  function prune(paths, m, w, minLen) {
    const deg = paths.deg;
    return paths.filter((p) => {
      const len = p.length;
      const [a, b] = p.ends;
      const da = deg(a), db = deg(b);
      if (len < 3 && da <= 1 && db <= 1) return false;
      if (len < minLen && ((da === 1 && db >= 3) || (db === 1 && da >= 3))) return false;
      return true;
    });
  }

  // after pruning, a junction may be left with two strokes only: join them into one
  function join(paths) {
    const deg = paths.deg;
    let list = paths.slice();
    for (let guard = 0; guard < 4000; guard++) {
      const ends = new Map();
      list.forEach((p, i) => p.ends.forEach((e, k) => {
        if (p.ends[0] === p.ends[1]) return;
        if (!ends.has(e)) ends.set(e, []);
        ends.get(e).push([i, k]);
      }));
      let merged = false;
      for (const [, at] of ends) {
        if (at.length !== 2 || at[0][0] === at[1][0]) continue;
        const [[i, ki], [j, kj]] = at;
        let a = list[i], b = list[j];
        if (ki === 0) { a = a.slice().reverse(); a.ends = [list[i].ends[1], list[i].ends[0]]; }
        if (kj === 1) { b = b.slice().reverse(); b.ends = [list[j].ends[1], list[j].ends[0]]; }
        const c = a.concat(b.slice(1));
        c.ends = [a.ends[0], b.ends[1]];
        list = list.filter((_, n) => n !== i && n !== j);
        list.push(c);
        merged = true;
        break;
      }
      if (!merged) break;
    }
    list.deg = deg;
    return list;
  }

  function rdp(pts, eps) {
    if (pts.length < 3) return pts;
    const [ax, ay] = pts[0], [bx, by] = pts[pts.length - 1];
    const dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy) || 1;
    let best = 0, idx = 0;
    for (let i = 1; i < pts.length - 1; i++) {
      const dd = L > 1e-6 && (ax !== bx || ay !== by)
        ? Math.abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / L
        : Math.hypot(pts[i][0] - ax, pts[i][1] - ay);
      if (dd > best) { best = dd; idx = i; }
    }
    if (best <= eps) return [pts[0], pts[pts.length - 1]];
    return rdp(pts.slice(0, idx + 1), eps).slice(0, -1).concat(rdp(pts.slice(idx), eps));
  }

  function chaikin(pts, n) {
    const closed = pts.length > 3 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1];
    for (let k = 0; k < n; k++) {
      if (pts.length < 3) return pts;
      const out = closed ? [] : [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
        out.push([x0 * 0.75 + x1 * 0.25, y0 * 0.75 + y1 * 0.25], [x0 * 0.25 + x1 * 0.75, y0 * 0.25 + y1 * 0.75]);
      }
      if (closed) out.push(out[0]); else out.push(pts[pts.length - 1]);
      pts = out;
    }
    return pts;
  }

  // fill: each letter (connected piece of the mask) gets back-and-forth rows
  function fillPaths(m, w, h, step) {
    step = Math.max(1.5, step);
    const label = new Int32Array(w * h), comps = [];
    let n = 0;
    for (let i = 0; i < w * h; i++) {
      if (!m[i] || label[i]) continue;
      n++;
      const stack = [i];
      label[i] = n;
      let minY = h, maxY = 0, minX = w;
      while (stack.length) {
        const j = stack.pop(), x = j % w, y = (j - x) / w;
        if (y < minY) minY = y; if (y > maxY) maxY = y; if (x < minX) minX = x;
        for (const k of [j - 1, j + 1, j - w, j + w]) if (m[k] && !label[k]) { label[k] = n; stack.push(k); }
      }
      comps.push({ id: n, minY, maxY, minX });
    }
    const paths = [];
    comps.sort((a, b) => a.minX - b.minX);
    for (const c of comps) {
      let flip = false;
      for (let y = c.minY + step * 0.5; y <= c.maxY; y += step) {
        const yy = Math.round(y), runs = [];
        let start = -1;
        for (let x = 0; x < w; x++) {
          const inside = label[yy * w + x] === c.id;
          if (inside && start < 0) start = x;
          if (!inside && start >= 0) { runs.push([start, x - 1]); start = -1; }
        }
        if (flip) runs.reverse();
        for (const [a, b] of runs) {
          const pad = Math.min(step * 0.35, (b - a) / 2);
          const x0 = a + pad, x1 = b - pad;
          paths.push(flip ? [[x1, yy], [x0, yy]] : [[x0, yy], [Math.max(x0 + 0.01, x1), yy]]);
        }
        flip = !flip;
      }
    }
    paths.keepOrder = true;
    return paths;
  }

  // weld in a sensible order: nearest next stroke, preferring the same text line
  function order(paths) {
    if (paths.keepOrder || paths.length < 2) return paths;
    const left = paths.slice(), out = [];
    let cx = 0, cy = 0;
    // start at the top left
    let best = Infinity;
    for (const p of left) for (const q of [p[0], p[p.length - 1]]) { const s = q[0] + q[1] * 3; if (s < best) { best = s; cx = q[0]; cy = q[1]; } }
    while (left.length) {
      let bi = 0, rev = false, bd = Infinity;
      for (let i = 0; i < left.length; i++) {
        const p = left[i], a = p[0], b = p[p.length - 1];
        const da = Math.hypot(a[0] - cx, (a[1] - cy) * 2.5), db = Math.hypot(b[0] - cx, (b[1] - cy) * 2.5);
        if (da < bd) { bd = da; bi = i; rev = false; }
        if (db < bd) { bd = db; bi = i; rev = true; }
      }
      const p = left.splice(bi, 1)[0];
      if (rev) p.reverse();
      out.push(p);
      [cx, cy] = p[p.length - 1];
    }
    return out;
  }

  // ---------------------------------------------------------------- robot
  const weldBtn = $('weldBtn');
  async function startJob() {
    if (job) { finishJob(); return; }
    if (torch.on) return;
    weldBtn.disabled = true;
    const paths = await textPaths();
    weldBtn.disabled = false;
    if (!paths.length) return;
    if (sound.on) { initSound(); sound.ctx && sound.ctx.resume(); }
    pushUndo();
    job = { paths, pi: 0, vi: 0, started: false };
    weldBtn.textContent = 'Finish now';
    stage.classList.add('busy');
  }
  const robotSpeed = () => lerp(120, 3200, Math.pow((+ui.speed.value - 1) / 99, 1.6)) * K;
  const robotOpts = (glow) => ({ r: baseR(), heat: 0.35, glow, auto: true });

  // advance the robot by `dist` pixels; returns false when done
  function runJob(dist, glow) {
    while (job && dist > 0) {
      const path = job.paths[job.pi];
      if (!path) { endJob(); return false; }
      if (!job.started) {
        const [x, y] = path[0];
        Object.assign(torch, { x, y, carry: 0, travel: 0, nextRidge: 0, kink: 0, on: glow, auto: true, r: baseR() });
        dab(x, y, baseR(), 0.6, glow);
        job.started = true; job.vi = 1;
      }
      const target = path[job.vi];
      if (!target) { job.pi++; job.started = false; torch.on = false; continue; }
      const dx = target[0] - torch.x, dy = target[1] - torch.y, d = Math.hypot(dx, dy);
      if (d <= dist) {
        layTo(target[0], target[1], robotOpts(glow));
        dist -= d; job.vi++;
      } else {
        layTo(torch.x + dx / d * dist, torch.y + dy / d * dist, robotOpts(glow));
        dist = 0;
      }
      torch.vx = dx / (d || 1) * robotSpeed(); torch.vy = dy / (d || 1) * robotSpeed();
    }
    return !!job;
  }
  function finishJob() { if (job) { runJob(Infinity, false); render(); } }
  function endJob() {
    job = null; torch.on = false; torch.auto = false;
    weldBtn.textContent = 'Weld text';
    stage.classList.remove('busy');
  }
  weldBtn.addEventListener('click', startJob);

  // ---------------------------------------------------------------- loop
  let prev = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - prev) / 1000);
    prev = now;
    if (job) runJob(robotSpeed() * dt, true);
    if (torch.on && !torch.auto) {
      // holding still: the puddle grows and gets hotter
      if (now - torch.lastMove > 60) {
        torch.speed = lerp(torch.speed, 0, 0.2);
        torch.vx *= 0.8; torch.vy *= 0.8;
        if (now - torch.lastPuddle > 45) {
          torch.lastPuddle = now;
          torch.dwell = Math.min(1, torch.dwell + 0.04);
          const o = handOpts();
          dab(torch.x + (Math.random() - 0.5) * o.r * 0.15, torch.y + (Math.random() - 0.5) * o.r * 0.15, o.r, o.heat);
        }
      }
    }
    if (torch.on) emitSparks(dt);
    updateSparks(dt);
    render();
    drawFx(now);
    updateSound();
    requestAnimationFrame(frame);
  }

  // ---------------------------------------------------------------- setup / ui
  function fitStage() {
    const pad = 16;
    const aw = area.clientWidth - pad * 2, ah = area.clientHeight - pad * 2;
    const s = Math.min(aw / W, ah / H);
    stage.style.width = `${Math.max(10, W * s)}px`;
    stage.style.height = `${Math.max(10, H * s)}px`;
  }

  function newPlate(keepUndo) {
    if (keepUndo) pushUndo(); else undo = [];
    [W, H] = FORMATS[ui.format.value];
    K = Math.min(W, H) / 1080;
    for (const c of [plate, fx, bgc]) { c.width = W; c.height = H; }
    hot = []; sparks = [];
    hm = new Float32Array(W * H); tm = new Float32Array(W * H);
    buildNoise();
    paintPlate(bg);
    renderAll();
    fitStage();
  }

  function setMaterial() {
    mat = MATERIALS[ui.material.value];
    buildSprites();
  }

  function bindValue(id, fmt) {
    const el = $(id), out = $(id + 'Val');
    const show = () => { if (out) out.textContent = fmt(+el.value); };
    el.addEventListener('input', show); show();
  }
  bindValue('width', (v) => v);
  bindValue('ripple', (v) => v);
  bindValue('size', (v) => v + '%');
  bindValue('speed', (v) => v);
  bindValue('heat', (v) => v);
  bindValue('sparks', (v) => v);
  bindValue('cool', (v) => (v / 10).toFixed(1) + ' s');

  for (const [id, keyName] of [['weave', 'weave'], ['style', 'style']]) {
    const box = $(id);
    box.addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      box.querySelectorAll('button').forEach((x) => x.classList.toggle('active', x === b));
      seg[keyName] = b.dataset.value;
    });
  }

  ui.material.addEventListener('change', () => { finishJob(); setMaterial(); newPlate(true); });
  ui.format.addEventListener('change', () => { finishJob(); newPlate(false); });
  $('clearBtn').addEventListener('click', () => { finishJob(); newPlate(true); });
  $('undoBtn').addEventListener('click', doUndo);
  const soundBtn = $('soundBtn');
  const toggleSound = () => {
    sound.on = !sound.on;
    soundBtn.textContent = sound.on ? 'Sound on' : 'Sound off';
    soundBtn.classList.toggle('active', sound.on);
    if (sound.on) { initSound(); sound.ctx && sound.ctx.resume(); }
  };
  soundBtn.addEventListener('click', toggleSound);

  $('saveBtn').addEventListener('click', () => {
    finishJob();
    plate.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `weld-${Date.now()}.png`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    }, 'image/png');
  });

  window.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('textarea, input, select')) return;
    if (e.key === 'z' || e.key === 'Z') { e.preventDefault(); doUndo(); }
    if (e.key === 's' || e.key === 'S') toggleSound();
  });
  window.addEventListener('resize', fitStage);
  if (window.ResizeObserver) new ResizeObserver(fitStage).observe(area);

  setMaterial();
  newPlate(false);
  requestAnimationFrame(frame);

  // for tests in the console
  window.__weld = { torch, layTo, dab, render, textPaths, startJob, finishJob, get job() { return job; }, handOpts };
})();
