// ride — a motorbike trial made of letters.
// matter.js does the physics (two wheels on springs under a frame, the rider's head is part of
// the frame and ends the run when it touches the ground); the canvas draws every part of the
// bike and the rider as letters: the wheels are "O", the rest is laid out along the frame,
// the arms and the legs.
(() => {
  const { Engine, Bodies, Body, Composite, Constraint, Events, Vertices } = Matter;

  // ---------------------------------------------------------------- settings
  const DEFAULTS = {
    wheelF: 24, wheelR: 24, base: 100, susp: 14, // front / rear wheel radius, wheelbase, suspension
    arms: 44, legs: 42, body: 34, head: 11,      // rider
    tWheel: 'O', tHead: 'o', tFrame: 'RIDE', tRider: 'YOU',
    font: 'fraktur',                             // a key of FONTS
    // the road: text / blocks / lines, and its text. The text is also the track's seed: every letter
    // is a piece of road, so the same text = the same track ('' = a random track)
    trackStyle: 'text', tTrack: 'RIDE THE LINE · ',
    v: 2,                                        // settings version (see the migration below)
    roadDepth: 58, roadAngle: 38, roadOffset: 0, // blocks / text: how deep, at what angle, and how
                                                 // far the slab slides under the bike (% of depth)
  };
  const STEP = 1000 / 60;                        // physics step, ms
  const TRACK_LENGTH = 7000;
  // physics knobs (tuned on synthetic runs; window.__ride.tune to play with them)
  // wheelie 0.0075 (straight-line tracks): gas alone flips the bike back on 8 / 8 test tracks,
  // gas + leaning finishes them all
  const TUNE = { wheelie: 0.0075, engine: 0.0011, lean: 0.0025, leanSpin: 0.006 };
  const LETTER = 10;                             // letter size along the frame and the limbs, px

  const store = {
    get(k, d) { try { const v = localStorage.getItem('ride.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ride.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  // the letters' typeface: blackletter by default (free Google Fonts), Inter = the grotesk.
  // fixed = the font has one weight only (use it instead of the bold/semibold asked for)
  const FONTS = {
    fraktur: { family: 'UnifrakturMaguntia, serif', fixed: 400 },
    grotesk: { family: 'Inter, Arial, sans-serif', fixed: 0 },
  };
  function fontCSS(weight, size) {
    const f = FONTS[params.font] || FONTS.fraktur;
    return `${f.fixed || weight} ${size}px ${f.family}`;
  }
  let params = { ...DEFAULTS, ...store.get('bike', {}) };
  if (!FONTS[params.font]) params.font = DEFAULTS.font;   // fonts that were dropped
  if (params.wheel) { params.wheelF = params.wheelR = params.wheel; delete params.wheel; }  // one size before
  if ((store.get('bike', {}).v || 1) < 2) {      // v2: the road text shapes the track, text is the default look
    if (params.tShape && params.tShape.trim()) params.tTrack = params.tShape;
    params.trackStyle = 'text';
    params.v = 2;                                // (also in DEFAULTS, so "Defaults" keeps it)
    store.set('bike', params);
  }
  delete params.tShape;                          // the separate phrase field (it is the road text now)
  // ◐ cycles through these: black + white, grey on grey (like an old book title), white + black,
  // pink on blue and grey on black with a red road (the last two picked by the owner in the colour test)
  const mono = (bg, fg) => ({ bg, road: fg, rider: fg, bike: fg, wheels: fg });
  const THEMES = {
    dark: mono('#000000', '#ffffff'),
    grey: mono('#2e2e2e', '#8e8e8e'),
    light: mono('#ffffff', '#000000'),
    blue: { bg: '#2b00ff', road: '#ecafd2', rider: '#ffbde3', bike: '#ffbde3', wheels: '#ffbde3' },
    red: { bg: '#000000', road: '#ff0000', rider: '#a8a8a8', bike: '#9c9c9c', wheels: '#a3a3a3' },
  };
  let theme = store.get('theme', 'dark');
  if (!THEMES[theme]) theme = 'dark';
  // colours picked by hand in the panel (a test for now): rider, bike, wheels, road, bg; null = theme
  let custom = store.get('colors', null);
  let seed = 1;                                  // the first track is always the same one

  // ---------------------------------------------------------------- canvas
  const canvas = document.getElementById('game');
  const mainCtx = canvas.getContext('2d');
  let ctx = mainCtx;                             // the drawing code below draws into ctx (main or preview)
  let zoom = Math.max(60, Math.min(160, Number(store.get('zoom', 100)) || 100));
  let W = 0, H = 0, dpr = 1, S = 1;              // CSS size, pixel ratio, world → screen scale
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    // landscape: ~1300 px of track across; portrait phones (the main way to play): ~440 px;
    // then the zoom slider (60–160 %, bigger = closer)
    S = H > W ? W / 440 : Math.min(W / 900, H / 530);
    S = Math.max(0.3, S) * (zoom / 100);
  }
  window.addEventListener('resize', resize);
  resize();

  // ---------------------------------------------------------------- track
  function rng(a) {
    return () => {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // a phrase → a number (the same phrase always gives the same track)
  function hashText(s) {
    let h = 2166136261;
    for (const ch of s.toUpperCase()) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619); }   // "ride" = "RIDE"
    return 1 + ((h >>> 0) % 1000000);
  }

  // Random track from a seed, or, with a phrase, a track spelled by it: every letter is one
  // piece of road (its code picks which: jump, bumps, step up, cliff, slope up, slope down),
  // a space is a flat stretch; the phrase repeats until the track is long enough. The sizes
  // still vary, but from the phrase itself, so the same words always give the same track.
  const KINDS = ['jump', 'bumps', 'step', 'cliff', 'up', 'down'];
  function makeTrack(seedValue, phrase = '') {
    const chars = [...phrase.toUpperCase()];
    const fromText = phrase.trim().length > 0;
    const rnd = rng((fromText ? hashText(phrase) : seedValue) * 7919 + 13);
    let ci = 0;
    const pts = [];
    let x = -500, y = 0;
    const add = (px, py) => { pts.push({ x: px, y: py }); x = px; y = py; };
    add(-500, 0);
    add(450, 0);                                         // flat start
    while (x < TRACK_LENGTH) {
      const pull = Math.max(-1, Math.min(1, y / 350));   // drift back toward the start height
      let kind;
      if (fromText) {
        const ch = chars[ci++ % chars.length];
        if (!ch.trim()) { add(x + 60 + rnd() * 60, y); continue; }   // a space: flat
        kind = KINDS[ch.codePointAt(0) % KINDS.length];
        // do not climb or fall forever: turn a slope / cliff around far from the start height
        if (kind === 'up' && y < -450) kind = 'down';
        else if ((kind === 'down' || kind === 'cliff') && y > 450) kind = 'up';
      } else {
        const r = rnd();
        kind = r < 0.16 ? 'jump' : r < 0.27 ? 'bumps' : r < 0.35 ? 'step' : r < 0.42 ? 'cliff'
          : rnd() < 0.5 + pull * 0.4 ? 'up' : 'down';
      }
      // only straight lines: every feature is a few straight segments
      if (kind === 'jump') {                                    // a straight ramp and a drop: a jump
        const len = 140 + rnd() * 100, h = Math.min(40 + rnd() * 70, len * 0.5);   // ≤ ~27°
        add(x + len, y - h);
        add(x + 22, y + h * (0.8 + 0.8 * rnd()));
        add(x + 140, y);
      } else if (kind === 'bumps') {                     // small bumps
        const n = 3 + Math.floor(rnd() * 4), w = 28 + rnd() * 18, hb = 9 + rnd() * 12;
        for (let i = 0; i < n; i++) { add(x + w / 2, y - hb); add(x + w / 2, y + hb); }
      } else if (kind === 'step') {                      // a step up
        const h = 12 + rnd() * 18;                       // a short steep ramp, not a wall: a wheel
        add(x + h * 1.3, y - h);                         // cannot roll up a vertical step
        add(x + 110, y);
      } else if (kind === 'cliff') {                     // a cliff down
        const h = 80 + rnd() * 90;
        add(x + 60, y);
        add(x + 14, y + h);
        add(x + 160, y);
      } else {                                           // a straight slope up or down, then flat
        const len = 180 + rnd() * 300;
        const dy = Math.min(40 + rnd() * 160, len * 0.55) * (kind === 'up' ? -1 : 1);   // ≤ ~29°
        add(x + len, y + dy);
        add(x + 50 + rnd() * 130, y);
      }
    }
    add(x + 120, y);
    const finishX = x;
    add(x + 900, y);                                     // room to roll after the finish
    return { pts, finishX };
  }

  // a quad under every segment, pushed straight down: the top edges meet exactly (wheels do not
  // catch) and nothing sticks out above the line. (Pushing along the segment's normal made the
  // quad of a steep drop poke out above the ramp before it — an invisible wall.)
  function groundBodies(pts) {
    const out = [];
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      if (q.x - p.x < 0.5) continue;                      // the track always goes to the right
      const T = 400;
      const verts = [p, q, { x: q.x, y: q.y + T }, { x: p.x, y: p.y + T }];
      const c = Vertices.centre(verts);
      out.push(Bodies.fromVertices(c.x, c.y, [verts], { isStatic: true, friction: 0.95, frictionStatic: 0.6, label: 'ground' }));
    }
    return out;
  }

  // ---------------------------------------------------------------- bike
  // Local frame coordinates (x forward, y down, origin = the middle of the frame part)
  const BASE_LEAN = 0.32;                  // the rider leans forward a little
  const RIDER_LEAN_FWD = 0.5, RIDER_LEAN_BACK = 0.4;   // extra bend while leaning, radians
  function geometry(p) {
    const b = p.base, rest = p.susp + 8;
    const g = {
      rest,
      rearWheel: { x: -b / 2, y: rest },
      frontWheel: { x: b / 2, y: rest },
      pivot: { x: -b * 0.2, y: 2 },        // swingarm pivot
      steer: { x: b * 0.3, y: -12 },       // steering head
      bar: { x: b * 0.22, y: -28 },        // handlebar
      seat: { x: -b * 0.12, y: -10 },
      peg: { x: b * 0.02, y: 10 },
    };
    g.hip = { x: g.seat.x, y: g.seat.y - 3 };
    Object.assign(g, pose(g, p, 0));
    return g;
  }
  // shoulder and head for a lean of the upper body (0 = sitting, > 0 forward, < 0 back)
  function pose(g, p, lean) {
    const a = BASE_LEAN + lean, sx = Math.sin(a), sy = -Math.cos(a);
    const shoulder = { x: g.hip.x + p.body * sx, y: g.hip.y + p.body * sy };
    return { shoulder, headC: { x: shoulder.x + (p.head + 3) * sx, y: shoulder.y + (p.head + 3) * sy } };
  }

  // A wheel is one letter (drawn as big as the wheel) or a word (its letters around the rim,
  // like the writing on a tyre). d = the wheel's diameter, angle = how far it has turned.
  function paintWheel(text, x, y, d, angle) {
    const chars = [...text];
    if (chars.length <= 1) { glyph(chars[0] || 'O', x, y, d, angle, 600); return; }
    const n = chars.length, h = d * Math.min(0.36, 3.2 / (n + 4)), rr = d / 2 - h / 2;
    for (let i = 0; i < n; i++) {
      const a = angle + (i * 2 * Math.PI) / n;   // tops of the letters point outward
      glyph(chars[i], x + Math.sin(a) * rr, y - Math.cos(a) * rr, h, a, 700);
    }
  }

  // The wheel's outline = the convex hull of what paintWheel draws: "O" rolls, "H" is a square
  // wheel, "A" a triangle, "GO" a lens, a long word nearly a circle. Measured once per text on a
  // small canvas, in units of the wheel's diameter, around the point paintWheel draws at.
  const hullCache = new Map();
  function letterHull(ch) {
    const key = params.font + '|' + ch;
    if (hullCache.has(key)) return hullCache.get(key);
    const N = 240, c = document.createElement('canvas');
    c.width = c.height = N;
    const g = c.getContext('2d', { willReadFrequently: true });
    const keep = ctx;
    ctx = g;
    paintWheel(ch, N / 2, N / 2, 100, 0);
    ctx = keep;
    const px = g.getImageData(0, 0, N, N).data, pts = [];
    for (let y = 0; y < N; y++) {
      let x0 = -1, x1 = -1;
      for (let x = 0; x < N; x++) if (px[(y * N + x) * 4 + 3] > 110) { if (x0 < 0) x0 = x; x1 = x; }
      if (x0 >= 0) pts.push({ x: x0, y }, { x: x0, y: y + 1 }, { x: x1 + 1, y }, { x: x1 + 1, y: y + 1 });
    }
    let hull = null;
    if (pts.length >= 8) {
      hull = simplify(convexHull(pts), 28).map((p) => ({ x: (p.x - N / 2) / 100, y: (p.y - N / 2) / 100 }));
      const xs = hull.map((p) => p.x), ys = hull.map((p) => p.y);
      // a hair-thin letter ("I", "|") would be a stick, not a wheel: give it some thickness
      if (Math.max(...xs) - Math.min(...xs) < 0.12 || Math.max(...ys) - Math.min(...ys) < 0.12) hull = null;
    }
    hullCache.set(key, hull);
    return hull;
  }
  function convexHull(points) {          // monotone chain
    const p = points.slice().sort((a, b) => a.x - b.x || a.y - b.y);
    const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
    const lo = [], up = [];
    for (const q of p) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
    for (let i = p.length - 1; i >= 0; i--) { const q = p[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
    return lo.slice(0, -1).concat(up.slice(0, -1));
  }
  // drop the corners that matter least (smallest triangle with their neighbours) down to max
  function simplify(poly, max) {
    const p = poly.slice();
    const area = (i) => {
      const a = p[(i + p.length - 1) % p.length], b = p[i], c = p[(i + 1) % p.length];
      return Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) / 2;
    };
    while (p.length > 3) {
      let best = 0, bestA = Infinity;
      for (let i = 0; i < p.length; i++) { const a = area(i); if (a < bestA) { bestA = a; best = i; } }
      if (p.length <= max && bestA > 4) break;
      p.splice(best, 1);
    }
    return p;
  }
  // the closest edge / the farthest corner, seen from the centre of the shape (circle = 1)
  function roundness(poly) {
    const c = Vertices.centre(poly);
    let minR = Infinity, maxR = 0;
    for (let i = 0; i < poly.length; i++) {
      const a = { x: poly[i].x - c.x, y: poly[i].y - c.y }, q = poly[(i + 1) % poly.length], b = { x: q.x - c.x, y: q.y - c.y };
      maxR = Math.max(maxR, Math.hypot(a.x, a.y));
      minR = Math.min(minR, Math.abs(a.x * b.y - a.y * b.x) / (Math.hypot(b.x - a.x, b.y - a.y) || 1));
    }
    return minR / (maxR || 1);
  }
  // the wheel for the current settings: outline around the axle, where the letter is drawn
  // relative to the axle, and the farthest point (to put the bike on the ground at the start)
  function wheelShape(p, r) {
    const hull = letterHull(p.tWheel || 'O'), d = r * 2;
    if (!hull) return { r, verts: null, ink: { x: 0, y: 0 }, maxR: r, grip: 1 };
    const v = hull.map((q) => ({ x: q.x * d, y: q.y * d }));
    const c = Vertices.centre(v);
    const verts = v.map((q) => ({ x: q.x - c.x, y: q.y - c.y }));
    const maxR = Math.max(...verts.map((q) => Math.hypot(q.x, q.y)));
    // the engine pushes less through a wheel with corners, so square wheels are really harder.
    // Measured against the "O" of the same font (a blackletter "O" is pointy too, but it is
    // still the round wheel of that font): Inter "O" 1, "H" ~0.7, "A" ~0.6
    const oHull = letterHull('O'), ref = oHull ? roundness(oHull) : 0.85;
    const grip = Math.max(0.4, Math.min(1, roundness(verts) / Math.max(0.3, ref)));
    return { r, verts, ink: { x: -c.x, y: -c.y }, maxR, grip };
  }

  let engine, track, bike;
  let crashed = false, finished = false, started = false, runStart = 0, runTime = 0;
  let riderLean = 0;                         // drawn lean of the rider, eases toward the lean keys

  function buildBike(x, y) {
    const p = params, g = geometry(p);
    const group = Body.nextGroup(true);      // the bike's parts never collide with each other
    const frame = Bodies.rectangle(x, y, p.base * 0.7, 12, { density: 0.004, collisionFilter: { group }, label: 'frame' });
    // the head is a sensor (weight only): the crash is checked against the drawn head, which leans
    const head = Bodies.circle(x + g.headC.x, y + g.headC.y, p.head, { density: 0.0006, isSensor: true, collisionFilter: { group }, label: 'head' });
    const chassis = Body.create({ parts: [frame, head], collisionFilter: { group }, friction: 0.5 });

    const wheelOpts = { friction: 0.95, frictionStatic: 0.6, restitution: 0.05, density: 0.0007, collisionFilter: { group }, label: 'wheel' };
    const makeWheel = (wx, wy, shape) => {
      const w = shape.verts
        ? Bodies.fromVertices(wx, wy, [shape.verts.map((q) => ({ x: wx + q.x, y: wy + q.y }))], wheelOpts)
        : Bodies.circle(wx, wy, shape.r, wheelOpts);
      Body.setPosition(w, { x: wx, y: wy });
      // the same weight as a round wheel of this size, whatever the letter: only the shape changes
      Body.setMass(w, 0.0007 * Math.PI * shape.r * shape.r);
      w.shape = shape;
      return w;
    };
    // the axles stay level; a smaller wheel just hangs lower on its spring and the frame tilts
    const rear = makeWheel(x + g.rearWheel.x, y + g.rearWheel.y, wheelShape(p, p.wheelR));
    const front = makeWheel(x + g.frontWheel.x, y + g.frontWheel.y, wheelShape(p, p.wheelF));

    // each wheel hangs on two springs: one straight above it (the suspension) and one toward the
    // middle of the frame (keeps it from swinging back and forth)
    const springs = [];
    for (const [wheel, wl] of [[rear, g.rearWheel], [front, g.frontWheel]]) {
      const anchors = [
        { a: { x: wl.x, y: 0 }, stiffness: 0.2, damping: 0.14 },
        { a: { x: wl.x * 0.15, y: 0 }, stiffness: 0.45, damping: 0.1 },
      ];
      for (const an of anchors) {
        const ax = x + an.a.x, ay = y + an.a.y;
        springs.push(Constraint.create({
          bodyA: chassis, pointA: { x: ax - chassis.position.x, y: ay - chassis.position.y },
          bodyB: wheel, length: Math.hypot(wheel.position.x - ax, wheel.position.y - ay),
          stiffness: an.stiffness, damping: an.damping,
        }));
      }
    }
    return { chassis, frame, head, rear, front, springs, g, maxR: Math.max(rear.shape.maxR, front.shape.maxR) };
  }

  function startRun() {
    engine = Engine.create({ gravity: { x: 0, y: 1, scale: 0.0012 } });
    engine.positionIterations = 10;
    engine.velocityIterations = 10;
    engine.constraintIterations = 6;
    track = makeTrack(seed, params.tTrack);
    Composite.add(engine.world, groundBodies(track.pts));
    const g = geometry(params), maxR = Math.max(wheelShape(params, params.wheelR).maxR, wheelShape(params, params.wheelF).maxR);
    bike = buildBike(120, -(g.rest + maxR) - 3);
    Composite.add(engine.world, [bike.chassis, bike.rear, bike.front, ...bike.springs]);
    crashed = false; finished = false; started = false; runTime = 0; riderLean = 0;
    camX = bike.chassis.position.x; camY = bike.chassis.position.y; look = 0;
    hideMessage();
  }

  // where the drawn head is now, in the world
  function headWorld() {
    const { frame, chassis, g } = bike;
    const h = pose(g, params, riderLean).headC, c = Math.cos(chassis.angle), s = Math.sin(chassis.angle);
    return { x: frame.position.x + h.x * c - h.y * s, y: frame.position.y + h.x * s + h.y * c };
  }
  // does a circle touch the track line (or is it under it)?
  function hitsGround(pt, r) {
    const pts = track.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      if (b.x < pt.x - r || a.x > pt.x + r) continue;
      const dx = b.x - a.x, dy = b.y - a.y, L = dx * dx + dy * dy || 1;
      const t = Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / L));
      if (Math.hypot(a.x + dx * t - pt.x, a.y + dy * t - pt.y) < r) return true;
    }
    return pt.y > groundY(pt.x);
  }

  function crash(why) {
    if (crashed || finished) return;
    crashed = true;
    showMessage(`<b>ouch</b>${why}<br><button class="pill" data-act="restart">↺ again</button>`);
  }

  // ---------------------------------------------------------------- input
  const controls = { gas: false, brake: false, back: false, fwd: false };
  const input = controls;
  const KEYS = {
    ArrowUp: 'gas', KeyW: 'gas', ArrowDown: 'brake', KeyS: 'brake',
    ArrowLeft: 'back', KeyA: 'back', ArrowRight: 'fwd', KeyD: 'fwd',
  };
  window.addEventListener('keydown', (e) => {
    if (e.target && /input|textarea/i.test(e.target.tagName)) return;
    if (KEYS[e.code]) { input[KEYS[e.code]] = true; e.preventDefault(); }
    if (e.code === 'KeyR') startRun();
  });
  window.addEventListener('keyup', (e) => { if (KEYS[e.code]) input[KEYS[e.code]] = false; });
  window.addEventListener('blur', () => { for (const k in input) input[k] = false; });

  // touch buttons: several can be held at once (gas + lean)
  document.querySelectorAll('.tbtn').forEach((b) => {
    const key = b.dataset.key;
    const set = (v) => { input[key] = v; b.classList.toggle('down', v); };
    b.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      try { b.setPointerCapture(e.pointerId); } catch { /* synthetic events */ }
      set(true);
    });
    ['pointerup', 'pointercancel', 'lostpointercapture'].forEach((ev) => b.addEventListener(ev, () => set(false)));
    b.addEventListener('contextmenu', (e) => e.preventDefault());
  });
  const touchDevice = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  document.getElementById('touch').classList.toggle('hidden', !touchDevice);
  document.getElementById('keys-hint').classList.toggle('hidden', touchDevice);

  // ---------------------------------------------------------------- physics step
  // is this wheel on the ground right now (an active contact with the track)?
  function touching(body) {
    for (const pair of engine.pairs.list) {
      if (!pair.isActive) continue;
      if ((pair.bodyA === body && pair.bodyB.label === 'ground') || (pair.bodyB === body && pair.bodyA.label === 'ground')) return true;
    }
    return false;
  }

  // push one wheel down and lift the other along the frame's "up": no net force, just a turn.
  // f > 0 = weight forward (nose down), f < 0 = weight back (nose up)
  function weightShift(f) {
    const { chassis, rear, front } = bike;
    const a = chassis.angle, upX = Math.sin(a), upY = -Math.cos(a);
    Body.applyForce(front, front.position, { x: -upX * f, y: -upY * f });
    Body.applyForce(rear, rear.position, { x: upX * f, y: upY * f });
  }

  const IDLE = { gas: false, brake: false, back: false, fwd: false };
  function step() {
    const { chassis, rear, front } = bike;
    const alive = !crashed && !finished;
    const input = customizing ? IDLE : controls;
    if (alive && (input.gas || input.brake || input.back || input.fwd) && !started) {
      started = true;
      runStart = performance.now();
    }
    if (alive && input.gas) {
      // top spin: bigger wheels go a bit faster
      const top = 0.5 * Math.sqrt(24 / params.wheelR);   // the rear wheel drives
      Body.setAngularVelocity(rear, Math.min(rear.angularVelocity + 0.03, top));
      // the engine: while the back wheel touches the ground it pushes the bike along the frame
      // (wheel friction alone is too weak in matter.js to climb a hill)
      if (touching(rear)) {
        const a = chassis.angle, fx = Math.cos(a), fy = Math.sin(a);
        const speed = chassis.velocity.x * fx + chassis.velocity.y * fy;
        if (speed < top * params.wheelR) {
          const f = TUNE.engine * rear.shape.grip * (chassis.mass + rear.mass + front.mass);
          Body.applyForce(rear, rear.position, { x: fx * f, y: fy * f });
        }
        // the engine also lifts the front (a wheelie): lean forward to keep it down
        weightShift(-TUNE.wheelie);
      }
    }
    if (alive && input.brake) {
      Body.setAngularVelocity(rear, rear.angularVelocity * 0.8);
      Body.setAngularVelocity(front, front.angularVelocity * 0.8);
    }
    // lean = moving your weight: on the ground this pops a wheelie or a stoppie,
    // in the air it turns the bike for the landing
    const lean = alive ? (input.fwd ? 1 : 0) - (input.back ? 1 : 0) : 0;
    if (lean) {
      weightShift(TUNE.lean * lean);
      const av = chassis.angularVelocity + lean * TUNE.leanSpin;
      Body.setAngularVelocity(chassis, Math.max(-0.12, Math.min(0.12, av)));
    }
    Engine.update(engine, STEP);
    // the rider bends forward / back with the lean keys (drawn; the head follows for the crash)
    const target = lean > 0 ? RIDER_LEAN_FWD : lean < 0 ? -RIDER_LEAN_BACK : 0;
    riderLean += (target - riderLean) * 0.2;
    if (alive && hitsGround(headWorld(), params.head * 0.95)) crash('landed on the head');

    if (started && alive) runTime = performance.now() - runStart;
    if (alive && chassis.position.x > track.finishX) finish();
    if (alive && chassis.position.y > 2500) crash('fell off the world');
  }

  function finish() {
    finished = true;
    const key = params.tTrack.trim() ? 'best.t' + hashText(params.tTrack) : 'best.' + seed;
    const best = store.get(key, null);
    const isBest = best == null || runTime < best;
    if (isBest) store.set(key, runTime);
    showMessage(`<b>${fmt(runTime)}</b>${isBest ? 'best time on this track' : 'best ' + fmt(best)}<br>`
      + `<button class="pill" data-act="restart">↺ again</button> <button class="pill" data-act="track">new track</button>`);
  }

  function fmt(ms) {
    const s = ms / 1000;
    return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  }

  // ---------------------------------------------------------------- drawing
  let camX = 0, camY = 0, look = 0;           // look = how far ahead of the bike the camera looks
  const metricsCache = new Map();
  function inkBox(ch, weight) {
    const key = params.font + '|' + weight + ch;
    if (!metricsCache.has(key)) {
      ctx.save();
      ctx.font = fontCSS(weight, 100);
      const m = ctx.measureText(ch);
      ctx.restore();
      metricsCache.set(key, {
        l: m.actualBoundingBoxLeft || 0, r: m.actualBoundingBoxRight || m.width,
        a: m.actualBoundingBoxAscent || 72, d: m.actualBoundingBoxDescent || 0,
      });
    }
    return metricsCache.get(key);
  }
  // a letter whose ink is `height` px tall, centred on (x, y), turned by `angle`
  function glyph(ch, x, y, height, angle, weight = 700) {
    if (!ch || !ch.trim()) return;
    const m = inkBox(ch, weight);
    const ink = Math.max(1, m.a + m.d);
    const size = (100 * height) / ink, k = size / 100;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    ctx.font = fontCSS(weight, size);
    ctx.fillText(ch, -((m.r - m.l) / 2) * k, ((m.a - m.d) / 2) * k);
    ctx.restore();
  }
  // letters of `text` laid along the line p → q (a part of the frame or a limb)
  function bone(p, q, text, counter, size = LETTER, weight = 700) {
    const dx = q.x - p.x, dy = q.y - p.y, len = Math.hypot(dx, dy);
    if (!text || len < 1) return;
    const n = Math.max(1, Math.round(len / (size * 0.85)));
    const ang = Math.atan2(dy, dx);
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const ch = text[counter.i++ % text.length];
      glyph(ch, p.x + dx * t, p.y + dy * t, size, ang, weight);
    }
  }
  // two-bone limb from a to b with segments of len / 2; bend = +1 / −1 picks the side of the joint
  function limb(a, b, len, bend) {
    const dx = b.x - a.x, dy = b.y - a.y, d = Math.hypot(dx, dy) || 1, s = len / 2;
    if (d >= len - 0.01) {
      return { joint: { x: a.x + (dx / d) * s, y: a.y + (dy / d) * s }, end: { x: a.x + (dx / d) * len, y: a.y + (dy / d) * len } };
    }
    const h = Math.sqrt(Math.max(0, s * s - (d / 2) * (d / 2)));
    return { joint: { x: (a.x + b.x) / 2 - (dy / d) * h * bend, y: (a.y + b.y) / 2 + (dx / d) * h * bend }, end: b };
  }

  function drawBike(col) {
    const { chassis, frame, rear, front, g } = bike;
    const ang = chassis.angle, c = Math.cos(ang), s = Math.sin(ang);
    const toW = (pt) => ({ x: frame.position.x + pt.x * c - pt.y * s, y: frame.position.y + pt.x * s + pt.y * c });
    const P = {};
    for (const k of ['pivot', 'steer', 'bar', 'seat', 'peg', 'hip']) P[k] = toW(g[k]);
    const body = pose(g, params, riderLean);
    P.shoulder = toW(body.shoulder);
    P.head = toW(body.headC);
    // the swingarm and the fork stop at the rim, not in the middle of the wheel letter
    const toRim = (from, w) => {
      const dx = w.position.x - from.x, dy = w.position.y - from.y, d = Math.hypot(dx, dy) || 1;
      const k = Math.max(0, d - w.shape.r * 0.75) / d;
      return { x: from.x + dx * k, y: from.y + dy * k };
    };

    // frame: swingarm, top, fork, bar — letters of the "bike" text, bold and a little dimmer
    ctx.fillStyle = col.bike;
    ctx.globalAlpha = col.bike === col.rider ? 0.78 : 1;   // one colour for all: the frame a bit dimmer
    const fc = { i: 0 };
    const frameText = params.tFrame || ' ';
    bone(P.pivot, toRim(P.pivot, rear), frameText, fc, LETTER, 800);
    bone(P.pivot, P.steer, frameText, fc, LETTER, 800);
    bone(P.steer, toRim(P.steer, front), frameText, fc, LETTER, 800);
    bone(P.steer, P.bar, frameText, fc, LETTER * 0.85, 800);
    ctx.globalAlpha = 1;

    // wheels: the letter is the wheel's real outline and turns around the axle; "+" marks the axle
    ctx.fillStyle = col.wheels;
    for (const w of [rear, front]) {
      const wc = Math.cos(w.angle), ws = Math.sin(w.angle), o = w.shape.ink, r = w.shape.r;
      paintWheel(params.tWheel || 'O', w.position.x + o.x * wc - o.y * ws, w.position.y + o.x * ws + o.y * wc, r * 2, w.angle);
      glyph('+', w.position.x, w.position.y, r * 0.5, w.angle, 600);
    }

    // rider: legs to the peg, body, arms to the bar, head — letters of the "rider" text
    ctx.fillStyle = col.rider;
    const rc = { i: 0 };
    const riderText = params.tRider || ' ';
    const leg = limb(P.hip, P.peg, params.legs, -1);   // knee forward
    bone(P.hip, leg.joint, riderText, rc, LETTER, 600);
    bone(leg.joint, leg.end, riderText, rc, LETTER, 600);
    bone(P.hip, P.shoulder, riderText, rc, LETTER, 600);
    const arm = limb(P.shoulder, P.bar, params.arms, 1); // elbow down
    bone(P.shoulder, arm.joint, riderText, rc, LETTER, 600);
    bone(arm.joint, arm.end, riderText, rc, LETTER, 600);
    glyph(params.tHead || 'o', P.head.x, P.head.y, params.head * 2, ang + riderLean, 700);
  }

  // The road: "lines" = the track line; "blocks" = every straight piece as a slab seen at an angle
  // (the line + the same line pushed back by DEPTH, joined at the corners); "text" = a sentence
  // painted along the road, every letter whole, lying on the road under it (see roadText).
  // how far "back" the road goes: params.roadDepth world px at params.roadAngle degrees
  // (0 = to the right, 90 = straight up, 180 = to the left); the sliders under "track"
  let DEPTH = { x: 46, y: -36 }, DEPTH_LEN = 58;
  function updateDepth() {
    const a = (params.roadAngle * Math.PI) / 180;
    DEPTH_LEN = params.roadDepth;
    DEPTH = { x: Math.cos(a) * DEPTH_LEN, y: -Math.sin(a) * DEPTH_LEN };
  }
  function drawTrack(x0, x1, Z, col) {
    const style = params.trackStyle, pts = track.pts;
    updateDepth();
    ctx.strokeStyle = col.road;
    ctx.lineWidth = 2 / Z;
    if (style === 'blocks' || style === 'text') {
      ctx.lineJoin = 'miter';
      // offset slides the slab toward the front, so the bike rides inside it, not on its front edge
      const k = params.roadOffset / 100, bx = -DEPTH.x * k, by = -DEPTH.y * k;
      if (style === 'text') { roadText(x0, x1, bx, by, col); return; }
      for (let i = 0; i < pts.length - 1; i++) {
        const p = { x: pts[i].x + bx, y: pts[i].y + by }, q = { x: pts[i + 1].x + bx, y: pts[i + 1].y + by };
        if (Math.max(q.x, q.x + DEPTH.x) < x0) continue;
        if (Math.min(p.x, p.x + DEPTH.x) > x1) break;
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(q.x, q.y);
        ctx.lineTo(q.x + DEPTH.x, q.y + DEPTH.y);
        ctx.lineTo(p.x + DEPTH.x, p.y + DEPTH.y);
        ctx.closePath();
        ctx.fillStyle = col.bg;
        ctx.fill();
        ctx.stroke();
      }
      return;
    }
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let on = false;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i], n = pts[i + 1];
      if (n && n.x < x0) continue;
      if (p.x > x1) { if (on) ctx.lineTo(p.x, p.y); break; }
      if (!on) { ctx.moveTo(p.x, p.y); on = true; } else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
  }

  // The road text, repeated exactly as typed ("HEY" → HEYHEYHEY), placed by x: a letter as wide as
  // w covers the road from x to x + w. It is drawn whole (never cut) on a straight line fitted to
  // the road under it, so zigzag bumps do not chop it into slivers; the tilt is clamped to ±0.6
  // (the steepest slopes), so it does not stand up on a cliff wall. x runs along that line, "up"
  // runs back along DEPTH: the letters lie on the road and lean with it.
  let textLayout = null;
  const TEXT_MAX_SLOPE = 0.6;
  function roadText(x0, x1, bx, by, col) {
    const text = params.tTrack || '';
    if (!text.trim()) return;
    const font = fontCSS(800, DEPTH_LEN * 1.15);
    if (!textLayout || textLayout.text !== text || textLayout.font !== font) {
      ctx.save();
      ctx.font = font;
      const offs = [], widths = [];
      let x = 0;
      for (const ch of text) { const w = ctx.measureText(ch).width; offs.push(x); widths.push(w); x += w; }
      ctx.restore();
      textLayout = { text, font, chars: [...text], offs, widths, total: Math.max(1, x), wmax: Math.max(...widths) };
    }
    const L = textLayout, pts = track.pts, start = pts[0].x, end = pts[pts.length - 1].x;
    const margin = L.wmax + Math.abs(DEPTH.x) + Math.abs(bx);   // letters lean out of their x range
    const from = Math.max(start, x0 - margin), to = Math.min(end, x1 + margin);
    let seg = 0;                                     // the samples go left to right: walk the points once
    const yAt = (x) => {
      while (seg < pts.length - 2 && pts[seg + 1].x < x) seg++;
      const p = pts[seg], q = pts[seg + 1];
      return p.y + (q.y - p.y) * ((x - p.x) / ((q.x - p.x) || 1));
    };
    ctx.save();
    ctx.font = L.font;
    const baseT = ctx.getTransform();
    ctx.fillStyle = col.road;
    const up = { x: -DEPTH.x / DEPTH_LEN, y: -DEPTH.y / DEPTH_LEN }, base = -DEPTH_LEN * 0.08, N = 6;
    for (let r = Math.floor((from - start - L.wmax) / L.total); start + r * L.total <= to; r++) {
      for (let j = 0; j < L.chars.length; j++) {
        const a = start + r * L.total + L.offs[j], w = L.widths[j];
        if (a + w < from || a > to || !L.chars[j].trim()) continue;
        // least-squares line through N points of the road under the letter
        let sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (let i = 0; i < N; i++) {
          const x = a + (w * i) / (N - 1), y = yAt(Math.min(end, Math.max(start, x)));
          sx += x; sy += y; sxx += x * x; sxy += x * y;
        }
        const mx = sx / N, my = sy / N, vx = sxx / N - mx * mx;
        const m = Math.max(-TEXT_MAX_SLOPE, Math.min(TEXT_MAX_SLOPE, vx > 1e-6 ? (sxy / N - mx * my) / vx : 0));
        ctx.setTransform(baseT);
        // x axis = (1, m): the letter keeps its width in x, so neighbours meet even on slopes
        ctx.transform(1, m, up.x, up.y, a + bx, my + m * (a - mx) + by);
        ctx.fillText(L.chars[j], 0, base);
      }
    }
    ctx.restore();
  }

  // start / finish: a chequered strip lying on the road at x (3 squares wide, as many deep as the
  // road), and the word painted on the road next to it like the road text: the letters fill the
  // road's depth and are stretched along it. after = the word comes after the strip (START),
  // otherwise before it (FINISH, read while riding up to it). Lines have no road surface: there
  // the strip lies back from the line at the default angle, 90 deep.
  function drawFlag(x, label, col, Z, after) {
    updateDepth();
    const lines = params.trackStyle === 'lines';
    const a = ((lines ? DEFAULTS.roadAngle : params.roadAngle) * Math.PI) / 180;
    const len = lines ? 90 : DEPTH_LEN;
    const D = { x: Math.cos(a) * len, y: -Math.sin(a) * len };
    const k = lines ? 0 : params.roadOffset / 100;
    const P = { x: x - D.x * k, y: groundY(x) - D.y * k };
    const at = (u, t) => ({ x: P.x + u + D.x * t, y: P.y + D.y * t });
    const quad = (u0, u1, t0, t1) => {
      const p = at(u0, t0), q = at(u1, t0), r = at(u1, t1), s = at(u0, t1);
      ctx.beginPath(); ctx.moveTo(p.x, p.y); ctx.lineTo(q.x, q.y); ctx.lineTo(r.x, r.y); ctx.lineTo(s.x, s.y); ctx.closePath();
    };
    const rows = Math.max(3, Math.min(40, Math.round(len / 12))), cell = Math.max(6, len / rows), w = cell * 3;
    // the word: as tall as the road is deep (like the road text), stretched 1.4× along the road
    ctx.font = fontCSS(800, len * 1.15);
    const stretch = 1.4, tw = ctx.measureText(label).width * stretch, gap = cell;
    const u0 = after ? w + gap : -gap - tw;
    if (params.trackStyle === 'text') {            // clear the road text under the strip and the word
      quad(Math.min(0, u0) - gap / 2, Math.max(w, u0 + tw) + gap / 2, 0, 1);
      ctx.fillStyle = col.bg;
      ctx.fill();
    }
    quad(0, w, 0, 1);
    ctx.fillStyle = col.bg;
    ctx.fill();
    ctx.fillStyle = col.road;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < 3; c++) {
        if ((r + c) % 2) continue;
        quad(c * cell, (c + 1) * cell, r / rows, (r + 1) / rows);
        ctx.fill();
      }
    }
    quad(0, w, 0, 1);
    ctx.strokeStyle = col.road;
    ctx.lineWidth = 2 / Z;
    ctx.stroke();
    ctx.save();
    const o = at(u0, 0);
    ctx.transform(stretch, 0, -D.x / len, -D.y / len, o.x, o.y);
    ctx.fillText(label, 0, -len * 0.08);
    ctx.restore();
  }

  // just in front of the front wheel at the start, so it is seen from the first frame
  const START_FLAG = () => 120 + params.base / 2 + params.wheelF + 30;

  function colors() {
    const c = custom || THEMES[theme];
    return { ...c, fg: c.road, bar: hexA(c.road, 0.3) };
  }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }

  function render() {
    const { fg, bg, bar } = colors();
    const vx = W / 2, vy = H * (H > W ? 0.6 : 0.56), Z = S;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate(vx, vy);
    ctx.scale(Z, Z);
    ctx.translate(-camX, -camY);
    drawTrack(camX - vx / Z - 60, camX + (W - vx) / Z + 60, Z, colors());

    // start and finish: a chequered strip across the road, its name stretched along it
    drawFlag(START_FLAG(), 'START', colors(), Z, true);
    drawFlag(track.finishX, 'FINISH', colors(), Z, false);

    drawBike(colors());
    ctx.restore();

    // progress bar along the bottom edge
    const prog = Math.max(0, Math.min(1, bike.chassis.position.x / track.finishX));
    ctx.fillStyle = bar;
    ctx.fillRect(0, H - 3, W, 3);
    ctx.fillStyle = fg;
    ctx.fillRect(0, H - 3, W * prog, 3);
  }

  // the bike close up in the little window on top of the settings
  const previewCanvas = document.getElementById('preview');
  const previewCtx = previewCanvas.getContext('2d');
  function renderPreview() {
    const r = previewCanvas.getBoundingClientRect();
    if (r.width < 10 || r.height < 10) return;
    const pw = Math.round(r.width * dpr), ph = Math.round(r.height * dpr);
    if (previewCanvas.width !== pw || previewCanvas.height !== ph) { previewCanvas.width = pw; previewCanvas.height = ph; }
    const { fg, bg } = colors(), b = bikeBox(), ch = bike.chassis;
    const Z = Math.min(4, (r.width * 0.72) / b.w, (r.height * 0.72) / b.h);
    const cx = ch.position.x + b.cx, cy = ch.position.y + b.cy;
    ctx = previewCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, r.width, r.height);
    ctx.save();
    ctx.translate(r.width / 2, r.height / 2);
    ctx.scale(Z, Z);
    ctx.translate(-cx, -cy);
    drawTrack(cx - r.width / (2 * Z) - 20, cx + r.width / (2 * Z) + 20, Z, colors());
    drawBike(colors());
    ctx.restore();
    ctx = mainCtx;
  }
  // the bike and the rider around the frame's middle: size and centre offset, world px
  function bikeBox() {
    const g = bike.g, p = params, R = bike.maxR;
    const t = Math.min(g.headC.y - p.head, g.shoulder.y, g.bar.y), btm = g.rest + R;
    return { w: p.base + 2 * R, h: btm - t, cx: 0, cy: (t + btm) / 2 };
  }

  function groundY(x) {
    const pts = track.pts;
    for (let i = 0; i < pts.length - 1; i++) {
      if (pts[i + 1].x >= x) {
        const p = pts[i], q = pts[i + 1], t = (x - p.x) / ((q.x - p.x) || 1);
        return p.y + (q.y - p.y) * t;
      }
    }
    return 0;
  }

  // ---------------------------------------------------------------- loop
  let customizing = false, acc = 0, last = performance.now();
  const clock = document.getElementById('clock');
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(100, now - last);
    last = now;
    acc += dt;
    let n = 0;
    while (acc >= STEP && n < 5) { step(); acc -= STEP; n++; }
    if (n === 5) acc = 0;
    // the camera looks ahead in the direction of travel, less on a narrow (portrait) screen
    // the camera sits on the bike and looks ahead of it; only the look-ahead and the height are
    // smoothed, so a fast bike (big wheels) can never run away from the camera
    const ch = bike.chassis, half = W / (2 * S), halfH = H / (2 * S);
    const ahead = Math.max(-0.35 * half, Math.min(0.55 * half, ch.velocity.x * 14));
    look += (ahead - look) * 0.05;
    camX = ch.position.x + look;
    const ty = ch.position.y - 40;
    camY += (ty - camY) * 0.1;
    camY = Math.max(ty - 0.3 * halfH, Math.min(ty + 0.3 * halfH, camY));
    render();
    if (customizing) renderPreview();
    clock.textContent = fmt(runTime);
  }

  // ---------------------------------------------------------------- UI
  // zoom slider in the top bar
  const zoomEl = document.getElementById('zoom');
  zoomEl.value = zoom;
  if (window.smUpdateSlider) window.smUpdateSlider(zoomEl);
  zoomEl.addEventListener('input', () => { zoom = Number(zoomEl.value); store.set('zoom', zoom); resize(); });
  zoomEl.addEventListener('change', () => zoomEl.blur());   // the arrow keys go back to the bike
  const message = document.getElementById('message');
  function showMessage(html) { message.innerHTML = html; message.classList.remove('hidden'); }
  function hideMessage() { message.classList.add('hidden'); }
  message.addEventListener('click', (e) => {
    const act = e.target.dataset && e.target.dataset.act;
    if (act === 'restart') startRun();
    if (act === 'track') newTrack();
  });

  // "new track" = a new road text (the text is the seed): two or three random words
  const WORDS = ['RIDE', 'LINE', 'ROAD', 'FAST', 'SLOW', 'NIGHT', 'STONE', 'WIND', 'FIRE', 'GHOST', 'METAL',
    'NOISE', 'LETTER', 'SIGNAL', 'HEAVY', 'WILD', 'ECHO', 'DUST', 'NEON', 'IRON', 'STORM', 'GLASS', 'SMOKE',
    'BLACK', 'WHITE', 'GOLD', 'RUST', 'HOLLOW', 'MOON', 'SALT', 'RIVER', 'CROWN', 'ZERO', 'VELVET', 'THUNDER'];
  function newTrack() {
    const pick = () => WORDS[Math.floor(Math.random() * WORDS.length)];
    const n = Math.random() < 0.5 ? 2 : 3, words = [];
    while (words.length < n) { const w = pick(); if (!words.includes(w)) words.push(w); }
    params.tTrack = words.join(' ') + ' · ';
    seed = 1 + Math.floor(Math.random() * 1e6);  // used only if the text is empty
    store.set('bike', params);
    syncUI();
    startRun();
  }
  document.getElementById('btn-restart').addEventListener('click', () => startRun());
  document.getElementById('btn-track').addEventListener('click', newTrack);

  // the page follows the canvas colours: background, touch buttons and the preview window
  function applyTheme() {
    const c = colors();
    document.body.style.background = c.bg;
    document.body.style.setProperty('--ride-fg', c.road);
    document.body.style.setProperty('--ride-bg', c.bg);
    syncColors();
  }
  // ◐ goes to the next theme and drops the hand-picked colours
  document.getElementById('btn-theme').addEventListener('click', () => {
    const names = Object.keys(THEMES);
    theme = names[(names.indexOf(theme) + 1) % names.length];
    store.set('theme', theme);
    custom = null;
    store.set('colors', null);
    applyTheme();
  });

  // colour test: five pickers in the panel, the preview shows them at once
  const COLOR_KEYS = ['rider', 'bike', 'wheels', 'road', 'bg'];
  const toHex = (css) => {           // '#fff' → '#ffffff' (the colour input wants six digits)
    if (/^#[0-9a-f]{3}$/i.test(css)) return '#' + [...css.slice(1)].map((h) => h + h).join('');
    return css;
  };
  function syncColors() {
    const c = colors();
    for (const k of COLOR_KEYS) {
      const el = document.getElementById('c-' + k);
      if (el) el.value = toHex(c[k]);
      const v = document.getElementById('c-' + k + '-v');
      if (v) v.textContent = toHex(c[k]);
    }
  }
  for (const k of COLOR_KEYS) {
    document.getElementById('c-' + k).addEventListener('input', (e) => {
      if (!custom) { const c = colors(); custom = {}; for (const key of COLOR_KEYS) custom[key] = toHex(c[key]); }
      custom[k] = e.target.value;
      store.set('colors', custom);
      applyTheme();
    });
  }
  document.getElementById('c-reset').addEventListener('click', () => { custom = null; store.set('colors', null); applyTheme(); });
  document.getElementById('c-copy').addEventListener('click', (e) => {
    const c = colors(), text = COLOR_KEYS.map((k) => `${k} ${toHex(c[k])}`).join(', ');
    const done = () => { e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = 'Copy'; }, 1200); };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => prompt('Colours', text));
    else prompt('Colours', text);
  });
  applyTheme();

  // bike settings
  const panel = document.getElementById('panel');
  const SLIDERS = { wheelF: 'p-wheel-f', wheelR: 'p-wheel-r', base: 'p-base', susp: 'p-susp', arms: 'p-arms', legs: 'p-legs', body: 'p-body', head: 'p-head',
    roadDepth: 'p-depth', roadAngle: 'p-angle', roadOffset: 'p-offset' };
  const LOOK_ONLY = ['roadDepth', 'roadAngle', 'roadOffset'];   // change the picture, not the bike: no restart
  const TEXTS = { tWheel: 't-wheel', tHead: 't-head', tFrame: 't-frame', tRider: 't-rider', tTrack: 't-track' };
  function syncUI() {
    for (const [k, id] of Object.entries(SLIDERS)) {
      const el = document.getElementById(id);
      el.value = params[k];
      document.getElementById(id + '-v').textContent = params[k];
      if (window.smUpdateSlider) window.smUpdateSlider(el);
    }
    for (const [k, id] of Object.entries(TEXTS)) document.getElementById(id).value = params[k];
    document.getElementById('p-font').value = params.font;
    document.querySelectorAll('#track-style button').forEach((b) => b.classList.toggle('active', b.dataset.value === params.trackStyle));
    document.getElementById('track-shape').classList.toggle('hidden', params.trackStyle === 'lines');
  }
  for (const [k, id] of Object.entries(SLIDERS)) {
    document.getElementById(id).addEventListener('input', (e) => {
      params[k] = Number(e.target.value);
      document.getElementById(id + '-v').textContent = params[k];
      store.set('bike', params);
      if (!LOOK_ONLY.includes(k)) startRun();   // the new bike at the start, so you see it right away
    });
  }
  for (const [k, id] of Object.entries(TEXTS)) {
    // tapping a text field puts the caret at the end (to delete and type a new one right away);
    // only the first tap, so you can still tap inside the text to move the caret
    const el = document.getElementById(id);
    let fresh = false;
    const toEnd = () => { const n = el.value.length; try { el.setSelectionRange(n, n); } catch { /* old browsers */ } };
    el.addEventListener('focus', () => { fresh = true; setTimeout(toEnd, 0); });
    el.addEventListener('pointerup', () => { if (fresh) setTimeout(toEnd, 0); });
    el.addEventListener('click', () => { if (fresh) { fresh = false; setTimeout(toEnd, 0); } });
    el.addEventListener('blur', () => { fresh = false; });
    document.getElementById(id).addEventListener('input', (e) => {
      params[k] = e.target.value;
      store.set('bike', params);
      if (k === 'tWheel' || k === 'tTrack') startRun();   // a new wheel shape / a new track
    });
  }
  function setPanel(open) {
    panel.classList.toggle('hidden', !open);
    document.getElementById('btn-bike').classList.toggle('on', open);
    document.body.classList.toggle('customizing', open);
    for (const k in controls) controls[k] = false;
    document.querySelectorAll('.tbtn.down').forEach((b) => b.classList.remove('down'));
    customizing = open;
    placePanel();
    startRun();                         // a fresh bike at the start: settles in the preview, then rides
  }
  // portrait phones: the panel starts right under the buttons (they may wrap onto two rows)
  function placePanel() {
    const portrait = window.matchMedia('(orientation: portrait) and (max-width: 699px)').matches;
    panel.style.top = portrait ? Math.round(document.querySelector('.hud-top').getBoundingClientRect().bottom + 8) + 'px' : '';
  }
  window.addEventListener('resize', placePanel);
  document.getElementById('btn-bike').addEventListener('click', () => setPanel(panel.classList.contains('hidden')));
  document.getElementById('btn-close').addEventListener('click', () => setPanel(false));
  document.getElementById('preview-card').addEventListener('click', () => setPanel(false));   // tap the bike = ride
  // the road's look
  document.querySelectorAll('#track-style button').forEach((b) => b.addEventListener('click', () => {
    params.trackStyle = b.dataset.value;
    store.set('bike', params);
    syncUI();
  }));
  document.getElementById('btn-defaults').addEventListener('click', () => {
    params = { ...DEFAULTS };
    store.set('bike', params);
    syncUI();
    startRun();
    loadFont();
  });
  syncUI();

  // the letters are measured in their font: measure again once it has arrived (web fonts load late)
  function loadFont() {
    if (!document.fonts || !document.fonts.load) return;
    const want = params.font;
    Promise.all([document.fonts.load(fontCSS(600, 100), 'Oo'), document.fonts.load(fontCSS(800, 100), 'Oo')]).then(() => {
      if (params.font !== want) return;
      metricsCache.clear();
      hullCache.clear();
      if (!started) startRun();
    }).catch(() => {});
  }
  loadFont();
  const fontEl = document.getElementById('p-font');
  fontEl.addEventListener('change', () => {
    params.font = FONTS[fontEl.value] ? fontEl.value : DEFAULTS.font;
    store.set('bike', params);
    startRun();                         // new letters = new wheel shapes
    loadFont();
  });

  document.addEventListener('visibilitychange', () => { last = performance.now(); acc = 0; });

  // debug hook for tests in the console
  window.__ride = {
    get bike() { return bike; }, get engine() { return engine; }, get track() { return track; }, input, step, tune: TUNE,
    get state() { return { crashed, finished, started, runTime, seed, riderLean }; },
    makeTrack,
    letterHull,
  };

  startRun();
  requestAnimationFrame(frame);
})();
