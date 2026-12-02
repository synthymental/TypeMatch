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
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy * u_texel;
  vec4 p = texture(u_prev, uv);
  float n = texture(u_prev, uv + vec2(u_texel.x, 0.0)).r + texture(u_prev, uv - vec2(u_texel.x, 0.0)).r
          + texture(u_prev, uv + vec2(0.0, u_texel.y)).r + texture(u_prev, uv - vec2(0.0, u_texel.y)).r;
  float h = mix(p.r, n * 0.25, 0.4) * u_decay - 0.0025;
  vec2 s = vec2(u_aspect, 1.0);
  vec2 pa = uv * s - u_a * s, ba = (u_b - u_a) * s;
  float t = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float d = length(pa - ba * t);
  h = clamp(h + u_amt * exp(-d * d / (u_r * u_r)), 0.0, 1.0);
  outColor = vec4(h, max(p.g, smoothstep(0.08, 0.35, h)), 0.0, 1.0);
}`;

  const DRAW_FS = `#version 300 es
precision highp float;
uniform sampler2D u_text;
uniform sampler2D u_heat;
uniform vec2 u_res;
uniform vec2 u_textSize;
uniform vec2 u_wobble;      // how far hot letters swim (uv)
uniform float u_maxLod;
uniform float u_time;
out vec4 outColor;

vec3 hotPalette(float x) {
  vec3 c = mix(vec3(0.04, 0.42, 0.48), vec3(0.6, 1.0, 0.92), smoothstep(0.0, 0.3, x)); // teal halo → pale cyan
  c = mix(c, vec3(0.93, 0.98, 0.45), smoothstep(0.3, 0.62, x));                        // yellow core
  return mix(c, vec3(1.0, 0.74, 0.32), smoothstep(0.78, 1.0, x));                      // warm centre
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 heat = texture(u_heat, uv).rg;
  float h = heat.r;
  vec2 tuv = vec2(uv.x, 1.0 - uv.y);
  vec2 w = vec2(sin(tuv.y * 21.0 + u_time * 2.3) + sin(tuv.y * 8.0 - u_time * 1.4),
                cos(tuv.x * 15.0 - u_time * 1.8) + cos(tuv.x * 6.0 + u_time * 1.1));
  vec2 wuv = tuv + w * u_wobble * h;

  // melted: the letters blurred more the hotter they are (a higher mip level), smoothed with 4 taps
  float lod = h * u_maxLod;
  vec2 o = exp2(lod) * 0.5 / u_textSize;
  float b = 0.25 * (textureLod(u_text, wuv + vec2(o.x, o.y), lod).a + textureLod(u_text, wuv + vec2(-o.x, o.y), lod).a
                  + textureLod(u_text, wuv + vec2(o.x, -o.y), lod).a + textureLod(u_text, wuv - o, lod).a);
  float bb = clamp(b * 1.8, 0.0, 1.0);
  float s = textureLod(u_text, tuv, 0.0).a;

  // the letter outline (sharp minus slightly blurred): it glows red while the letters cool down
  float r = textureLod(u_text, tuv, 1.0 + 2.5 * h).a;
  float rim = smoothstep(0.08, 0.3, abs(s - r)) * smoothstep(0.03, 0.25, h) * (1.0 - smoothstep(0.6, 0.9, h));

  float k = smoothstep(0.15, 0.6, h);
  vec3 c = mix(vec3(0.93), hotPalette(bb), k);
  float a = mix(s, smoothstep(0.02, 0.22, bb), k);
  c = mix(c, vec3(1.0, 0.17, 0.38), rim * 0.9);
  a = max(a, rim * 0.9) * smoothstep(0.0, 1.0, heat.g);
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
  let cw = 1, ch = 1, dpr = 1, fontPx = 64, pad = 0;
  let introStart = -1;
  let introDone = false;

  const PAD = 0.45;           // canvas reaches this many ems beyond the letters (room for the glow)

  function layout() {
    const cs = getComputedStyle(h1);
    fontPx = parseFloat(cs.fontSize);
    pad = Math.round(fontPx * PAD);
    const box = h1.getBoundingClientRect();
    cw = Math.round(box.width + 2 * pad);
    ch = Math.round(box.height + 2 * pad);
    canvas.style.cssText = `position:absolute;left:${-pad}px;top:${-pad}px;width:${cw}px;height:${ch}px;pointer-events:none;`;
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
    const y = h / 2 + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2;
    ctx.fillText(text, w / 2, y);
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
    if (!p) { lastPt = null; return; }
    const moved = lastPt ? Math.hypot((p.x - lastPt.x) * cw, (p.y - lastPt.y) * ch) : 0;
    addStroke(p, Math.min(1, 0.45 + moved * 0.02));
  }
  document.addEventListener('pointermove', onMove, { passive: true });
  document.addEventListener('pointerdown', (e) => { if (introDone) { lastPt = null; const p = toUv(e); if (p) addStroke(p, 0.7); } }, { passive: true });
  document.addEventListener('pointerleave', () => { lastPt = null; });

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
    if (t > 1) { introDone = true; return null; }
    const x = 0.06 + 0.9 * ease(t);
    const y = 0.5 + 0.12 * Math.sin(t * 7.0);
    const p = { x, y };
    const a = lastPt || p;
    lastPt = p;
    return { ax: a.x, ay: a.y, bx: x, by: y, amt: 0.55 };
  }

  function frame(now) {
    const dt = lastT ? Math.min(0.05, (now - lastT) / 1000) : 1 / 60;
    lastT = now;
    if (!introDone) {
      const b = introBrush(now);
      if (b) brush = b;
      if (introDone) lastPt = null;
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
    gl.uniform1f(sim.u.u_r, (fontPx * 0.42) / ch);
    gl.uniform1f(sim.u.u_amt, b.amt * Math.min(1, dt * 60));
    gl.uniform1f(sim.u.u_decay, Math.exp(-dt * 1.8)); // cools down in about a second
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
    gl.uniform2f(draw.u.u_wobble, (fontPx * 0.05) / cw, (fontPx * 0.05) / ch);
    gl.uniform1f(draw.u.u_maxLod, Math.log2(Math.max(2, fontPx * dpr * 0.6)));
    gl.uniform1f(draw.u.u_time, now / 1000);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // sleep once everything has cooled down (no work while nobody plays with it)
    if (introDone && now - lastInput > 2500) { running = false; return; }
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
