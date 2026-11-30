/**
 * Beauty filter test harness — runs in headless Chromium via Playwright.
 *
 * Renders the REAL BEAUTY_FRAG shader (via shared createBeautyPipeline) on
 * synthetic fixtures and scores the output against the clean ground truth.
 *
 * Exposes window.__AWE_TEST__.runFixture(spec) → metrics JSON.
 *
 * Metrics (all independent of the filter's own internals):
 *   acneRemoval        1 − |filtered−clean| / |lesioned−clean|   over acne mask
 *   rosaceaRemoval     same ratio on red-excess, over rosacea∩cheek mask
 *   residualRedExcess  mean red-excess(filtered) − red-excess(clean) on cheeks
 *   cleanSkinFidelity  mean|filtered−clean| on healthy skin (outside lesions)
 *   textureRetention   local-variance ratio filtered/clean on healthy skin
 *   nonSkinProtection  mean|filtered−lesioned| on non-skin pixels
 *   edgeBleed          mean|filtered−lesioned| on non-skin near face boundary
 *   psnr               filtered vs clean on face bbox
 *   ssim               lightweight single-window SSIM on face bbox
 *   flickerStd         per-pixel output std over 8 noisy renders, on cheeks
 *   perfMs             mean ms/frame over N draws (gl.finish each)
 *   passthroughMs      same for passthrough shader → ratio = relative cost
 */

import { createBeautyPipeline, createProgram } from '../../src/shared/gl-beauty.js';
import { VERT_SRC, PASSTHROUGH_FRAG } from '../../src/shared/beauty-shader.js';

const statusEl = document.getElementById('status');
const say = (t) => { statusEl.textContent = t; };

// ── GL setup ──
const glCanvas = document.createElement('canvas');
const gl = glCanvas.getContext('webgl2', { preserveDrawingBuffer: true })
        || glCanvas.getContext('webgl',  { preserveDrawingBuffer: true });
if (!gl) throw new Error('WebGL unavailable');

let pipeline = null;
let passthroughProg = null;
let curW = 0, curH = 0;

function ensureGL(w, h) {
  if (w === curW && h === curH && pipeline) return;
  glCanvas.width = w; glCanvas.height = h;
  gl.viewport(0, 0, w, h);
  pipeline = createBeautyPipeline(gl);
  passthroughProg = createProgram(gl, VERT_SRC, PASSTHROUGH_FRAG);
  curW = w; curH = h;
}

// ── Image loading ──
async function loadCanvas(url, w, h) {
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = () => rej(new Error(`load failed: ${url}`));
    i.src = url;
  });
  const c = document.createElement('canvas');
  c.width = w || img.naturalWidth; c.height = h || img.naturalHeight;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const imageDataOf = (c) => c.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, c.width, c.height);

// ── Render helpers ──
function renderBeauty(inputCanvas, cheekCanvas, w, h, strength, debugMode = 0) {
  ensureGL(w, h);
  pipeline.uploadInput(inputCanvas);
  pipeline.uploadCheekMask(cheekCanvas);
  pipeline.render(w, h, strength, debugMode);
  gl.finish();
  const px = new Uint8Array(w * h * 4);
  gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
  return flipY(px, w, h); // readPixels is bottom-up → flip to match canvas order
}

function renderPassthrough(inputCanvas, w, h) {
  ensureGL(w, h);
  pipeline.uploadInput(inputCanvas);
  pipeline.bindQuad(passthroughProg);
  gl.uniform1i(gl.getUniformLocation(passthroughProg, 'u_texture'), 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.finish();
}

function flipY(px, w, h) {
  const out = new Uint8Array(px.length);
  const row = w * 4;
  for (let y = 0; y < h; y++) {
    out.set(px.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  }
  return out;
}

// ── Metric helpers ──
const absDiff = (a, b, i) => (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])) / 3;
const redExcess = (d, i) => d[i] - (d[i + 1] + d[i + 2]) * 0.5;
const luma = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

function meanOver(data, mask, thresh, fn) {
  let sum = 0, n = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (mask[i >> 2] > thresh) { sum += fn(i); n++; }
  }
  return n ? { mean: sum / n, n } : { mean: 0, n: 0 };
}

// mask array (float 0..1) from ImageData R channel
function maskChannel(id) {
  const m = new Float32Array(id.width * id.height);
  for (let i = 0; i < m.length; i++) m[i] = id.data[i * 4] / 255;
  return m;
}

// local luma variance in 5x5 window, averaged over mask
function localVariance(data, w, h, mask, thresh) {
  let sum = 0, n = 0;
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      const idx = y * w + x;
      if (mask[idx] <= thresh) continue;
      let m = 0, m2 = 0, c = 0;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const l = luma(data, ((y + dy) * w + (x + dx)) * 4);
        m += l; m2 += l * l; c++;
      }
      m /= c; m2 /= c;
      sum += Math.max(0, m2 - m * m); n++;
    }
  }
  return n ? sum / n : 0;
}

// dilate mask by radius (box) — for edge band
function dilate(mask, w, h, r) {
  const out = new Float32Array(mask.length);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let mx = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < h && xx >= 0 && xx < w) mx = Math.max(mx, mask[yy * w + xx]);
    }
    out[y * w + x] = mx;
  }
  return out;
}

function computeMetrics(clean, lesioned, filtered, masks, w, h) {
  const C = clean.data, L = lesioned.data, F = filtered;
  const { acne, rosacea, cheek, skin } = masks;

  // combined lesion-free healthy-skin mask
  const healthy = new Float32Array(skin.length);
  for (let i = 0; i < skin.length; i++) {
    healthy[i] = (skin[i] > 0.5 && acne[i] < 0.1 && rosacea[i] < 0.1) ? 1 : 0;
  }
  // rosacea ∩ cheek
  const rosaceaCheek = new Float32Array(skin.length);
  for (let i = 0; i < skin.length; i++) rosaceaCheek[i] = Math.min(rosacea[i], cheek[i]);

  // 1. acne removal ratio
  const acneDen = meanOver(L, acne, 0.3, (i) => absDiff(L, C, i)).mean;
  const acneNum = meanOver(F, acne, 0.3, (i) => absDiff(F, C, i)).mean;
  const acneRemoval = acneDen > 0.5 ? 1 - acneNum / acneDen : null;

  // 2. rosacea removal on red-excess over rosacea∩cheek
  const rosDen = meanOver(L, rosaceaCheek, 0.3, (i) => Math.max(0, redExcess(L, i) - redExcess(C, i))).mean;
  const rosNum = meanOver(F, rosaceaCheek, 0.3, (i) => Math.max(0, redExcess(F, i) - redExcess(C, i))).mean;
  const rosaceaRemoval = rosDen > 0.5 ? 1 - rosNum / rosDen : null;

  // 3. residual red-excess on cheeks (filtered minus clean)
  const residualRedExcess = meanOver(F, rosaceaCheek, 0.3, (i) => redExcess(F, i) - redExcess(C, i)).mean;

  // 4. clean-skin fidelity (mean abs diff on healthy skin)
  const cleanSkinFidelity = meanOver(F, healthy, 0.5, (i) => absDiff(F, C, i)).mean;

  // 5. texture retention: local variance ratio on healthy skin
  const varF = localVariance(F, w, h, healthy, 0.5);
  const varC = localVariance(C, w, h, healthy, 0.5);
  const textureRetention = varC > 0.01 ? varF / varC : null;

  // 6. non-skin protection: |filtered − lesioned| on non-skin
  const nonSkin = new Float32Array(skin.length);
  for (let i = 0; i < skin.length; i++) nonSkin[i] = skin[i] < 0.3 ? 1 : 0;
  const nonSkinProtection = meanOver(F, nonSkin, 0.5, (i) => absDiff(F, L, i)).mean;

  // 7. edge bleed: non-skin pixels within 6px of skin boundary
  const dil = dilate(skin, w, h, 6);
  const band = new Float32Array(skin.length);
  for (let i = 0; i < skin.length; i++) band[i] = (dil[i] > 0.5 && skin[i] < 0.3) ? 1 : 0;
  const edgeBleed = meanOver(F, band, 0.5, (i) => absDiff(F, L, i)).mean;

  // 8+9. PSNR + lightweight SSIM over face bbox (skin>0.3 bounding box)
  let x0 = w, x1 = 0, y0 = h, y1 = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (skin[y * w + x] > 0.3) {
      if (x < x0) x0 = x; if (x > x1) x1 = x;
      if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
  }
  let mse = 0, n = 0;
  let mf = 0, mc = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = (y * w + x) * 4;
    const lf = luma(F, i), lc = luma(C, i);
    mse += (lf - lc) * (lf - lc); mf += lf; mc += lc; n++;
  }
  mse /= Math.max(1, n); mf /= Math.max(1, n); mc /= Math.max(1, n);
  const psnr = mse > 0 ? 10 * Math.log10(255 * 255 / mse) : 99;
  let vf = 0, vc = 0, cov = 0;
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = (y * w + x) * 4;
    const df = luma(F, i) - mf, dc = luma(C, i) - mc;
    vf += df * df; vc += dc * dc; cov += df * dc;
  }
  vf /= Math.max(1, n); vc /= Math.max(1, n); cov /= Math.max(1, n);
  const ssim = ((2 * mf * mc + 6.5) * (2 * cov + 58.5)) /
               ((mf * mf + mc * mc + 6.5) * (vf + vc + 58.5));

  return {
    acneRemoval, rosaceaRemoval, residualRedExcess,
    cleanSkinFidelity, textureRetention, nonSkinProtection,
    edgeBleed, psnr, ssim,
  };
}

// ── Flicker: render K noisy copies, measure output std on cheeks ──
function flickerTest(inputCanvas, cheekCanvas, w, h, strength, cheekMask, frames = 8) {
  const base = imageDataOf(inputCanvas);
  const outputs = [];
  let rngState = 12345;
  const rand = () => { rngState = (rngState * 1103515245 + 12345) & 0x7fffffff; return rngState / 0x7fffffff; };
  for (let f = 0; f < frames; f++) {
    const noisy = new Uint8ClampedArray(base.data);
    for (let i = 0; i < noisy.length; i += 4) {
      const nz = (rand() + rand() + rand() - 1.5) * 2 * 3.0; // ~N(0, ~1.5)
      noisy[i] += nz; noisy[i + 1] += nz; noisy[i + 2] += nz;
    }
    const nc = document.createElement('canvas');
    nc.width = w; nc.height = h;
    nc.getContext('2d').putImageData(new ImageData(noisy, w, h), 0, 0);
    outputs.push(renderBeauty(nc, cheekCanvas, w, h, strength));
  }
  // per-pixel std on cheek mask
  let sum = 0, n = 0;
  for (let i = 0; i < w * h; i++) {
    if (cheekMask[i] <= 0.5) continue;
    const p = i * 4;
    let m = 0, m2 = 0;
    for (let f = 0; f < frames; f++) { const l = luma(outputs[f], p); m += l; m2 += l * l; }
    m /= frames; m2 /= frames;
    sum += Math.sqrt(Math.max(0, m2 - m * m)); n++;
  }
  return n ? sum / n : 0;
}

// ── Perf: mean ms/frame over draws ──
function perfTest(inputCanvas, cheekCanvas, w, h, strength, draws = 60) {
  ensureGL(w, h);
  const sync = () => { const p = new Uint8Array(4); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, p); };
  pipeline.uploadInput(inputCanvas);
  pipeline.uploadCheekMask(cheekCanvas);
  // warmup
  for (let i = 0; i < 5; i++) { pipeline.render(w, h, strength, 0); }
  sync();
  const t0 = performance.now();
  for (let i = 0; i < draws; i++) { pipeline.render(w, h, strength, 0); }
  sync(); // readPixels forces a real round-trip (gl.finish is a no-op in headless cmd-buffer GL)
  const beautyMs = (performance.now() - t0) / draws;

  pipeline.uploadInput(inputCanvas);
  pipeline.bindQuad(passthroughProg);
  gl.uniform1i(gl.getUniformLocation(passthroughProg, 'u_texture'), 0);
  for (let i = 0; i < 5; i++) gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  sync();
  const t1 = performance.now();
  for (let i = 0; i < draws; i++) gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  sync();
  const passMs = (performance.now() - t1) / draws;

  return { beautyMs, passMs, ratio: passMs > 0.001 ? beautyMs / passMs : null };
}

// ── Main entry ──
async function runFixture(spec) {
  // spec: {baseId, variant, cleanUrl, lesionedUrl, cheekMaskUrl, acneMaskUrl, rosaceaMaskUrl, skinMaskUrl, strengths[], perfSize}
  const cleanC = await loadCanvas(spec.cleanUrl);
  const w = cleanC.width, h = cleanC.height;
  const lesionedC = await loadCanvas(spec.lesionedUrl, w, h);
  const cheekC = await loadCanvas(spec.cheekMaskUrl, w, h);
  const acneM = maskChannel(imageDataOf(await loadCanvas(spec.acneMaskUrl, w, h)));
  const rosaceaM = maskChannel(imageDataOf(await loadCanvas(spec.rosaceaMaskUrl, w, h)));
  const cheekM = maskChannel(imageDataOf(cheekC));
  const skinM = maskChannel(imageDataOf(await loadCanvas(spec.skinMaskUrl, w, h)));
  const clean = imageDataOf(cleanC);
  const lesioned = imageDataOf(lesionedC);
  const masks = { acne: acneM, rosacea: rosaceaM, cheek: cheekM, skin: skinM };

  const strengths = spec.strengths || [25, 50, 75, 100];
  const byStrength = {};
  let filteredPng = null;
  for (const s of strengths) {
    const filtered = renderBeauty(lesionedC, cheekC, w, h, s / 100);
    byStrength[s] = computeMetrics(clean, lesioned, filtered, masks, w, h);
    if (s === strengths[strengths.length - 1]) {
      // save last-strength render for the report
      const fc = document.createElement('canvas');
      fc.width = w; fc.height = h;
      fc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(filtered.buffer), w, h), 0, 0);
      filteredPng = fc.toDataURL('image/png');
    }
  }

  // optional debug-mode render (u_debugMode): 1 = acneFocus/skin overlay, 2 = split view
  let debugPng = null;
  if (spec.debugMode) {
    const dbg = renderBeauty(lesionedC, cheekC, w, h, (spec.debugStrength ?? 50) / 100, spec.debugMode);
    const dc = document.createElement('canvas');
    dc.width = w; dc.height = h;
    dc.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(dbg.buffer), w, h), 0, 0);
    debugPng = dc.toDataURL('image/png');
  }

  // flicker at mid strength
  const flickerStd = flickerTest(lesionedC, cheekC, w, h, 0.5, cheekM);

  // perf at fixed size
  const pw = spec.perfSize?.w || 1280, ph = spec.perfSize?.h || 720;
  const perfInput = document.createElement('canvas');
  perfInput.width = pw; perfInput.height = ph;
  perfInput.getContext('2d').drawImage(lesionedC, 0, 0, pw, ph);
  const perfCheek = document.createElement('canvas');
  perfCheek.width = pw; perfCheek.height = ph;
  perfCheek.getContext('2d').drawImage(cheekC, 0, 0, pw, ph);
  const perf = perfTest(perfInput, perfCheek, pw, ph, 0.5);

  // renderer string (SwiftShader vs real GPU)
  const dbg = gl.getExtension('WEBGL_debug_renderer_info');
  const renderer = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : 'unknown';

  return {
    baseId: spec.baseId, variant: spec.variant, w, h,
    byStrength, flickerStd, perf, renderer, filteredPng, debugPng,
  };
}

window.__AWE_TEST__ = { runFixture };
say('ready');
