# synthymental

Source of [synthymental.com](https://synthymental.com) — a collection of small browser tools
and creative-coding experiments, served by GitHub Pages straight from the `main` branch
(custom domain set in `CNAME`). Anything pushed to `main` goes live.

## Live tools

| URL | Source | What it is |
|---|---|---|
| [/](https://synthymental.com/) | `index.html` | Main page with the list of tools |
| [/signal](https://synthymental.com/signal) | `signal.html`, `3.png` | **signal** — image dithering tool |
| [/pewpew](https://synthymental.com/pewpew) | `pewpew/` | **pewpew** — hand-tracked physics toy (p5.js + ml5 handPose + matter.js) |
| [/walk](https://synthymental.com/walk/) | `walk/` | **walk** (MVP) — phone camera: objects are detected, tracked with IDs and frozen in space as you move; 5 shader looks, photo / video export |
| [/HMF.js/](https://synthymental.com/HMF.js/) | `HMF.js/` | **Heavy Mental Font** — animated "coral" type |
| [/racimg](https://synthymental.com/racimg) | `racimg/` | **racimg** — drive an image with WASD or by tilting the phone, it leaves a trail; wraps around the screen edges (formerly IMGracing) |
| [/flexit](https://synthymental.com/flexit) | `flexit/` | **flex it** — Perlin-noise flexible grid for text (5 fonts), images and the camera, PNG / video export |
| [/weld](https://synthymental.com/weld/) | `weld/` | **weld** — draw with a welding torch on a metal plate (rippled beads, heat tint, sparks, spatter); the robot welds typed text as a bead, an outline or a fill; PNG export |
| [/ride](https://synthymental.com/ride/) | `ride/` | **ride** — motorbike trial game: the bike and the rider are made of letters; random tracks, custom wheels / arms / legs / letters, touch buttons on phones (matter.js) |
| [/about](https://synthymental.com/about) | `about/` | About page |

## Layout

```
index.html          main page
signal.html, 3.png  Signal — kept at the root on purpose; never change its processing code
                    (Web Worker "workerCode", prepareImageSource, the draw() pipeline)
favicon.png         site icon (also used by Signal)
pewpew/  walk/  ride/  weld/  HMF.js/  racimg/  flexit/  about/   one folder per live tool
assets/ui.css       shared UI styles (dark panels, pill sliders/buttons) — based on Signal
assets/ui.js        paints the slider fill for ui.css
assets/heat-title.js  WebGL "heat" effect of the main page heading (sweeps in once, then follows the pointer)
assets/previews/    previews on the main page (also used as og:image for link previews)
404.html            "page not found" + redirects from old addresses (/EXF, /IMGracing, …)
archive/            projects that are not linked from the main page (see archive/README.md)
```

Every page has the same basics: "← Back / synthymental" header, favicon, Google Analytics
(`G-95ZZ9CX443`), `description` + `og:*` tags. On phones the preview canvas sticks to the
top of the screen while the settings scroll under it.

Every tool lives in its own folder. Libraries (p5.js, ml5) are loaded from CDNs, except
`pewpew/matter.js` and `racimg/libraries/p5.min.js`.

### Shared UI

New tools use the shared look instead of copying CSS:

```html
<link rel="stylesheet" href="../assets/ui.css">
<script src="../assets/ui.js" defer></script>
```

Building blocks: `.top-links` (← Back / synthymental), `.content` > `.sidebar` + `.canvas-area`,
`.controls-block` panels, `.control-group` with a label and `input[type=range]`, `.segmented`,
`.button-row` / `.button` (`.primary`, `.active`), `.text-input`, `.select`, `.color-row`, `.check`,
`.hint`, `.footer`, and `details.advanced` for a collapsible "Advanced" panel.
Used by flex it, weld, racimg, pewpew and heavy mental font. Signal keeps its own inline copy.
`walk` is a full-screen camera app and has its own inline styles.

### walk

Plain ES modules, no p5:

```
main.js              camera, main loop, freezing, overlay (boxes and labels), photo / video export
detector.js          runs detector-worker.js (MediaPipe ObjectDetector,
                     EfficientDet-Lite0, 80 COCO classes) in a module worker, GPU → CPU fallback
tracker.js           keeps IDs between detections (class + overlap / distance), smooths the boxes
motion.js            camera motion from the picture itself (tiny grey frame, block matching),
                     so frozen objects stay where they were in the world while the phone pans
gl.js                WebGL2: camera through the effect shader, frozen objects, trails feedback
```

The detector runs on the GPU and moves to the CPU by itself if the drawing gets slow.
`?cpu` forces the CPU, `?gpu` keeps the GPU. The top-right corner shows the speed
(detections per second, ms per detection, frames per second).

## Running locally

Open the folder with any static server, e.g. VS Code **Live Server**, and visit `/`.
GitHub Pages serves `/signal` from `signal.html` and `/pewpew` from `pewpew/index.html`;
locally open `signal.html` and `pewpew/` directly if your server does not do that.

---

## 🖼️ Usage Rights for Images Generated with Signal
You are **free to use, modify, and share** any images or visuals generated with Signal for **personal or commercial purposes** — no attribution required.

---

## ⚠️ License & Code Usage

© 2025 synthymental. All rights reserved.

This project is **not open-source**. The source code, design, and all related materials are protected by copyright and may not be copied, modified, or redistributed without explicit permission from the author.

If you're interested in using the **Signal** engine or its logic in your own work, please get in touch for licensing options.

---

## 📬 Contact
Feel free to reach out via [GitHub](https://github.com/synthymental) or through other platforms linked in my profile.
