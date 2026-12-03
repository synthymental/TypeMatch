// walk — WebGL2 renderer: camera picture through an effect shader, frozen objects
// as textured cards on top, optional feedback trails. Everything here runs on the GPU.
//
// Coordinates passed in are "p-space": 0..1 across the canvas, y pointing down.

// the order is the order of the effect button; the scene shader checks u_mode by these indices
export const EFFECTS = ['clean', 'reveal', 'thermal', 'mosaic', 'trails', 'edges'];
const MAX_BOXES = 16;

const FULLSCREEN_VS = `#version 300 es
in vec2 a_pos;
void main() { gl_Position = vec4(a_pos * 2.0 - 1.0, 0.0, 1.0); }`;

// scene: the camera with the chosen look; live boxes stay "real", the rest is stylised
const SCENE_FS = `#version 300 es
precision highp float;
uniform sampler2D u_video;
uniform vec2 u_res;
uniform vec4 u_cover;      // p → video uv: p * xy + zw
uniform vec2 u_texel;      // 1 / video size
uniform int u_mode;
uniform int u_nBoxes;
uniform vec4 u_boxes[${MAX_BOXES}];
uniform float u_time;
uniform int u_invert;      // 1: the effect goes on the objects, the world stays real
out vec4 outColor;

vec3 vid(vec2 p) { return texture(u_video, p * u_cover.xy + u_cover.zw).rgb; }
float luma(vec3 c) { return dot(c, vec3(0.299, 0.587, 0.114)); }

float boxMask(vec2 p) {
  float m = 0.0;
  for (int i = 0; i < ${MAX_BOXES}; i++) {
    if (i >= u_nBoxes) break;
    vec4 b = u_boxes[i];
    vec2 d = min(p - b.xy, b.zw - p) * u_res;   // distance to the box edge, in pixels
    m = max(m, smoothstep(0.0, 6.0, min(d.x, d.y)));
  }
  return m;
}

vec3 thermal(float t) {
  t = clamp(t, 0.0, 1.0);
  vec3 c = mix(vec3(0.02, 0.0, 0.12), vec3(0.35, 0.0, 0.6), smoothstep(0.0, 0.3, t));
  c = mix(c, vec3(0.95, 0.1, 0.25), smoothstep(0.25, 0.55, t));
  c = mix(c, vec3(1.0, 0.65, 0.0), smoothstep(0.5, 0.8, t));
  return mix(c, vec3(1.0, 1.0, 0.85), smoothstep(0.8, 1.0, t));
}

// shimmer for "mosaic" (same loop as the main page heading): red, pink, white, cyan, blue, green
vec3 iris(float t) {
  t = fract(t);
  vec3 c = mix(vec3(1.0, 0.1, 0.3), vec3(1.0, 0.55, 0.7), smoothstep(0.0, 0.12, t));
  c = mix(c, vec3(1.0, 0.97, 0.95), smoothstep(0.12, 0.22, t));
  c = mix(c, vec3(0.3, 0.92, 1.0), smoothstep(0.22, 0.34, t));
  c = mix(c, vec3(0.2, 0.3, 1.0), smoothstep(0.34, 0.48, t));
  c = mix(c, vec3(0.15, 0.95, 0.45), smoothstep(0.48, 0.64, t));
  c = mix(c, vec3(0.8, 1.0, 0.3), smoothstep(0.64, 0.76, t));
  return mix(c, vec3(1.0, 0.1, 0.3), smoothstep(0.76, 1.0, t));
}

void main() {
  vec2 p = gl_FragCoord.xy / u_res;
  p.y = 1.0 - p.y;
  vec3 c = vid(p);
  float m = boxMask(p);
  if (u_invert == 1) m = 1.0 - m;   // m = 1 where the picture stays real

  if (u_mode == 1) {            // reveal: the world is a dim grey mosaic, objects in colour
    vec2 cells = vec2(56.0, 56.0 * u_res.y / u_res.x);
    vec2 q = (floor(p * cells) + 0.5) / cells;
    float g = luma(vid(q));
    vec2 f = fract(p * cells);
    float grid = step(0.08, f.x) * step(0.08, f.y);
    vec3 world = vec3(g * 0.5) * (0.75 + 0.25 * grid);
    c = mix(world, c * 1.08, m);
  } else if (u_mode == 2) {     // thermal: objects run hot
    float t = luma(c);
    c = mix(thermal(t * 0.5), thermal(0.5 + t * 0.5), m);
  } else if (u_mode == 3) {     // mosaic: like the main page heading — cells 1 px wide and a band
                                // tall, each the soft colour at the middle of its band, plus a
                                // little iridescent gradient; objects in colour
    float band = max(6.0, floor(u_res.y / 34.0));
    float yq = (floor(gl_FragCoord.y / band) + 0.5) * band;
    vec2 q = vec2(gl_FragCoord.x, yq) / u_res;
    q.y = 1.0 - q.y;
    vec3 s = vec3(0.0);              // soft: averaged over the height of the band
    for (int j = -3; j <= 3; j++) s += vid(q + vec2(0.0, float(j) * band * 0.16 / u_res.y));
    s /= 7.0;
    float l = luma(s);
    float hue = q.x * 1.2 + q.y * 0.5 + l * 0.7 - u_time * 0.12;
    vec3 world = mix(s, iris(hue) * (0.3 + 0.9 * l), 0.25);
    c = mix(world, c * 1.05, m);
  } else if (u_mode == 5) {     // edges: line drawing of the world, objects in colour
    vec2 uv = p * u_cover.xy + u_cover.zw;
    vec2 o = u_texel * 1.5;
    float tl = luma(texture(u_video, uv + vec2(-o.x, -o.y)).rgb);
    float tc = luma(texture(u_video, uv + vec2(0.0, -o.y)).rgb);
    float tr = luma(texture(u_video, uv + vec2(o.x, -o.y)).rgb);
    float ml = luma(texture(u_video, uv + vec2(-o.x, 0.0)).rgb);
    float mr = luma(texture(u_video, uv + vec2(o.x, 0.0)).rgb);
    float bl = luma(texture(u_video, uv + vec2(-o.x, o.y)).rgb);
    float bc = luma(texture(u_video, uv + vec2(0.0, o.y)).rgb);
    float br = luma(texture(u_video, uv + vec2(o.x, o.y)).rgb);
    float gx = (tr + 2.0 * mr + br) - (tl + 2.0 * ml + bl);
    float gy = (bl + 2.0 * bc + br) - (tl + 2.0 * tc + tr);
    float e = smoothstep(0.15, 0.55, length(vec2(gx, gy)));
    c = mix(vec3(e), c, m);
  }
  outColor = vec4(c, 1.0);
}`;

// a frozen object: its picture with a coloured frame, flashing white when just taken
const CARD_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_rect;
out vec2 v_uv;
void main() {
  vec2 p = mix(u_rect.xy, u_rect.zw, a_pos);
  v_uv = a_pos;
  gl_Position = vec4(p.x * 2.0 - 1.0, 1.0 - p.y * 2.0, 0.0, 1.0);
}`;

const CARD_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec3 u_color;
uniform vec2 u_sizePx;
uniform float u_border;
uniform float u_alpha;
uniform float u_flash;
uniform float u_fade;      // echo: 0 fresh … 1 cooled down to a tinted grey
uniform float u_band;      // > 0: "mosaic" on the card itself (mosaic + invert), band height in px
uniform float u_time;
in vec2 v_uv;
out vec4 outColor;
vec3 iris(float t) {
  t = fract(t);
  vec3 c = mix(vec3(1.0, 0.1, 0.3), vec3(1.0, 0.55, 0.7), smoothstep(0.0, 0.12, t));
  c = mix(c, vec3(1.0, 0.97, 0.95), smoothstep(0.12, 0.22, t));
  c = mix(c, vec3(0.3, 0.92, 1.0), smoothstep(0.22, 0.34, t));
  c = mix(c, vec3(0.2, 0.3, 1.0), smoothstep(0.34, 0.48, t));
  c = mix(c, vec3(0.15, 0.95, 0.45), smoothstep(0.48, 0.64, t));
  c = mix(c, vec3(0.8, 1.0, 0.3), smoothstep(0.64, 0.76, t));
  return mix(c, vec3(1.0, 0.1, 0.3), smoothstep(0.76, 1.0, t));
}
void main() {
  vec2 px = v_uv * u_sizePx;
  float e = min(min(px.x, px.y), min(u_sizePx.x - px.x, u_sizePx.y - px.y));
  vec3 t = texture(u_tex, v_uv).rgb;
  if (u_band > 0.0) {         // same look as the scene's mosaic, in the card's own pixels
    float yq = (floor(px.y / u_band) + 0.5) * u_band;
    vec3 s = vec3(0.0);
    for (int j = -3; j <= 3; j++) s += texture(u_tex, vec2(v_uv.x, (yq + float(j) * u_band * 0.16) / u_sizePx.y)).rgb;
    s /= 7.0;
    float l = dot(s, vec3(0.299, 0.587, 0.114));
    t = mix(s, iris(v_uv.x * 1.2 + v_uv.y * 0.5 + l * 0.7 - u_time * 0.12) * (0.3 + 0.9 * l), 0.25);
  }
  float g = dot(t, vec3(0.299, 0.587, 0.114));
  vec3 cool = mix(vec3(g), u_color * (0.3 + 0.9 * g), 0.55);
  vec3 c = mix(mix(t, cool, u_fade), vec3(1.0), u_flash);
  c = mix(u_color, c, step(u_border, e));
  outColor = vec4(c, u_alpha);
}`;

// trails: the new frame is mixed into the old one; inside live boxes it replaces it,
// so the objects stay sharp while the world smears behind you
const TRAIL_FS = `#version 300 es
precision highp float;
uniform sampler2D u_scene;
uniform sampler2D u_prev;
uniform vec2 u_res;
uniform float u_amount;
uniform int u_nBoxes;
uniform vec4 u_boxes[${MAX_BOXES}];
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / u_res;
  vec2 p = vec2(uv.x, 1.0 - uv.y);
  float m = 0.0;
  for (int i = 0; i < ${MAX_BOXES}; i++) {
    if (i >= u_nBoxes) break;
    vec4 b = u_boxes[i];
    vec2 d = min(p - b.xy, b.zw - p) * u_res;
    m = max(m, smoothstep(0.0, 10.0, min(d.x, d.y)));
  }
  vec3 s = texture(u_scene, uv).rgb;
  vec3 o = texture(u_prev, uv).rgb;
  outColor = vec4(mix(o, s, mix(u_amount, 1.0, m)), 1.0);
}`;

const COPY_FS = `#version 300 es
precision highp float;
uniform sampler2D u_tex;
uniform vec2 u_res;
out vec4 outColor;
void main() { outColor = texture(u_tex, gl_FragCoord.xy / u_res); }`;

function compile(gl, type, src) {
  const s = gl.createShader(type);
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    throw new Error('Shader: ' + gl.getShaderInfoLog(s));
  }
  return s;
}

function program(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'a_pos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Program: ' + gl.getProgramInfoLog(p));
  const u = {};
  const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) {
    const name = gl.getActiveUniform(p, i).name.replace(/\[0\]$/, '');
    u[name] = gl.getUniformLocation(p, name);
  }
  return { p, u };
}

function makeTexture(gl, filter = gl.LINEAR) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}

function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export class Renderer {
  constructor(canvas) {
    const gl = canvas.getContext('webgl2', {
      alpha: false, antialias: false, depth: false, stencil: false,
      premultipliedAlpha: false, preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error('WebGL2 is not available');
    this.gl = gl;
    this.canvas = canvas;
    this.scene = program(gl, FULLSCREEN_VS, SCENE_FS);
    this.card = program(gl, CARD_VS, CARD_FS);
    this.trail = program(gl, FULLSCREEN_VS, TRAIL_FS);
    this.copy = program(gl, FULLSCREEN_VS, COPY_FS);

    this.quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.videoTex = makeTexture(gl);
    this.videoSize = [1, 1];
    this.targets = [];
    this.ping = 0;
    this.boxData = new Float32Array(MAX_BOXES * 4);
    this.trailsFresh = true;
  }

  resize(w, h) {
    const gl = this.gl;
    this.canvas.width = w;
    this.canvas.height = h;
    for (const t of this.targets) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
    // 0 = scene, 1 and 2 = trail ping-pong
    this.targets = [0, 1, 2].map(() => {
      const tex = makeTexture(gl, gl.NEAREST);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      gl.clearColor(0, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return { fb, tex };
    });
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.trailsFresh = true;
  }

  uploadVideo(video) {
    const gl = this.gl;
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    this.videoSize = [video.videoWidth || 1, video.videoHeight || 1];
  }

  createCardTexture(source) {
    const gl = this.gl;
    const t = makeTexture(gl);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    return t;
  }

  deleteTexture(t) {
    this.gl.deleteTexture(t);
  }

  // opts: {mode, invert, cover:[sx,sy,ox,oy], boxes:[[x0,y0,x1,y1] p-space], cards:[{tex, rect, sizePx, color, alpha, flash, fade}],
  //        trailAmount, time, pixelRatio}
  render(opts) {
    const gl = this.gl;
    const w = this.canvas.width;
    const h = this.canvas.height;
    const mode = EFFECTS.indexOf(opts.mode);
    const trails = opts.mode === 'trails';

    const n = Math.min(MAX_BOXES, opts.boxes.length);
    this.boxData.fill(0);
    for (let i = 0; i < n; i++) this.boxData.set(opts.boxes[i], i * 4);

    gl.viewport(0, 0, w, h);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, trails ? this.targets[0].fb : null);

    // 1. camera with the effect
    const s = this.scene;
    gl.useProgram(s.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.videoTex);
    gl.uniform1i(s.u.u_video, 0);
    gl.uniform2f(s.u.u_res, w, h);
    gl.uniform4fv(s.u.u_cover, opts.cover);
    gl.uniform2f(s.u.u_texel, 1 / this.videoSize[0], 1 / this.videoSize[1]);
    gl.uniform1i(s.u.u_mode, mode);
    gl.uniform1i(s.u.u_nBoxes, n);
    gl.uniform4fv(s.u.u_boxes, this.boxData);
    if (s.u.u_time) gl.uniform1f(s.u.u_time, opts.time);
    if (s.u.u_invert) gl.uniform1i(s.u.u_invert, opts.invert ? 1 : 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

    // 2. frozen objects
    if (opts.cards.length) {
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      const c = this.card;
      gl.useProgram(c.p);
      gl.uniform1i(c.u.u_tex, 0);
      gl.uniform1f(c.u.u_border, Math.max(1, 1.5 * opts.pixelRatio));
      // mosaic + invert: the frozen objects get the mosaic too, with the same band as the scene
      const cardMosaic = opts.invert && opts.mode === 'mosaic';
      if (c.u.u_time) gl.uniform1f(c.u.u_time, opts.time);
      if (c.u.u_band) gl.uniform1f(c.u.u_band, cardMosaic ? Math.max(6, Math.floor(h / 34)) : 0);
      for (const card of opts.cards) {
        gl.bindTexture(gl.TEXTURE_2D, card.tex);
        gl.uniform4fv(c.u.u_rect, card.rect);
        gl.uniform2fv(c.u.u_sizePx, card.sizePx);
        gl.uniform3fv(c.u.u_color, hexToRgb(card.color));
        gl.uniform1f(c.u.u_alpha, card.alpha);
        gl.uniform1f(c.u.u_flash, card.flash);
        gl.uniform1f(c.u.u_fade, card.fade || 0);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.disable(gl.BLEND);
    }

    if (!trails) { this.trailsFresh = true; return; }

    // 3. trails: mix the scene into the previous result, then show it
    const prev = this.targets[1 + this.ping];
    const next = this.targets[2 - this.ping];
    this.ping = 1 - this.ping;
    gl.bindFramebuffer(gl.FRAMEBUFFER, next.fb);
    const t = this.trail;
    gl.useProgram(t.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.targets[0].tex);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, prev.tex);
    gl.uniform1i(t.u.u_scene, 0);
    gl.uniform1i(t.u.u_prev, 1);
    gl.uniform2f(t.u.u_res, w, h);
    gl.uniform1f(t.u.u_amount, this.trailsFresh ? 1 : opts.trailAmount);
    gl.uniform1i(t.u.u_nBoxes, n);
    gl.uniform4fv(t.u.u_boxes, this.boxData);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    this.trailsFresh = false;

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    const cp = this.copy;
    gl.useProgram(cp.p);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, next.tex);
    gl.uniform1i(cp.u.u_tex, 0);
    gl.uniform2f(cp.u.u_res, w, h);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
