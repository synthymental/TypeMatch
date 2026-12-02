// synthymental — "heat" heading for the main page.
// The <h1 data-heat> is redrawn by WebGL: a hot blob sweeps over it once when the page opens and
// leaves the letters behind; after that the pointer (or a finger) heats the letters wherever it
// moves — they melt into a glowing blob (cyan → yellow, red at the letter edges) and cool back.
//
// How: the text is drawn once into a mipmapped texture (higher mip level = blurrier letters);
// a small "heat" texture is updated every frame (spreads, cools, gets heat from the pointer)
// and chooses per pixel how blurred and how hot the letters look. No libraries.
// The real <h1> stays in the page (search, screen readers); if WebGL2 is missing it just shows.
(function () {
  const h1 = document.querySelector('[data-heat]');
  const root = document.documentElement;
  const giveUp = () => root.classList.remove('heat');
  if (!h1 || !root.classList.contains('heat')) return;

  const canvas = document.createElement('canvas');
  canvas.className = 'heat-canvas';
  canvas.setAttribute('aria-hidden', 'true');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) { giveUp(); return; }

  const VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

  // heat: R = heat now (spreads and cools), G = "already revealed" (only grows)
  const SIM_FS = `#version 300 es
precision highp float;
uniform sampler2D u_prev;
uniform vec2 u_texel;
uniform float u_aspect;     // width / height
uniform vec2 u_a, u_b;      // brush segment this frame (uv)
uniform float u_r;          // brush radius (in heights)
uniform float u_amt;
uniform float u_decay;
uniform float u_revealFloor; // rises to 1 after the intro, so every letter ends up revealed
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy * u_texel;
  vec4 p = texture(u_prev, uv);
  float n = texture(u_prev, uv + vec2(u_texel.x, 0.0)).r + texture(u_prev, uv - vec2(u_texel.x, 0.0)).r
          + texture(u_prev, uv + vec2(0.0, u_texel.y)).r + texture(u_prev, uv - vec2(0.0, u_texel.y)).r;
  // little sideways spread: a trail keeps its bell-shaped profile, so its hot core narrows to a point as it cools
  float h = mix(p.r, n * 0.25, 0.12) * u_decay - 0.0025;
  vec2 s = vec2(u_aspect, 1.0);
  vec2 pa = uv * s - u_a * s, ba = (u_b - u_a) * s;
  float t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float d = length(pa - ba * t);
  h = clamp(h + u_amt * mix(0.55, 1.0, t) * exp(-d * d / (u_r * u_r)), 0.0, 1.0);
  outColor = vec4(h, max(max(p.g, smoothstep(0.02, 0.2, h)), u_revealFloor), 0.0, 1.0);
}`;

  const DRAW_FS = `#version 300 es
precision highp float;
uniform sampler2D u_text;
uniform sampler2D u_heat;
uniform vec2 u_res;
uniform vec2 u_textSize;
uniform vec2 u_wobble;      // how far hot letters swim (uv)
uniform float u_maxRadius;  // blur radius at full heat, px
uniform float u_time;
uniform float u_fadePx;     // the effect fades out this close to the canvas edge
uniform float u_band;       // mosaic cell height, px (cells are 1 px wide)
uniform float u_split;      // colour fringe offset, px
out vec4 outColor;

const vec2 RING[8] = vec2[8](vec2(1.0, 0.0), vec2(0.7071, 0.7071), vec2(0.0, 1.0), vec2(-0.7071, 0.7071),
                             vec2(-1.0, 0.0), vec2(-0.7071, -0.7071), vec2(0.0, -1.0), vec2(0.7071, -0.7071));
const vec2 RING2[8] = vec2[8](vec2(0.9239, 0.3827), vec2(0.3827, 0.9239), vec2(-0.3827, 0.9239), vec2(-0.9239, 0.3827),
                              vec2(-0.9239, -0.3827), vec2(-0.3827, -0.9239), vec2(0.3827, -0.9239), vec2(0.9239, -0.3827));

// smooth blur of the letters: two rings of samples from a mip level a bit finer than the radius
float blurAt(vec2 p, float radiusPx) {
  float lod = max(0.0, log2(max(radiusPx, 1.0)) - 1.0);
  vec2 r = radiusPx / u_textSize;
  float acc = 2.0 * textureLod(u_text, p, lod).a;
  for (int i = 0; i < 8; i++) {
    acc += textureLod(u_text, p + RING[i] * r, lod).a;
    acc += 1.5 * textureLod(u_text, p + RING2[i] * r * 0.5, lod).a;
  }
  return acc / 22.0;
}

vec3 hotPalette(float x) {
  vec3 c = mix(vec3(0.16, 0.74, 0.76), vec3(0.66, 1.0, 0.92), smoothstep(0.0, 0.3, x)); // teal halo → pale cyan
  c = mix(c, vec3(0.98, 0.95, 0.5), smoothstep(0.3, 0.55, x));                          // yellow
  c = mix(c, vec3(1.0, 0.5, 0.3), smoothstep(0.6, 0.8, x));                             // orange
  return mix(c, vec3(1.0, 0.2, 0.36), smoothstep(0.82, 1.0, x));                        // red core
}

// the shimmer of the mosaic: a loop through red, pink, white, cyan, blue and green
vec3 iris(float t) {
  t = fract(t);
  vec3 c = mix(vec3(1.0, 0.1, 0.3), vec3(1.0, 0.55, 0.7), smoothstep(0.0, 0.12, t));   // red → pink
  c = mix(c, vec3(1.0, 0.97, 0.95), smoothstep(0.12, 0.22, t));                       // white
  c = mix(c, vec3(0.3, 0.92, 1.0), smoothstep(0.22, 0.34, t));                        // cyan
  c = mix(c, vec3(0.2, 0.3, 1.0), smoothstep(0.34, 0.48, t));                         // blue
  c = mix(c, vec3(0.15, 0.95, 0.45), smoothstep(0.48, 0.64, t));                      // green
  c = mix(c, vec3(0.8, 1.0, 0.3), smoothstep(0.64, 0.76, t));                         // yellow-green
  return mix(c, vec3(1.0, 0.1, 0.3), smoothstep(0.76, 1.0, t));                       // back to red
}

void main() {
  // Mosaic like After Effects' Mosaic with Sharp Colors: cells 1 px wide and u_band tall, each
  // taking the colour at its middle. Under it lies the soft hot blob, so along a band the colour
  // flows in a smooth gradient while the outline steps from band to band. A band is mosaicked
  // where the heat at its middle line is high enough, so the hot area steps too.
  vec2 px = gl_FragCoord.xy;
  float yq = (floor(px.y / u_band) + 0.5) * u_band;
  float mq = step(0.3, texture(u_heat, vec2(px.x, yq) / u_res).r);
  vec2 fc = mix(px, vec2(px.x, yq), mq);

  vec2 heat = texture(u_heat, fc / u_res).rg;
  // under the mosaic the picture must be soft, or the cells just cut the sharp letters into stripes
  float h = mq > 0.5 ? max(heat.r, 0.8) : heat.r;
  vec2 tuv = vec2(fc.x / u_res.x, 1.0 - fc.y / u_res.y);
  float s = textureLod(u_text, tuv, 0.0).a;

  float b = s;              // the letters, blurred the more the hotter they are
  float rim = 0.0;
  if (h > 0.004) {
    vec2 w = vec2(sin(tuv.y * 21.0 + u_time * 2.3) + sin(tuv.y * 8.0 - u_time * 1.4),
                  cos(tuv.x * 15.0 - u_time * 1.8) + cos(tuv.x * 6.0 + u_time * 1.1));
    b = blurAt(tuv + w * u_wobble * h, 0.6 + u_maxRadius * h * h); // sharp again soon after the heat passes
    // a thin outline around the letters while they cool down
    float near = blurAt(tuv, 1.6);
    rim = smoothstep(0.12, 0.42, abs(s - near)) * smoothstep(0.04, 0.25, h) * (1.0 - smoothstep(0.45, 0.8, h));
  }
  float bb = clamp(b * 1.7, 0.0, 1.0);

  float k = smoothstep(0.22, 0.75, h);
  vec3 c = mix(vec3(0.93), hotPalette(bb), k);
  float a = mix(b, smoothstep(0.0, 0.35, bb) * 0.95, k);
  c = mix(c, vec3(1.0, 0.2, 0.36), rim * 0.85);
  a = max(a, rim * 0.85);

  if (mq > 0.5) {
    // the shimmer flows along the band; red / cyan fringes where the letters start and end
    float m = smoothstep(0.3, 0.65, heat.r);
    float hue = fc.x / u_res.x * 1.6 + yq / u_res.y * 0.5 - u_time * 0.4;
    c = mix(c, iris(hue) * (0.5 + 0.6 * max(s, bb)), m * 0.6);
    vec2 sp = vec2(u_split / u_textSize.x, 0.0);
    float e = textureLod(u_text, tuv + sp, 0.0).a - textureLod(u_text, tuv - sp, 0.0).a;
    vec3 fringe = vec3(1.0, 0.12, 0.32) * max(e, 0.0) + vec3(0.25, 0.9, 1.0) * max(-e, 0.0);
    c = mix(c, fringe, min(1.0, abs(e)) * m * 0.8);
    a = max(a, min(1.0, abs(e)) * m * 0.8);
  }

  vec2 d = min(px, u_res - px);
  a *= smoothstep(0.0, 1.0, heat.g) * smoothstep(0.0, u_fadePx, min(d.x, d.y));
  outColor = vec4(c * a, a);
}`;

  function compile(type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh));
    return sh;
  }
  function program(fs) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, compile(gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, 'a_pos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    for (let i = 0, n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const name = gl.getActiveUniform(p, i).name;
      u[name] = gl.getUniformLocation(p, name);
    }
    return { p, u };
  }
  function texture(filter) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }

  let sim, draw;
  try {
    sim = program(SIM_FS);
    draw = program(DRAW_FS);
  } catch (err) {
    console.warn('[heat-title]', err);
    giveUp();
    return;
  }
  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  window.__heatOk = true;
  h1.style.position = 'relative';
  h1.style.touchAction = 'pan-y'; // sideways drags play with the letters, vertical ones still scroll
  h1.appendChild(canvas);

  const textTex = texture(gl.LINEAR_MIPMAP_LINEAR);
  const textCanvas = document.createElement('canvas');
  let heat = [];              // two {tex, fb} for ping-pong
  let ping = 0;
  let cw = 1, ch = 1, dpr = 1, fontPx = 64, fade = 0;
  let introStart = -1;
  let introDone = false;
  let introEnd = -1;

  const PAD_X = 1.0;          // room for the glow around the letters, in ems…
  const PAD_Y = 0.7;

  function layout() {
    const cs = getComputedStyle(h1);
    fontPx = parseFloat(cs.fontSize);
    const box = h1.getBoundingClientRect();
    // …but never past the sides of the screen (that would make phones scroll sideways)
    const vw = document.documentElement.clientWidth;
    const padL = Math.max(0, Math.round(Math.min(fontPx * PAD_X, box.left)));
    const padR = Math.max(0, Math.round(Math.min(fontPx * PAD_X, vw - box.right)));
    const padY = Math.round(fontPx * PAD_Y);
    cw = Math.round(box.width + padL + padR);
    ch = Math.round(box.height + 2 * padY);
    fade = Math.max(6, Math.min(padL, padR, padY) * 0.6);
    canvas.style.cssText = `position:absolute;left:${-padL}px;top:${-padY}px;width:${cw}px;height:${ch}px;pointer-events:none;`;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.max(1, Math.round(cw * dpr));
    const h = Math.max(1, Math.round(ch * dpr));
    canvas.width = w;
    canvas.height = h;

    // the letters, white on transparent, centred where the <h1> draws them
    textCanvas.width = w;
    textCanvas.height = h;
    const ctx = textCanvas.getContext('2d');
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#fff';
    ctx.font = `${cs.fontWeight} ${fontPx * dpr}px ${cs.fontFamily}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const text = h1.textContent.trim();
    const m = ctx.measureText(text);
    const y = (padY + box.height / 2) * dpr + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.fillText(text, (padL + box.width / 2) * dpr, y);
    gl.bindTexture(gl.TEXTURE_2D, textTex);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textCanvas);
    gl.generateMipmap(gl.TEXTURE_2D);

    // heat at a quarter of the size: it is smooth anyway
    const hw = Math.max(16, Math.round(w / 4));
    const hh = Math.max(8, Math.round(h / 4));
    for (const t of heat) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
    heat = [0, 1].map(() => {
      const tex = texture(gl.LINEAR);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, hw, hh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.clearColor(0, introDone ? 1 : 0, 0, 1); // after the intro the text stays revealed
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { tex, fb, w: hw, h: hh };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  }

  // ------------------------------------------------------------ input
  let brush = null;           // {ax, ay, bx, by, amt} for the next frame, in uv (y up)
  let lastPt = null;
  let lastInput = 0;
  let hoverPt = null;         // where the pointer rests over the heading: it keeps heating there
  const HOLD = 0.15;          // heat per frame under a resting pointer, enough to stay melted

  function toUv(e) {
    const r = canvas.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;
    if (x < -0.05 || x > 1.05 || y < -0.1 || y > 1.1) return null;
    return { x, y: 1 - y };
  }
  function addStroke(p, amt) {
    const a = lastPt || p;
    brush = brush
      ? { ax: brush.ax, ay: brush.ay, bx: p.x, by: p.y, amt: Math.max(brush.amt, amt) }
      : { ax: a.x, ay: a.y, bx: p.x, by: p.y, amt };
    lastPt = p;
    wake();
  }
  function onMove(e) {
    if (!introDone) return;
    const p = toUv(e);
    hoverPt = p;
    if (!p) { lastPt = null; return; }
    const moved = lastPt ? Math.hypot((p.x - lastPt.x) * cw, (p.y - lastPt.y) * ch) : 0;
    addStroke(p, Math.min(0.85, 0.4 + moved * 0.015));
  }
  function release(e) {
    if (e.pointerType !== 'mouse') hoverPt = null; // a finger lifted: stop heating
    lastPt = null;
  }
  document.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerdown', (e) => {
    if (!introDone) return;
    lastPt = null;
    const p = toUv(e);
    hoverPt = p;
    if (p) addStroke(p, 0.7);
  }, { passive: true });
  document.addEventListener('pointerup', release, { passive: true });
  document.addEventListener('pointercancel', release, { passive: true });
  document.addEventListener('mouseout', (e) => { if (!e.relatedTarget) { hoverPt = null; lastPt = null; } });

  // ------------------------------------------------------------ frames
  let running = false;
  let lastT = 0;
  function wake() {
    lastInput = performance.now();
    if (!running) { running = true; lastT = 0; requestAnimationFrame(frame); }
  }

  const ease = (t) => t * t * (3 - 2 * t);
  function introBrush(now) {
    const t = (now - introStart) / 950;            // the sweep takes ~1 s
    if (t < 0) return null;
    if (t > 1) { introDone = true; introEnd = now; return null; }
    const x = 0.06 + 0.9 * ease(t);
    const y = 0.5 + 0.12 * Math.sin(t * 7.0);
    const p = { x, y };
    const a = lastPt || p;
    lastPt = p;
    return { ax: a.x, ay: a.y, bx: x, by: y, amt: 0.55 };
  }

  function frame(now) {
    const dt = lastT ? Math.min(0.05, (now - lastT) / 1000) : 1 / 60;
    // going to sleep: cool everything to zero first, so no half-hot frame stays on screen
    const sleeping = introDone && now - lastInput > 2500;
    lastT = now;
    if (!introDone) {
      const b = introBrush(now);
      if (b) brush = b;
      if (introDone) lastPt = null;
      lastInput = now;
    } else if (hoverPt) {
      // a resting pointer keeps the letters under it melted (and the loop awake)
      brush = brush
        ? { ...brush, amt: Math.max(brush.amt, HOLD) }
        : { ax: hoverPt.x, ay: hoverPt.y, bx: hoverPt.x, by: hoverPt.y, amt: HOLD };
      lastInput = now;
    }

    // 1. heat
    const src = heat[ping], dst = heat[1 - ping];
    ping = 1 - ping;
    gl.bindFramebuffer(gl.FRAMEBUFFER, dst.fb);
    gl.viewport(0, 0, dst.w, dst.h);
    gl.disable(gl.BLEND);
    gl.useProgram(sim.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, src.tex);
    gl.uniform1i(sim.u.u_prev, 0);
    gl.uniform2f(sim.u.u_texel, 1 / dst.w, 1 / dst.h);
    gl.uniform1f(sim.u.u_aspect, cw / ch);
    const b = brush || { ax: -9, ay: -9, bx: -9, by: -9, amt: 0 };
    gl.uniform2f(sim.u.u_a, b.ax, b.ay);
    gl.uniform2f(sim.u.u_b, b.bx, b.by);
    gl.uniform1f(sim.u.u_r, (fontPx * (introDone ? 0.42 : 0.5)) / ch);
    gl.uniform1f(sim.u.u_revealFloor, introEnd < 0 ? 0 : Math.min(1, (now - introEnd) / 600));
    gl.uniform1f(sim.u.u_amt, b.amt * Math.min(1, dt * 60));
    gl.uniform1f(sim.u.u_decay, sleeping ? 0 : Math.exp(-dt * (introDone ? 2.2 : 5.0))); // the sweep cools fast behind itself
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    brush = null;

    // 2. letters
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(draw.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, textTex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, dst.tex);
    gl.uniform1i(draw.u.u_text, 0);
    gl.uniform1i(draw.u.u_heat, 1);
    gl.uniform2f(draw.u.u_res, canvas.width, canvas.height);
    gl.uniform2f(draw.u.u_textSize, canvas.width, canvas.height);
    gl.uniform2f(draw.u.u_wobble, (fontPx * 0.035) / cw, (fontPx * 0.035) / ch);
    gl.uniform1f(draw.u.u_fadePx, fade * dpr);
    gl.uniform1f(draw.u.u_band, Math.max(4, fontPx * dpr * 0.14)); // ≈ 7 bands over the letter height
    gl.uniform1f(draw.u.u_split, Math.max(1, fontPx * dpr * 0.025));
    gl.uniform1f(draw.u.u_maxRadius, fontPx * dpr * 0.42); // blur radius at full heat ≈ 0.42 em
    gl.uniform1f(draw.u.u_time, now / 1000);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // sleep once everything has cooled down (no work while nobody plays with it)
    if (sleeping) { running = false; return; }
    requestAnimationFrame(frame);
  }

  function start() {
    try {
      layout();
    } catch (err) {
      console.warn('[heat-title]', err);
      giveUp();
      return;
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      introDone = true;
      introEnd = performance.now() - 1000;
      layout(); // revealed, no sweep
      wake();
      return;
    }
    introStart = performance.now() + 250;
    wake();
  }

  let resizeTimer = null;
  new ResizeObserver(() => {
    if (introStart < 0 && !introDone) return;
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { layout(); wake(); }, 100);
  }).observe(h1);

  // draw the letters only once the web font is there, or after a short wait
  const fontReady = document.fonts && document.fonts.load
    ? Promise.race([document.fonts.load(`700 ${Math.round(parseFloat(getComputedStyle(h1).fontSize))}px Inter`), new Promise((r) => setTimeout(r, 1200))])
    : Promise.resolve();
  fontReady.then(start, start);
})();
