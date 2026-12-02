let p, force, rot;
let dir = -33;
let s = 0;
let imgW, imgH;

let btnSave;
let importIMG;

// Background behind the trail: 'white' | 'black'. The canvas itself stays transparent,
// the colour is the page behind it and is added to the PNG on export.
let bgColor = 'white';

// Tilt (gyroscope) control on phones. x = left/right tilt, y = forward/back tilt, in degrees,
// already mapped to the current screen orientation. x0/y0 = neutral position at switch-on.
const tilt = { on: false, listening: false, gotEvent: false, calibrated: false, x: 0, y: 0, x0: 0, y0: 0 };

function preload() {
  img = loadImage('img/car2.png');
}

function setup() {
  createCanvas(windowWidth, windowHeight);
  //background(0);

  btnSave = select('#savePNG');
  btnSave.mousePressed(btnSaverPNG);

  importIMG = select('#importIMG');
  importIMG.mousePressed(importImg);

  // Clear wipes the trail
  select('#clearBtn').mousePressed(() => clear());

  document.querySelectorAll('#bgSwitch button').forEach((b) =>
    b.addEventListener('click', () => setBg(b.dataset.bg))
  );
  setBg(bgColor);

  setupTilt();


  p = createVector(width / 2, height / 2);
  force = createVector(0, 0);

  // Phones have no B / N keys: start with a smaller car on small screens
  if (Math.min(width, height) < 600) s = -Math.round(img.width * 0.45);
  rectMode(CENTER);
  imageMode(CENTER);
  textAlign(CENTER, CENTER);
  textSize(80);
  frameRate(60);
  //angleMode(DEGREES);
}

function draw() {

  //if (s<=round(img.width*0.2)) {
  //  s=(-img.width);
  //}

  p.add(force);
  wrapAround();
  push();
  translate(p.x, p.y);
  rotate(33);
  rotate(dir);
  imgW = img.width+s;
  imgH =img.height+s;
  if (imgW <= 1) {
    imgW=1;
  }
  if (imgH <= 1) {
    imgH=1;
  }
  image(img, 0, 0, imgW, imgH);
  pop();


  if (keyIsDown(87)) {
    let acceleration = p5.Vector.fromAngle(dir, 0.5);
    force.add(acceleration);
  }
  if (keyIsDown(83)) {
    let deceleration = p5.Vector.fromAngle(dir, -0.5);
    force.add(deceleration);
  }
  if (keyIsDown(68)) {
    dir += 0.04;
  }
  if (keyIsDown(65)) {
    dir -= 0.04;
  }

  if (keyIsDown(66)) {
    s -= 2;
  }
  if (keyIsDown(78)) {
    s += 2;
  }

  // Tilt control: lean the phone left/right to steer, tilt the top away to speed up,
  // towards you to brake / reverse. Same strength as holding the keys at full tilt.
  if (tilt.on && tilt.calibrated) {
    const steer = constrain(deadZone(tilt.x - tilt.x0, 3) / 25, -1, 1);
    const gas = constrain(deadZone(tilt.y0 - tilt.y, 3) / 20, -1, 1);
    dir += steer * 0.05;
    force.add(p5.Vector.fromAngle(dir, gas * 0.5));
  }

  force.mult(0.96);
}

// When the car has completely left the screen it comes back from the opposite side,
// so it never gets lost (especially with tilt control on a phone).
function wrapAround() {
  const m = Math.max(img.width + s, img.height + s, 1) * 0.75; // a bit more than half the diagonal
  if (p.x < -m) p.x = width + m;
  else if (p.x > width + m) p.x = -m;
  if (p.y < -m) p.y = height + m;
  else if (p.y > height + m) p.y = -m;
}

function deadZone(v, d) {
  return Math.abs(v) < d ? 0 : v - Math.sign(v) * d;
}

// Keep the trail when the window / phone orientation changes size
function windowResized() {
  const src = drawingContext.canvas;
  const snap = document.createElement('canvas');
  snap.width = src.width;
  snap.height = src.height;
  snap.getContext('2d').drawImage(src, 0, 0);
  resizeCanvas(windowWidth, windowHeight);
  drawingContext.save();
  drawingContext.setTransform(1, 0, 0, 1, 0, 0);
  drawingContext.drawImage(snap, 0, 0);
  drawingContext.restore();
}

function setBg(color) {
  bgColor = color;
  document.body.style.backgroundColor = color;
  document.documentElement.style.backgroundColor = color;
  document.querySelectorAll('#bgSwitch button').forEach((b) =>
    b.classList.toggle('active', b.dataset.bg === color)
  );
}

// Export = chosen background + trail, as PNG
function btnSaverPNG() {
  const src = drawingContext.canvas;
  const out = document.createElement('canvas');
  out.width = src.width;
  out.height = src.height;
  const g = out.getContext('2d');
  g.fillStyle = bgColor;
  g.fillRect(0, 0, out.width, out.height);
  g.drawImage(src, 0, 0);
  out.toBlob((blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'drift.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }, 'image/png');
}

// ---------------------------------------------------------------- tilt control (phones)

function setupTilt() {
  const touch = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
  if (!touch || !('DeviceOrientationEvent' in window)) return;

  const btn = document.getElementById('tiltBtn');
  document.getElementById('tiltRow').classList.remove('hidden');
  document.getElementById('hint').textContent =
    'Turn on tilt control, hold the phone comfortably — that is "neutral" — and tilt it to drive';

  btn.addEventListener('click', async () => {
    if (tilt.on) {
      tilt.on = false;
      btn.textContent = 'Tilt control: off';
      btn.classList.remove('primary');
      return;
    }
    // iPhone / iPad (and some newer browsers) ask for permission, and only from a tap.
    // The answer is not trusted blindly: we listen anyway and judge by whether events arrive.
    let answer = 'granted';
    if (typeof DeviceOrientationEvent.requestPermission === 'function') {
      try {
        answer = await DeviceOrientationEvent.requestPermission();
      } catch (e) {
        answer = 'denied';
      }
    }
    if (!tilt.listening) {
      window.addEventListener('deviceorientation', onTilt);
      window.addEventListener('orientationchange', () => { tilt.calibrated = false; });
      tilt.listening = true;
    }
    tilt.on = true;
    tilt.calibrated = false; // next reading becomes the neutral position
    btn.textContent = 'Tilt control: on';
    btn.classList.add('primary');
    setTimeout(() => {
      if (tilt.on && !tilt.gotEvent) {
        tilt.on = false;
        btn.classList.remove('primary');
        btn.textContent = answer === 'granted' ? 'Tilt control: no sensor' : 'Tilt control: not allowed';
      }
    }, 1500);
  });
}

function onTilt(e) {
  if (e.beta === null || e.gamma === null) return;
  tilt.gotEvent = true;
  const angle = ((screen.orientation && screen.orientation.angle) || window.orientation || 0);
  const b = e.beta, g = e.gamma;
  let x, y; // x: right side down = positive; y: top of the screen towards you = positive
  switch ((angle + 360) % 360) {
    case 90: x = b; y = -g; break;
    case 270: x = -b; y = g; break;
    case 180: x = -g; y = -b; break;
    default: x = g; y = b;
  }
  tilt.x = x;
  tilt.y = y;
  if (!tilt.calibrated) {
    tilt.x0 = x;
    tilt.y0 = y;
    tilt.calibrated = true;
  }
}

function importImg() {
  let input = createFileInput(handleFile);
  input.hide();
  input.elt.click();

  function handleFile(file) {
    if (file.type === 'image') {
      let newImg = createImg(file.data, '', '', () => {
        img = loadImage(newImg.elt.src, () => {
          // Вычисляем aspect ratio (соотношение ширины к высоте)
          let aspectRatio = img.height / img.width;
          let newWidth = 100;
          let newHeight = newWidth * aspectRatio;

          // Масштабируем изображение
          img.resize(newWidth, newHeight);
        }
        );
        newImg.remove();
      }
      );
      newImg.hide();
    } else {
    }
  }
}
