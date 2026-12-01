# synthymental

Source of [synthymental.com](https://synthymental.com) — a collection of small browser tools
and creative-coding experiments, served by GitHub Pages straight from the `main` branch
(custom domain set in `CNAME`). Anything pushed to `main` goes live.

## Live tools

| URL | Source | What it is |
|---|---|---|
| [/](https://synthymental.com/) | `index.html` | Main page with the list of tools |
| [/signal](https://synthymental.com/signal) | `signal.html`, `3.png` | **Signal v3** — image dithering tool |
| [/pewpew](https://synthymental.com/pewpew) | `pewpew/` | **pewpew** — hand-tracked physics toy (p5.js + ml5 handPose + matter.js) |
| [/vision](https://synthymental.com/vision) | `vision/` | **Vision v1** — object detection with ml5 COCO-SSD |
| [/HMF.js/](https://synthymental.com/HMF.js/) | `HMF.js/` | **Heavy Mental Font** — animated "coral" type |
| [/racimg](https://synthymental.com/racimg) | `racimg/` | **racimg** — drive an image around with WASD, it leaves a trail (formerly IMGracing) |
| [/about](https://synthymental.com/about) | `about/` | About page |

## Layout

```
index.html          main page
signal.html, 3.png  Signal — kept at the root on purpose, do not move or edit
favicon.png         site icon (also used by Signal)
pewpew/  vision/  HMF.js/  racimg/  about/   one folder per live tool
assets/previews/    hover previews used on the main page
archive/            projects that are not linked from the main page (see archive/README.md)
```

Every tool is self-contained: its HTML, JS, CSS and assets live in its own folder.
Libraries (p5.js, ml5) are loaded from CDNs, except `pewpew/matter.js`.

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
