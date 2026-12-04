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
one glyph, frame / rider = words along the bones), black bg + white line or the inverse (◐).
- tracks: `makeTrack(seed)`, random features (jump + drop, bumps, short step-up ramps, cliffs, hills),
  steepness capped so they stay climbable. Ground = quads extruded straight DOWN (extruding along
  the normal made invisible walls at steep drops). Best time per seed in localStorage.
- bike: chassis (frame + head circle) on two springs per wheel; crash = head touches the ground.
  Gas spins the rear wheel and pushes along the frame only while it touches the ground; gas also
  lifts the front (`TUNE.wheelie`): gas alone flips the bike back, you have to lean forward.
  Lean = a force pair on the wheels (weight shift) + a little spin in the air.
  Knobs in `TUNE` (wheelie 0.0045, engine 0.0011, lean 0.0025, leanSpin 0.006).
- "customize" panel: wheel size, length, suspension, arms, legs, body, head, and the letters; saved
  to localStorage, changing anything restarts the run. While it is open the bike is shown close up
  in the part of the screen the panel leaves free (`freeArea()`: left of the panel, or above it —
  on portrait phones the panel is a bottom sheet), physics runs with the controls ignored.
- keys ↑↓←→ / WASD, R; touch buttons (lean back / forward left, brake / gas right) on coarse
  pointers: just the signs, no circles (owner's wish), brighter and bigger while held.
- `window.__ride = {bike, engine, track, input, step, tune, state}`: call `step()` in a loop to
  test physics without rAF (the hidden browser pane throttles rAF).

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
- ride: backgrounds / locations, try it on a real phone (button sizes, difficulty)
