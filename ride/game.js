// ride — a motorbike trial made of letters.
// matter.js does the physics (two wheels on springs under a frame, the rider's head is part of
// the frame and ends the run when it touches the ground); the canvas draws every part of the
// bike and the rider as letters: the wheels are "O", the rest is laid out along the frame,
// the arms and the legs.
(() => {
  const { Engine, Bodies, Body, Composite, Constraint, Events, Vertices } = Matter;

  // ---------------------------------------------------------------- settings
  const DEFAULTS = {
    wheel: 24, base: 100, susp: 14,              // wheel radius, wheelbase, suspension travel
    arms: 44, legs: 42, body: 34, head: 11,      // rider
    tWheel: 'O', tHead: 'o', tFrame: 'RIDE', tRider: 'YOU',
  };
  const STEP = 1000 / 60;                        // physics step, ms
  const TRACK_LENGTH = 7000;
  // physics knobs (tuned on synthetic runs; window.__ride.tune to play with them)
  // wheelie 0.0045: gas alone flips the bike back on every test track, gas + leaning finishes them
  const TUNE = { wheelie: 0.0045, engine: 0.0011, lean: 0.0025, leanSpin: 0.006 };
  const LETTER = 10;                             // letter size along the frame and the limbs, px

  const store = {
    get(k, d) { try { const v = localStorage.getItem('ride.' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ride.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  let params = { ...DEFAULTS, ...store.get('bike', {}) };
  let theme = store.get('theme', 'dark');
  let seed = 1;                                  // the first track is always the same one

  // ---------------------------------------------------------------- canvas
  const canvas = document.getElementById('game');
  const ctx = canvas.getContext('2d');
  let W = 0, H = 0, dpr = 1, S = 1;              // CSS size, pixel ratio, world → screen scale
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    W = window.innerWidth;
    H = window.innerHeight;
    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    // landscape: ~1000 px of track across; portrait phones: a closer view
    S = H > W ? W / 420 : Math.min(W / 680, H / 400);
    S = Math.max(0.35, S);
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

  function makeTrack(seedValue) {
    const rnd = rng(seedValue * 7919 + 13);
    const pts = [];
    let x = -500, y = 0;
    const add = (px, py) => { pts.push({ x: px, y: py }); x = px; y = py; };
    add(-500, 0);
    add(450, 0);                                         // flat start
    while (x < TRACK_LENGTH) {
      const r = rnd();
      const pull = Math.max(-1, Math.min(1, y / 350));   // drift back toward the start height
      if (r < 0.16) {                                    // a ramp and a drop: a jump
        // the lip of the ramp is its steepest point (1.7·h/len): keep it climbable (≤ ~37°)
        const len = 160 + rnd() * 120, h = Math.min(60 + rnd() * 80, len * 0.45);
        const x0 = x, y0 = y;
        for (let i = 1; i <= 6; i++) add(x0 + (len * i) / 6, y0 - h * Math.pow(i / 6, 1.7));
        add(x + 22, y + h * (0.8 + 0.8 * rnd()));
        add(x + 140, y);
      } else if (r < 0.27) {                             // small bumps
        const n = 3 + Math.floor(rnd() * 4), w = 28 + rnd() * 18, hb = 9 + rnd() * 12;
        for (let i = 0; i < n; i++) { add(x + w / 2, y - hb); add(x + w / 2, y + hb); }
      } else if (r < 0.35) {                             // a step up
        const h = 12 + rnd() * 18;                       // a short steep ramp, not a wall: a wheel
        add(x + h * 1.3, y - h);                         // cannot roll up a vertical step
        add(x + 110, y);
      } else if (r < 0.42) {                             // a cliff down
        const h = 80 + rnd() * 90;
        add(x + 60, y);
        add(x + 14, y + h);
        add(x + 160, y);
      } else {                                           // a rolling hill
        const len = 260 + rnd() * 380;
        // steepest point of the hill = amp·π / (2·len); keep it under ~35° so it can be climbed
        const amp = Math.min(50 + rnd() * 170, len * 0.42) * (rnd() < 0.5 + pull * 0.4 ? -1 : 1);
        const x0 = x, y0 = y, steps = Math.ceil(len / 36);
        for (let i = 1; i <= steps; i++) {
          const t = i / steps;
          add(x0 + len * t, y0 + (amp * (1 - Math.cos(Math.PI * t))) / 2);
        }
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
    const lean = 0.32;                     // the rider leans forward a little
    g.hip = { x: g.seat.x, y: g.seat.y - 3 };
    g.shoulder = { x: g.hip.x + p.body * Math.sin(lean), y: g.hip.y - p.body * Math.cos(lean) };
    g.headC = { x: g.shoulder.x + (p.head + 3) * Math.sin(lean), y: g.shoulder.y - (p.head + 3) * Math.cos(lean) };
    return g;
  }

  let engine, track, bike;
  let crashed = false, finished = false, started = false, runStart = 0, runTime = 0;

  function buildBike(x, y) {
    const p = params, g = geometry(p);
    const group = Body.nextGroup(true);      // the bike's parts never collide with each other
    const frame = Bodies.rectangle(x, y, p.base * 0.7, 12, { density: 0.004, collisionFilter: { group }, label: 'frame' });
    const head = Bodies.circle(x + g.headC.x, y + g.headC.y, p.head, { density: 0.0006, collisionFilter: { group }, label: 'head' });
    const chassis = Body.create({ parts: [frame, head], collisionFilter: { group }, friction: 0.5 });

    const wheelOpts = { friction: 0.95, frictionStatic: 0.6, restitution: 0.05, density: 0.0007, collisionFilter: { group }, label: 'wheel' };
    const rear = Bodies.circle(x + g.rearWheel.x, y + g.rearWheel.y, p.wheel, wheelOpts);
    const front = Bodies.circle(x + g.frontWheel.x, y + g.frontWheel.y, p.wheel, wheelOpts);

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
    return { chassis, frame, head, rear, front, springs, g };
  }

  function startRun() {
    engine = Engine.create({ gravity: { x: 0, y: 1, scale: 0.0012 } });
    engine.positionIterations = 10;
    engine.velocityIterations = 10;
    engine.constraintIterations = 6;
    track = makeTrack(seed);
    Composite.add(engine.world, groundBodies(track.pts));
    const g = geometry(params);
    bike = buildBike(120, -(g.rest + params.wheel) - 3);
    Composite.add(engine.world, [bike.chassis, bike.rear, bike.front, ...bike.springs]);
    Events.on(engine, 'collisionStart', (ev) => {
      for (const pair of ev.pairs) {
        const other = pair.bodyA === bike.head ? pair.bodyB : pair.bodyB === bike.head ? pair.bodyA : null;
        if (other && other.label === 'ground') crash('landed on the head');
      }
    });
    crashed = false; finished = false; started = false; runTime = 0;
    camX = bike.chassis.position.x; camY = bike.chassis.position.y;
    hideMessage();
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
      const top = 0.5 * Math.sqrt(24 / params.wheel);
      Body.setAngularVelocity(rear, Math.min(rear.angularVelocity + 0.03, top));
      // the engine: while the back wheel touches the ground it pushes the bike along the frame
      // (wheel friction alone is too weak in matter.js to climb a hill)
      if (touching(rear)) {
        const a = chassis.angle, fx = Math.cos(a), fy = Math.sin(a);
        const speed = chassis.velocity.x * fx + chassis.velocity.y * fy;
        if (speed < top * params.wheel) {
          const f = TUNE.engine * (chassis.mass + rear.mass + front.mass);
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

    if (started && alive) runTime = performance.now() - runStart;
    if (alive && chassis.position.x > track.finishX) finish();
    if (alive && chassis.position.y > 2500) crash('fell off the world');
  }

  function finish() {
    finished = true;
    const key = 'best.' + seed;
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
  let camX = 0, camY = 0;
  const metricsCache = new Map();
  function inkBox(ch, weight) {
    const key = weight + ch;
    if (!metricsCache.has(key)) {
      ctx.save();
      ctx.font = `${weight} 100px Inter, Arial, sans-serif`;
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
    ctx.font = `${weight} ${size}px Inter, Arial, sans-serif`;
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

  function drawBike(fg) {
    const { chassis, frame, head, rear, front, g } = bike;
    const ang = chassis.angle, c = Math.cos(ang), s = Math.sin(ang);
    const toW = (pt) => ({ x: frame.position.x + pt.x * c - pt.y * s, y: frame.position.y + pt.x * s + pt.y * c });
    const P = {};
    for (const k of ['pivot', 'steer', 'bar', 'seat', 'peg', 'hip', 'shoulder']) P[k] = toW(g[k]);
    // the swingarm and the fork stop at the rim, not in the middle of the wheel letter
    const toRim = (from, w) => {
      const dx = w.position.x - from.x, dy = w.position.y - from.y, d = Math.hypot(dx, dy) || 1;
      const k = Math.max(0, d - params.wheel * 0.75) / d;
      return { x: from.x + dx * k, y: from.y + dy * k };
    };

    // frame: swingarm, top, fork, bar — letters of the "bike" text, bold and a little dimmer
    ctx.fillStyle = fg;
    ctx.globalAlpha = 0.78;
    const fc = { i: 0 };
    const frameText = params.tFrame || ' ';
    bone(P.pivot, toRim(P.pivot, rear), frameText, fc, LETTER, 800);
    bone(P.pivot, P.steer, frameText, fc, LETTER, 800);
    bone(P.steer, toRim(P.steer, front), frameText, fc, LETTER, 800);
    bone(P.steer, P.bar, frameText, fc, LETTER * 0.85, 800);
    ctx.globalAlpha = 1;

    // wheels: the letter spins with the wheel, a "+" marks the hub so the spin is visible
    for (const w of [rear, front]) {
      glyph(params.tWheel || 'O', w.position.x, w.position.y, params.wheel * 2, w.angle, 600);
      glyph('+', w.position.x, w.position.y, params.wheel * 0.5, w.angle, 600);
    }

    // rider: legs to the peg, body, arms to the bar, head — letters of the "rider" text
    const rc = { i: 0 };
    const riderText = params.tRider || ' ';
    const leg = limb(P.hip, P.peg, params.legs, -1);   // knee forward
    bone(P.hip, leg.joint, riderText, rc, LETTER, 600);
    bone(leg.joint, leg.end, riderText, rc, LETTER, 600);
    bone(P.hip, P.shoulder, riderText, rc, LETTER, 600);
    const arm = limb(P.shoulder, P.bar, params.arms, 1); // elbow down
    bone(P.shoulder, arm.joint, riderText, rc, LETTER, 600);
    bone(arm.joint, arm.end, riderText, rc, LETTER, 600);
    glyph(params.tHead || 'o', head.position.x, head.position.y, params.head * 2, ang, 700);
  }

  function render() {
    const dark = theme === 'dark';
    const fg = dark ? '#fff' : '#000', bg = dark ? '#000' : '#fff';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.save();
    ctx.translate(view.x, view.y);
    ctx.scale(view.z, view.z);
    ctx.translate(-camX, -camY);
    const Z = view.z;

    // the track: one line
    const x0 = camX - view.x / Z - 60, x1 = camX + (W - view.x) / Z + 60;
    ctx.strokeStyle = fg;
    ctx.lineWidth = 2 / Z;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let started2 = false;
    for (let i = 0; i < track.pts.length; i++) {
      const p = track.pts[i], n = track.pts[i + 1];
      if (n && n.x < x0) continue;
      if (p.x > x1) { if (started2) ctx.lineTo(p.x, p.y); break; }
      if (!started2) { ctx.moveTo(p.x, p.y); started2 = true; } else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();

    // start and finish
    ctx.fillStyle = fg;
    ctx.setLineDash([6 / Z, 6 / Z]);
    for (const [x, label] of customizing ? [] : [[60, 'START'], [track.finishX, 'FINISH']]) {
      const y = groundY(x);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 150);
      ctx.stroke();
      ctx.font = `700 ${14}px Inter, Arial, sans-serif`;
      ctx.fillText(label, x + 6, y - 140);
    }
    ctx.setLineDash([]);

    drawBike(fg);
    ctx.restore();

    // progress bar along the bottom edge
    const prog = Math.max(0, Math.min(1, bike.chassis.position.x / track.finishX));
    ctx.fillStyle = dark ? 'rgba(255,255,255,0.25)' : 'rgba(0,0,0,0.2)';
    ctx.fillRect(0, H - 3, W, 3);
    ctx.fillStyle = fg;
    ctx.fillRect(0, H - 3, W * prog, 3);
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

  // ---------------------------------------------------------------- camera
  // view = where the camera point lands on the screen (x, y) and the zoom (z)
  const view = { x: W / 2, y: H * 0.56, z: S };
  function ease(o, t, k) { for (const key in t) o[key] += (t[key] - o[key]) * k; }
  // the screen rectangle not covered by the top buttons and the settings panel
  function freeArea() {
    const top = document.querySelector('.hud-top').getBoundingClientRect().bottom + 8;
    const p = panel.getBoundingClientRect();
    const left = { x: 0, y: top, w: p.left, h: H - top };        // panel on the right
    const above = { x: 0, y: top, w: W, h: p.top - top };        // panel along the bottom
    return left.w * left.h >= above.w * above.h ? left : above;
  }
  // the bike and the rider around the frame's middle: size and centre offset, world px
  function bikeBox() {
    const g = bike.g, p = params;
    const t = Math.min(g.headC.y - p.head, g.shoulder.y, g.bar.y), btm = g.rest + p.wheel;
    return { w: p.base + 2 * p.wheel, h: btm - t, cx: 0, cy: (t + btm) / 2 };
  }

  // ---------------------------------------------------------------- loop
  let customizing = false, acc = 0, last = performance.now();
  const clock = document.getElementById('clock');
  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(100, now - last);
    last = now;
    {
      acc += dt;
      let n = 0;
      while (acc >= STEP && n < 5) { step(); acc -= STEP; n++; }
      if (n === 5) acc = 0;
    }
    const ch = bike.chassis;
    if (customizing) {
      // the bike close up, in the middle of the part of the screen the panel leaves free
      const r = freeArea(), b = bikeBox();
      const z = Math.min(4, (r.w * 0.62) / b.w, (r.h * 0.62) / b.h);
      ease(view, { x: r.x + r.w / 2, y: r.y + r.h / 2, z }, 0.18);
      camX += (ch.position.x + b.cx - camX) * 0.25;
      camY += (ch.position.y + b.cy - camY) * 0.25;
    } else {
      ease(view, { x: W / 2, y: H * 0.56, z: S }, 0.18);
      const tx = ch.position.x + Math.max(-120, Math.min(220, ch.velocity.x * 14));
      camX += (tx - camX) * 0.08;
      camY += (ch.position.y - 40 - camY) * 0.08;
    }
    render();
    clock.textContent = fmt(runTime);
  }

  // ---------------------------------------------------------------- UI
  const message = document.getElementById('message');
  function showMessage(html) { message.innerHTML = html; message.classList.remove('hidden'); }
  function hideMessage() { message.classList.add('hidden'); }
  message.addEventListener('click', (e) => {
    const act = e.target.dataset && e.target.dataset.act;
    if (act === 'restart') startRun();
    if (act === 'track') newTrack();
  });

  function newTrack() {
    seed = 1 + Math.floor(Math.random() * 1e6);
    startRun();
  }
  document.getElementById('btn-restart').addEventListener('click', () => startRun());
  document.getElementById('btn-track').addEventListener('click', newTrack);

  function applyTheme() {
    document.body.style.background = theme === 'dark' ? '#000' : '#fff';
    document.body.classList.toggle('light', theme !== 'dark');
  }
  document.getElementById('btn-theme').addEventListener('click', () => {
    theme = theme === 'dark' ? 'light' : 'dark';
    store.set('theme', theme);
    applyTheme();
  });
  applyTheme();

  // bike settings
  const panel = document.getElementById('panel');
  const SLIDERS = { wheel: 'p-wheel', base: 'p-base', susp: 'p-susp', arms: 'p-arms', legs: 'p-legs', body: 'p-body', head: 'p-head' };
  const TEXTS = { tWheel: 't-wheel', tHead: 't-head', tFrame: 't-frame', tRider: 't-rider' };
  function syncUI() {
    for (const [k, id] of Object.entries(SLIDERS)) {
      const el = document.getElementById(id);
      el.value = params[k];
      document.getElementById(id + '-v').textContent = params[k];
      if (window.smUpdateSlider) window.smUpdateSlider(el);
    }
    for (const [k, id] of Object.entries(TEXTS)) document.getElementById(id).value = params[k];
  }
  for (const [k, id] of Object.entries(SLIDERS)) {
    document.getElementById(id).addEventListener('input', (e) => {
      params[k] = Number(e.target.value);
      document.getElementById(id + '-v').textContent = params[k];
      store.set('bike', params);
      startRun();                       // the new bike at the start, so you see it right away
    });
  }
  for (const [k, id] of Object.entries(TEXTS)) {
    document.getElementById(id).addEventListener('input', (e) => {
      params[k] = e.target.value;
      store.set('bike', params);
    });
  }
  function setPanel(open) {
    panel.classList.toggle('hidden', !open);
    document.getElementById('btn-bike').classList.toggle('on', open);
    document.body.classList.toggle('customizing', open);
    for (const k in controls) controls[k] = false;
    document.querySelectorAll('.tbtn.down').forEach((b) => b.classList.remove('down'));
    customizing = open;
    startRun();                         // a fresh bike at the start: settles in the preview, then rides
  }
  document.getElementById('btn-bike').addEventListener('click', () => setPanel(panel.classList.contains('hidden')));
  document.getElementById('btn-close').addEventListener('click', () => setPanel(false));
  document.getElementById('btn-defaults').addEventListener('click', () => {
    params = { ...DEFAULTS };
    store.set('bike', params);
    syncUI();
    startRun();
  });
  syncUI();

  document.addEventListener('visibilitychange', () => { last = performance.now(); acc = 0; });

  // debug hook for tests in the console
  window.__ride = {
    get bike() { return bike; }, get engine() { return engine; }, get track() { return track; }, input, step, tune: TUNE,
    get state() { return { crashed, finished, started, runTime, seed }; },
  };

  startRun();
  requestAnimationFrame(frame);
})();
