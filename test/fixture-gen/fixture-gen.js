/**
 * Fixture generator — runs in headless Chromium via Playwright.
 *
 * For each clean base image:
 *   1. Detect MediaPipe FaceLandmarker landmarks (IMAGE mode, local model+wasm)
 *   2. Paint deterministic synthetic lesions (acne spots, rosacea patches)
 *      inside landmark-derived cheek/forehead/chin regions
 *   3. Emit ground-truth masks: acne, rosacea, cheek (via SHARED paintCheekMask
 *      — identical to production u_cheekMask), skin (face oval minus features)
 *
 * Exposes window.__FIXTURE_GEN__ for the Node driver.
 */

import { paintCheekMask, pickPoint, averagePoint, pointDistance } from '../../src/shared/cheek-mask.js';
import { FaceLandmarker, FilesetResolver } from '/node_modules/@mediapipe/tasks-vision/vision_bundle.mjs';

const statusEl = document.getElementById('status');
const say = (t) => { statusEl.textContent = t; };

// ── Seeded RNG (mulberry32) — deterministic fixtures ──
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hashSeed(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

// ── MediaPipe FaceLandmarker (local model + wasm) ──
let landmarker = null;
async function initLandmarker() {
  if (landmarker) return;
  const vision = await FilesetResolver.forVisionTasks('/node_modules/@mediapipe/tasks-vision/wasm');
  landmarker = await FaceLandmarker.createFromOptions(vision, {
    baseOptions: { modelAssetPath: '/test/fixtures/models/face_landmarker.task', delegate: 'GPU' },
    runningMode: 'IMAGE',
    numFaces: 1,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`load failed: ${url}`));
    img.src = url;
  });
}

// ── Landmark-derived geometry (mirrors paintCheekMask math) ──
function faceGeometry(landmarks, w, h) {
  const forehead = pickPoint(landmarks, 10, { x: 0.5, y: 0.2 });
  const chin = pickPoint(landmarks, 152, { x: 0.5, y: 0.8 });
  const nose = pickPoint(landmarks, 4, { x: 0.5, y: 0.5 });
  const jawLeft = pickPoint(landmarks, 234, { x: 0.22, y: 0.55 });
  const jawRight = pickPoint(landmarks, 454, { x: 0.78, y: 0.55 });
  const leftEye = averagePoint([
    pickPoint(landmarks, 33, { x: 0.36, y: 0.4 }),
    pickPoint(landmarks, 133, { x: 0.42, y: 0.4 }),
    pickPoint(landmarks, 159, { x: 0.39, y: 0.38 }),
    pickPoint(landmarks, 145, { x: 0.39, y: 0.42 }),
  ]);
  const rightEye = averagePoint([
    pickPoint(landmarks, 263, { x: 0.64, y: 0.4 }),
    pickPoint(landmarks, 362, { x: 0.58, y: 0.4 }),
    pickPoint(landmarks, 386, { x: 0.61, y: 0.38 }),
    pickPoint(landmarks, 374, { x: 0.61, y: 0.42 }),
  ]);
  const mouthLeft = pickPoint(landmarks, 61, { x: 0.42, y: 0.66 });
  const mouthRight = pickPoint(landmarks, 291, { x: 0.58, y: 0.66 });
  const mouthCenter = averagePoint([mouthLeft, mouthRight]);
  const faceWidth = pointDistance(jawLeft, jawRight, w, h);
  const faceHeight = pointDistance(forehead, chin, w, h);
  const eyeLineY = ((leftEye.y + rightEye.y) * 0.5) * h;
  const mouthLineY = mouthCenter.y * h;
  const cheekCenterY = eyeLineY * 0.4 + mouthLineY * 0.6 + faceHeight * 0.02;
  const leftCenterX = (jawLeft.x * 0.52 + nose.x * 0.48) * w;
  const rightCenterX = (jawRight.x * 0.52 + nose.x * 0.48) * w;
  const sideWidthLeft = Math.abs(nose.x - jawLeft.x) * w;
  const sideWidthRight = Math.abs(jawRight.x - nose.x) * w;
  const cheekRadiusY = Math.max((mouthLineY - eyeLineY) * 0.58, faceHeight * 0.14);
  const leftRadiusX = Math.max(sideWidthLeft * 0.72, faceWidth * 0.14);
  const rightRadiusX = Math.max(sideWidthRight * 0.72, faceWidth * 0.14);

  return {
    w, h, faceWidth, faceHeight, eyeLineY, mouthLineY,
    leftEye: { x: leftEye.x * w, y: leftEye.y * h },
    rightEye: { x: rightEye.x * w, y: rightEye.y * h },
    mouth: { x: mouthCenter.x * w, y: mouthCenter.y * h },
    nose: { x: nose.x * w, y: nose.y * h },
    forehead: { x: forehead.x * w, y: forehead.y * h },
    chin: { x: chin.x * w, y: chin.y * h },
    cheeks: [
      { cx: leftCenterX, cy: cheekCenterY, rx: leftRadiusX, ry: cheekRadiusY },
      { cx: rightCenterX, cy: cheekCenterY, rx: rightRadiusX, ry: cheekRadiusY },
    ],
    foreheadRegion: { cx: forehead.x * w, cy: eyeLineY - faceHeight * 0.22, rx: faceWidth * 0.30, ry: faceHeight * 0.13 },
    chinRegion: { cx: chin.x * w, cy: mouthLineY + faceHeight * 0.10, rx: faceWidth * 0.16, ry: faceHeight * 0.08 },
  };
}

// Random point inside ellipse {cx,cy,rx,ry}
function inEllipse(rng, e) {
  const a = rng() * Math.PI * 2;
  const r = Math.sqrt(rng());
  return { x: e.cx + Math.cos(a) * r * e.rx, y: e.cy + Math.sin(a) * r * e.ry };
}
function pointInEllipse(x, y, e) {
  const dx = (x - e.cx) / e.rx, dy = (y - e.cy) / e.ry;
  return dx * dx + dy * dy <= 1;
}

// ── Skin-color test (JS port of the shader's skinMask baseSkin path) ──
// Used to keep synthetic lesions on REAL skin — a spot painted on a hat,
// hair, or background is an invalid test case (no skin filter can remove it).
function sstep(e0, e1, x) {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}
function skinColorScore(r, g, b) {
  const y = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  const cb = 0.5 + (-0.168736 * r - 0.331264 * g + 0.5 * b) / 255;
  const cr = 0.5 + (0.5 * r - 0.418688 * g - 0.081312 * b) / 255;
  const cbMask = sstep(0.35, 0.40, cb) * (1 - sstep(0.55, 0.62, cb));
  const crMask = sstep(0.45, 0.50, cr) * (1 - sstep(0.70, 0.78, cr));
  const bright = sstep(0.10, 0.25, y);
  const spread = (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
  const saturation = sstep(0.05, 0.12, spread);
  const warmth = sstep(0.02, 0.08, (r - b) / 255);
  return cbMask * crMask * bright * saturation * warmth;
}

// ── Acne spot painting ──
// Per-pixel red-shift of real skin (like rosacea but localized + slight
// darkening). Keeps pixels inside skin chroma so the filter's skin gate
// accepts them — opaque overlay blobs would read as scabs and be gated out.
// skinData: the face-oval skin mask — spots must sit on REAL facial skin
// (skinColorScore alone also accepts skin-toned hair/background, which are
// invalid test cases and can't be meaningfully filled).
function paintAcneSpots(imageData, maskData, geo, rng, count, skinData) {
  const { data } = imageData;
  const md = maskData.data;
  const sd = skinData.data;
  const w = geo.w, h = geo.h;
  const BORDER = 16; // ring sampling clips at frame edges — keep spots away
  const regions = [
    ...geo.cheeks.map(e => ({ e, w: 0.62 })),           // cheeks get most spots
    { e: geo.foreheadRegion, w: 0.20 },
    { e: geo.chinRegion, w: 0.18 },
  ];
  const totalW = regions.reduce((s, r) => s + r.w, 0);
  const spots = [];

  for (let i = 0; i < count; i++) {
    let pick = rng() * totalW, region = regions[0].e;
    for (const r of regions) { pick -= r.w; if (pick <= 0) { region = r.e; break; } }
    const p = inEllipse(rng, region);
    // keep spots off eyes/mouth/nose
    if (pointInEllipse(p.x, p.y, { cx: geo.leftEye.x, cy: geo.leftEye.y, rx: geo.faceWidth * 0.09, ry: geo.faceHeight * 0.06 })) continue;
    if (pointInEllipse(p.x, p.y, { cx: geo.rightEye.x, cy: geo.rightEye.y, rx: geo.faceWidth * 0.09, ry: geo.faceHeight * 0.06 })) continue;
    if (pointInEllipse(p.x, p.y, { cx: geo.mouth.x, cy: geo.mouth.y, rx: geo.faceWidth * 0.12, ry: geo.faceHeight * 0.07 })) continue;
    if (pointInEllipse(p.x, p.y, { cx: geo.nose.x, cy: geo.nose.y, rx: geo.faceWidth * 0.08, ry: geo.faceHeight * 0.12 })) continue;
    // keep spots inside the frame
    if (p.x < BORDER || p.x > w - BORDER || p.y < BORDER || p.y > h - BORDER) continue;
    // keep spots on REAL facial skin — reject hat/hair/background (invalid test cases)
    const ci = (Math.round(p.y) * w + Math.round(p.x)) * 4;
    if (skinColorScore(data[ci], data[ci + 1], data[ci + 2]) < 0.35) continue;
    if (sd[ci] < 128) continue;

    const radius = 3 + rng() * 5;                     // 3–8 px (small → keeps avgSkin credit)
    const intensity = 0.9 + rng() * 0.5;              // per-spot severity (0.9–1.4)
    const hasHead = rng() < 0.25;
    const x0 = Math.max(0, Math.floor(p.x - radius)), x1 = Math.min(w - 1, Math.ceil(p.x + radius));
    const y0 = Math.max(0, Math.floor(p.y - radius)), y1 = Math.min(h - 1, Math.ceil(p.y + radius));

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const dx = (x - p.x) / radius, dy = (y - p.y) / radius;
        const d2 = dx * dx + dy * dy;
        if (d2 > 1) continue;
        const fall = Math.cos(Math.sqrt(d2) * Math.PI * 0.5); // 1→0 smooth
        const core = Math.pow(fall, 1.4);                    // tighter core → defined edge → triggers detector
        const s = intensity * core;
        const idx = (y * w + x) * 4;
        // red-shift: +R, −G, −B → inflamed papule.
        // Capped so spot-center Cr stays < ~0.75 (shader skin ceiling is 0.78).
        data[idx]     = Math.min(255, data[idx]     + 50 * s);
        data[idx + 1] = Math.max(0,   data[idx + 1] - 20 * s);
        data[idx + 2] = Math.max(0,   data[idx + 2] - 16 * s);
        // darkening toward center (raised bump shadow)
        const dark = 15 * s * core;
        data[idx]     = Math.max(0, data[idx]     - dark);
        data[idx + 1] = Math.max(0, data[idx + 1] - dark);
        data[idx + 2] = Math.max(0, data[idx + 2] - dark);
        // record mask
        const mv = Math.min(255, fall * fall * 255);
        if (mv > md[idx]) { md[idx] = mv; md[idx + 1] = mv; md[idx + 2] = mv; md[idx + 3] = 255; }
      }
    }

    // whitish head on some pustules
    if (hasHead) {
      const hr = radius * 0.35;
      const hx0 = Math.max(0, Math.floor(p.x - hr)), hx1 = Math.min(w - 1, Math.ceil(p.x + hr));
      const hy0 = Math.max(0, Math.floor(p.y - hr)), hy1 = Math.min(h - 1, Math.ceil(p.y + hr));
      for (let y = hy0; y <= hy1; y++) for (let x = hx0; x <= hx1; x++) {
        const dx = (x - p.x) / hr, dy = (y - p.y) / hr;
        const d2 = dx * dx + dy * dy;
        if (d2 > 1) continue;
        const s = Math.cos(Math.sqrt(d2) * Math.PI * 0.5) * 0.5;
        const idx = (y * w + x) * 4;
        data[idx]     = Math.min(255, data[idx]     + 60 * s);
        data[idx + 1] = Math.min(255, data[idx + 1] + 55 * s);
        data[idx + 2] = Math.min(255, data[idx + 2] + 45 * s);
      }
    }

    spots.push({ x: p.x, y: p.y, r: radius });
  }
  return spots;
}

// ── Rosacea painting (per-pixel diffuse redness on cheeks) ──
function paintRosacea(imageData, maskData, geo, rng, severity) {
  const { data } = imageData;
  const md = maskData.data;
  const w = geo.w, h = geo.h;
  // red-excess added at patch center: mild ~22, moderate ~40, severe ~62 (0-255)
  const peakExcess = severity === 'severe' ? 62 : severity === 'moderate' ? 40 : 22;
  const patchCount = severity === 'severe' ? 3 : 2;

  for (const cheek of geo.cheeks) {
    for (let p = 0; p < patchCount; p++) {
      const c = inEllipse(rng, { cx: cheek.cx, cy: cheek.cy, rx: cheek.rx * 0.5, ry: cheek.ry * 0.5 });
      const rx = cheek.rx * (0.55 + rng() * 0.35);
      const ry = cheek.ry * (0.55 + rng() * 0.35);
      const strength = peakExcess * (0.7 + rng() * 0.5);
      const x0 = Math.max(0, Math.floor(c.x - rx)), x1 = Math.min(w - 1, Math.ceil(c.x + rx));
      const y0 = Math.max(0, Math.floor(c.y - ry)), y1 = Math.min(h - 1, Math.ceil(c.y + ry));
      for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
          const dx = (x - c.x) / rx, dy = (y - c.y) / ry;
          const d2 = dx * dx + dy * dy;
          if (d2 > 1) continue;
          const fall = Math.cos(Math.sqrt(d2) * Math.PI * 0.5); // smooth 1→0
          const add = strength * fall * fall;
          const i = (y * w + x) * 4;
          data[i] = Math.min(255, data[i] + add);
          data[i + 1] = Math.max(0, data[i + 1] - add * 0.30);
          data[i + 2] = Math.max(0, data[i + 2] - add * 0.22);
          const mi = (y * w + x) * 4;
          const mv = Math.min(255, fall * fall * 255);
          if (mv > md[mi]) { md[mi] = mv; md[mi + 1] = mv; md[mi + 2] = mv; md[mi + 3] = 255; }
        }
      }
    }
  }
}

// ── Skin mask: face oval minus eyes/brows/lips ──
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const LEFT_EYE_C = [33, 133, 159, 145], RIGHT_EYE_C = [263, 362, 386, 374];
const LEFT_BROW = [70, 63, 105, 66, 107], RIGHT_BROW = [336, 296, 334, 293, 300];
const MOUTH_C = [61, 291, 0, 17];

function paintSkinMask(ctx, landmarks, geo, w, h) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#fff';
  ctx.beginPath();
  FACE_OVAL.forEach((idx, i) => {
    const p = landmarks[idx];
    if (!p) return;
    const x = p.x * w, y = p.y * h;
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.closePath();
  ctx.fill();

  // cut eyes, brows, mouth
  const cut = (cx, cy, rx, ry) => {
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.translate(cx, cy); ctx.scale(Math.max(rx, 1), Math.max(ry, 1));
    ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  };
  const le = averagePoint(LEFT_EYE_C.map(i => pickPoint(landmarks, i, { x: 0.36, y: 0.4 })));
  const re = averagePoint(RIGHT_EYE_C.map(i => pickPoint(landmarks, i, { x: 0.64, y: 0.4 })));
  const lb = averagePoint(LEFT_BROW.map(i => pickPoint(landmarks, i, { x: 0.36, y: 0.33 })));
  const rb = averagePoint(RIGHT_BROW.map(i => pickPoint(landmarks, i, { x: 0.64, y: 0.33 })));
  const mo = averagePoint(MOUTH_C.map(i => pickPoint(landmarks, i, { x: 0.5, y: 0.66 })));
  const eyeRx = geo.faceWidth * 0.085, eyeRy = geo.faceHeight * 0.055;
  cut(le.x * w, le.y * h, eyeRx, eyeRy);
  cut(re.x * w, re.y * h, eyeRx, eyeRy);
  cut(lb.x * w, lb.y * h, geo.faceWidth * 0.075, geo.faceHeight * 0.035);
  cut(rb.x * w, rb.y * h, geo.faceWidth * 0.075, geo.faceHeight * 0.035);
  cut(mo.x * w, mo.y * h, geo.faceWidth * 0.115, geo.faceHeight * 0.065);
}

// ── Variant definitions ──
const VARIANTS = {
  'acne':            { acne: true,  rosacea: null },
  'rosacea-mild':    { acne: false, rosacea: 'mild' },
  'rosacea-severe':  { acne: false, rosacea: 'severe' },
  'combo-severe':    { acne: true,  rosacea: 'severe' },
};

function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}

async function generateFixture(imageUrl, baseId, maxDim = 900) {
  await initLandmarker();
  const img = await loadImage(imageUrl);
  const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.round(img.naturalWidth * scale);
  const h = Math.round(img.naturalHeight * scale);

  const base = makeCanvas(w, h);
  base.getContext('2d').drawImage(img, 0, 0, w, h);

  const detection = landmarker.detect(base);
  const landmarks = detection && detection.faceLandmarks && detection.faceLandmarks.length
    ? detection.faceLandmarks[0] : null;
  if (!landmarks) return { ok: false, reason: 'no-face', baseId };

  const geo = faceGeometry(landmarks, w, h);

  // cheek mask via SHARED code — identical to production u_cheekMask
  const cheekCanvas = makeCanvas(w, h);
  paintCheekMask(cheekCanvas.getContext('2d'), w, h, landmarks);

  // skin mask
  const skinCanvas = makeCanvas(w, h);
  const skinCtx = skinCanvas.getContext('2d');
  paintSkinMask(skinCtx, landmarks, geo, w, h);

  const variants = {};
  for (const [name, def] of Object.entries(VARIANTS)) {
    const rng = mulberry32(hashSeed(`${baseId}:${name}`));
    const lesioned = makeCanvas(w, h);
    const lctx = lesioned.getContext('2d');
    lctx.drawImage(base, 0, 0);
    const acneMask = makeCanvas(w, h);
    const amCtx = acneMask.getContext('2d');
    amCtx.fillStyle = '#000'; amCtx.fillRect(0, 0, w, h);
    const rosaceaMask = makeCanvas(w, h);
    const rmCtx = rosaceaMask.getContext('2d');
    rmCtx.fillStyle = '#000'; rmCtx.fillRect(0, 0, w, h);

    let spots = [];
    if (def.acne || def.rosacea) {
      const id = lctx.getImageData(0, 0, w, h);
      if (def.acne) {
        const amd = amCtx.getImageData(0, 0, w, h);
        const count = 15 + Math.floor(rng() * 20); // 15–34 spots
        spots = paintAcneSpots(id, amd, geo, rng, count, skinCtx.getImageData(0, 0, w, h));
        amCtx.putImageData(amd, 0, 0);
      }
      if (def.rosacea) {
        const rmd = rmCtx.getImageData(0, 0, w, h);
        paintRosacea(id, rmd, geo, rng, def.rosacea);
        rmCtx.putImageData(rmd, 0, 0);
      }
      lctx.putImageData(id, 0, 0);
    }

    variants[name] = {
      lesioned: lesioned.toDataURL('image/png'),
      acneMask: acneMask.toDataURL('image/png'),
      rosaceaMask: rosaceaMask.toDataURL('image/png'),
      spotCount: spots.length,
    };
  }

  return {
    ok: true, baseId, w, h,
    clean: base.toDataURL('image/png'),
    cheekMask: cheekCanvas.toDataURL('image/png'),
    skinMask: skinCanvas.toDataURL('image/png'),
    landmarks,
    geo: { cheeks: geo.cheeks, foreheadRegion: geo.foreheadRegion, chinRegion: geo.chinRegion, faceWidth: geo.faceWidth, faceHeight: geo.faceHeight },
    variants,
  };
}

window.__FIXTURE_GEN__ = { initLandmarker, generateFixture, VARIANTS };
say('ready');
