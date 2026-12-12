# Notes for Claude

Source of synthymental.com: small browser tools, no build step. GitHub Pages serves the `main`
branch as is, so **anything pushed to `main` goes live** (in a minute or two). See README.md for
the layout. The owner talks in Russian; everything on the site (UI text, comments, commits) is English.

## Rules that are easy to miss

- `signal.html`: never change its processing code (Web Worker `workerCode`, `prepareImageSource`,
  the `draw()` pipeline).
- Every page has GA (`G-95ZZ9CX443`), `description` + `og:*` tags, favicon, "← Back / synthymental".
- Libraries come from CDNs with exact versions (no `@latest`).
- `assets/heat-title.js` is loaded as `assets/heat-title.js?v=N` in `index.html`: **bump `v` with
  every change** to the script, or browsers keep the old copy for up to 10 minutes.
- Old addresses that moved are redirected in `404.html` (`/vision` and `/vision/walk/` → `/walk/`).
  Archived projects live in `archive/` (see archive/README.md), e.g. the old `vision` page.

## Previewing

Any static server from the repo root, e.g. `python3 -m http.server 8000` → http://localhost:8000.
The camera needs a secure page: `localhost` works on the computer; a phone needs https, so test
`walk` on the phone through the live site (or an https tunnel).

## walk (`walk/`) — phone camera, tracked objects frozen in space

Plain ES modules: `main.js` (camera, loop, freezing, overlay, photo/video), `detector.js` +
`detector-worker.js` (MediaPipe Tasks Vision 1.2.3, EfficientDet-Lite0, in a module worker; GPU,
falls back to CPU by itself; `?cpu` / `?gpu` force one), `tracker.js` (IDs), `motion.js` (camera
shift from the picture, so frozen cards stay put while the phone pans), `gl.js` (WebGL2 effects:
clean / reveal / thermal / mosaic / trails / edges, frozen cards; `u_mode` = index in `EFFECTS`).
`mosaic` = the main page heading's look: cells 1 px wide × a band (screen height / 34) tall, the
picture averaged over the band, with 25 % of the `iris()` shimmer; objects in colour.
`?debug` exposes `window.__walk = {state, tracker}` for tests in the console.

Settled behaviour (asked for by the owner):
- the big round button takes the photo (built and shared inside the tap — iOS Safari only opens
  the share sheet from a tap); a "Save photo/video" button appears if the share is refused
- freeze button cycles `state.freezeMode`: auto (freezes by itself + tap) → tap (only a tap on a
  box) → follow (never freezes, frozen cards are hidden but kept, boxes just follow objects);
  class switches people / vehicles / animals / things, all on (random "things" stay, but can be
  switched off)
- invert (`state.invert`, chip after "things"): the effect goes on the live objects and the world
  stays real (`u_invert` flips the box mask in the scene shader); with mosaic + invert the frozen
  cards are mosaicked too (`u_band` in the card shader). Choosing an effect resets invert to its
  default: on for mosaic (`INVERTED_BY_DEFAULT`), off for the rest; the chip flips it
- "⇄ camera" (next to Back, only when `enumerateDevices` shows ≥ 2 cameras) switches back ↔ front
  (`state.facing`). The front camera is shown mirrored like a selfie: `mirrored()` flips the
  cover uniform, detection x, the motion dx and the card crop. Switching stops the old stream
  first (phones run one camera at a time), clears cards and tracks, resets the camera model
- duplicates are merged (`mergeDuplicates` in main.js: same class IoU > 0.4 or one inside the
  other; different classes IoU > 0.6; tracker keeps the older ID when two tracks overlap > 0.5)
- echo: switched OFF for now (`ECHO_ENABLED = false` in main.js, button hidden) — the owner wants
  to tune it later. When on: frozen cards cool to a tinted grey and fade (8 s / 3 s / ∞)
- depth: walking forward zooms the camera model (`state.cam.z`; screen = world × z + (x, y)).
  `motion.js` estimates zoom by matching the left/right/top/bottom thirds against a frame
  `ZOOM_LAG` (6) frames back: (u_right − u_left) / distance = zoom − 1. Frozen cards grow by
  zoom^`DEPTH_GAIN` (1.0; was 1.4 and cards slid off near things indoors; `?depth=0` off,
  `?depth=2` stronger), slide out to the edges, fade between 1.1× and 2× the screen and are
  removed at 2.4× ("walked through"). Stats show `depth ×z`. On a synthetic zoom video: ±5 % of
  the true zoom, no drift standing or panning.
- anchors (`alignCardsToAnchors`): a still thing / vehicle that is in view and has a card shows
  the model's drift (fresh box vs card); all cards are pulled by `ANCHOR_GAIN` (0.06) of it per
  frame. People / animals never count; a big difference (> 0.35 × size or ×1.5 in area) = it
  really moved, not used. `?anchors=0` to compare. Synthetic parallax test (object nearer than
  the background): card-vs-object IoU 0.67 without, 0.89–0.98 with
- video: recorded at ≤ 0.6 MP, frames handed over with `requestFrame()` (captureStream(30) dropped
  every other frame); on iPhone it was ~17 fps before this fix — not re-checked on a phone yet

Measured on the owner's iPhone: GPU, ~18 detections/s at ~48 ms, 60 fps drawing.

## ride (`ride/`) — motorbike trial made of letters

An original game in the trial-bike genre (don't copy any existing game's name, levels or look).
`game.js` + matter.js 0.19.0; the bike and the rider are drawn as letters on a canvas (wheels =
one glyph, frame / rider = words along the bones), ◐ cycles `THEMES` (bg, road, rider, bike, wheels): black + white, grey
(#8e8e8e on #2e2e2e, after a book-title picture the owner liked), white + black, pink on blue
(#ffbde3 / road #ecafd2 on #2b00ff) and greys on black with a red road (#ff0000) — the last two
the owner made in the colour test.
Road looks (`params.trackStyle`, "track" block in the panel, owner's order): text (the default), blocks,
lines; blocks = every straight piece
as a slab seen at an angle (the line + the line pushed back by `DEPTH`, like the owner's sketch;
"Depth" 8–1200 world px (up to about the whole screen), "Angle" 5–175°, "Offset" 0–100 % of the
depth (slides the slab toward the viewer so the bike rides inside it) = `params.roadDepth` /
`roadAngle` / `roadOffset`, default 58 / 38° / 0, look only, no restart); text = `params.tTrack` repeated exactly as typed along the road, each
letter WHOLE, placed by x (a letter w wide covers x … x + w), on a least-squares line through the road
under it, tilt clamped to ±0.6 (`roadText()`; before, letters were clipped per slab and zigzag bumps / cliffs
chopped them up or stood them on end — the owner saw it as "the track breaks").
Physics stays on the front line in every look.
Start / finish (`drawFlag()`): a chequered strip lying on the road (3 squares wide, as deep as the road; in
Lines 90 deep at the default angle), the start one just in front of the front wheel. No START / FINISH
words (they were painted beside the strips for a while; the owner had them removed).
Letters: `FONTS` = Inter = "grotesk" (the default again since Dec 2026, owner's wish) and the blackletter
UnifrakturMaguntia (was the default for a while; Grenze Gotisch and Pirata One were tried and dropped),
chosen under "letters" (`params.font`).
Colour test (in the panel under "Advanced"): rider, bike, wheels, road, background
pickers → `custom` (localStorage `ride.colors`), overrides the theme; Reset or ◐ drop it; Copy puts
the five hex values in the clipboard. Metrics and wheel hulls are cached per font and measured again when it loads.
Loaded as `game.js?v=N` in `ride/index.html`: **bump `v` with every change to game.js** (an iPhone
once showed the new page with the old script). Portrait phones are the main way to play (closer
view, `S = W / 440`; landscape `min(W / 900, H / 530)`, then × the zoom slider in the top bar,
60–160 %, saved as `ride.zoom`); no "turn the phone" hint any more.
Camera: `camX = bike x + look` (only the look-ahead and the height are smoothed, the height is
clamped to ±0.3 of the half screen) so a fast bike with big wheels cannot leave the frame.
- tracks: `makeTrack(seed)`, STRAIGHT LINES ONLY (owner's wish): straight ramp + drop, zigzag
  bumps, short step-up ramps, cliffs, straight slopes up / down then flat; slopes ≤ ~29°. Ground = quads extruded straight DOWN (extruding along
  the normal made invisible walls at steep drops). Best time per seed in localStorage.
  Tracks from text (every letter = a piece of road, the road text as the seed) were tried in Dec 2026
  and rolled back: the owner found the text-made tracks worse than the random ones. The road text
  only decorates; "new track" = a random seed. Settings `v: 3` (migrations: v2 old saves switch to Text, v3 to the grotesk).
- wheels: one letter (drawn as big as the wheel) or a word up to 12 letters (`paintWheel()`: the
  letters around the rim, tops outward). The collision shape is the convex hull of what
  paintWheel draws (`letterHull()`: drawn on a small canvas, ≤ 28 corners) — "O" rolls, "H" is a
  square wheel, "A" a triangle, "GO" a lens (barely moves), a long word nearly a circle; mass
  as a round wheel of that size. The engine pushes `× grip` (roundness: closest edge / farthest
  corner, divided by the same for "O" in that font, ≥ 0.4 — a blackletter "O" is pointy but is
  still that font's round wheel), so angular letters are slower: bot times O 15 s, H 19 s, A 33 s; L / I
  barely move. Hulls are measured again when Inter has loaded.
- bike: chassis (frame + head part, the head is a sensor = weight only) on two springs per wheel.
  Crash = the DRAWN head (which leans) touches the track line (`hitsGround(headWorld())`).
  Gas spins the rear wheel and pushes along the frame only while it touches the ground; gas also
  lifts the front (`TUNE.wheelie`): gas alone flips the bike back, you have to lean forward.
  Lean = a force pair on the wheels (weight shift) + a little spin in the air; the rider bends
  forward 0.5 / back 0.4 rad with it (`riderLean`, drawn only).
  Knobs in `TUNE` (wheelie 0.0075 — raised for the straight tracks, gas alone crashes on 8 / 8, engine 0.0011, lean 0.0025, leanSpin 0.006).
- "customize" panel: a preview window on top (`renderPreview()`, sticky while the sliders scroll;
  tapping it closes the panel = back to the track), then front / rear wheel size (separate:
  `wheelF` / `wheelR`, the rear one drives and sets the top speed), length, suspension, arms, legs, body, head, letters; saved to localStorage,
  changing anything restarts the run, physics runs with the controls ignored while it is open.
  On portrait phones the panel covers everything under the buttons (`placePanel()`).
- keys ↑↓←→ / WASD, R; touch buttons (lean back / forward left, brake / gas right) on coarse
  pointers: just the signs, no circles (owner's wish), brighter and bigger while held.
- text fields: the first tap puts the caret at the end (owner's wish: delete and type at once).
- `window.__ride = {bike, engine, track, input, step, tune, state, letterHull, shape}`: call
  `step()` in a loop to test physics without rAF (the hidden browser pane throttles rAF).

## weld (`weld/`) — welding torch on a metal plate

`weld.js` (plain script, no libraries), loaded as `weld.js?v=N`: **bump `v` with every change**.
Two canvases: `#plate` keeps what stays (metal, heat tint, cooled beads, spatter) and is the PNG;
`#fx` is redrawn every frame (glowing hot dabs that cool over "Cooling time", arc light, sparks).
The weld is a HEIGHT MAP (owner's wish: beads must fuse, not look like stacked circles):
`deposit()` melts what is under the pool (local smoothing), adds a dome with a smooth union
(crossing beads fuse with a fillet) and, every `rippleK()` × r of travel, a ripple arc behind the
pool. `render()` lights `hm` (normals, specular, valley darkening, contact shadow) over `bg`
(metal + heat tint) in the dirty rectangle only. `tm` = heat per pixel, `nm` = fixed noise:
oxide colour patches on the bead (`lut`) and patchy heat tint (3 haz sprites, alpha by noise).
Hand drift (`noise1`), breathing width and `torch.kink`: a jerk of the hand (or a rare random
one) throws the bead aside and it drifts back. Spatter = tiny domes (`blob()`).
Weave straight / zigzag / loops = offset across the travel. Text: drawn into a half-size mask,
then bead = Zhang–Suen thinning → `trace()` → `prune()` spurs → `join()` → RDP + Chaikin;
outline = the mask edge thinned the same way; fill = back-and-forth rows per letter. `order()`
picks the nearest next stroke. Formats 4:5 / 1:1 / 9:16 / 16:9 / 3:4 (1500 × 2000); `K` scales
sizes to the 1080 px basis. Undo keeps 6 copies (bg + hm + tm). `window.__weld` for tests.

## Main page heading (`assets/heat-title.js`)

`<h1 data-heat>playground</h1>` is redrawn by WebGL (no libraries): a hot blob sweeps over it once,
then the pointer heats the letters; a resting pointer keeps them melted; trails taper to a point.
The text is a mipmapped texture (blur by mip level + ring samples), heat is a quarter-size ping-pong
texture (R = heat, G = revealed). Where it is hot, a mosaic like After Effects' Mosaic with Sharp
Colors: cells 1 px wide and 0.14 em tall over the soft blob → smooth gradients along each band,
stepped outline. Knobs: band `0.14 em`, cooling `2.2/s` (intro `5.0/s`), resting heat `HOLD 0.15`,
brush radius `0.42 em`, blur at full heat `0.42 em`, colours in `hotPalette()` and `iris()`.
The real `<h1>` text comes back if WebGL2 is missing or the effect has not started in 2.5 s.

## Ideas not done yet

- walk: tune depth on real walks (gain, dead zone, maybe the focus of expansion instead of the
  screen centre); bring the echo back
- walk: check the recording frame rate and the duplicate thresholds on real footage
- walk: progress for the first ~20 MB load, cache the model
- ride: backgrounds / locations, try it on a real phone (button sizes, difficulty); gas alone
  finishes 1 of 4 test tracks since the head check became geometric — maybe a bit more wheelie
