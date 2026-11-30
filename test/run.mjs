/**
 * Test runner — drives test/harness/ in headless Chromium over every
 * generated fixture × variant × strength, aggregates metrics, writes
 * test/results/<timestamp>/report.json (+ filtered.png per case).
 *
 * Usage: node test/run.mjs [--only <baseId>] [--variant <name>] [--strengths 25,50,75,100]
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const genDir = path.join(root, 'test', 'fixtures', 'generated');
const resultsRoot = path.join(root, 'test', 'results');
const PORT = 4181;

const args = process.argv.slice(2);
const get = (flag) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : null; };
const ONLY = get('--only');
const VARIANT = get('--variant');
const DEBUG = Number(get('--debug') || 0);
const STRENGTHS = (get('--strengths') || '25,50,75,100').split(',').map(Number);

const VARIANTS = ['acne', 'rosacea-mild', 'rosacea-severe', 'combo-severe'];

function startServer() {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: root, stdio: 'ignore',
  });
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 8000;
    (function poll() {
      fetch(`http://127.0.0.1:${PORT}/test/harness/index.html`)
        .then(r => (r.ok ? resolve(srv) : setTimeout(poll, 200)))
        .catch(() => (Date.now() > deadline ? reject(new Error('server did not start')) : setTimeout(poll, 200)));
    })();
  });
}

function saveDataUrl(dataUrl, filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.from(dataUrl.split(',')[1], 'base64'));
}

const mean = (arr) => arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : null;

async function main() {
  const bases = fs.readdirSync(genDir).filter(d =>
    fs.existsSync(path.join(genDir, d, 'meta.json')) && (!ONLY || d === ONLY));

  if (!bases.length) {
    console.error('No generated fixtures found. Run: node scripts/build-fixtures.mjs');
    process.exit(1);
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const outDir = path.join(resultsRoot, stamp);
  fs.mkdirSync(outDir, { recursive: true });

  const srv = await startServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });

  const cases = [];
  try {
    const page = await browser.newPage();
    page.on('pageerror', e => console.error('[pageerror]', e.message));
    await page.goto(`http://127.0.0.1:${PORT}/test/harness/index.html`);
    await page.waitForFunction(() => window.__AWE_TEST__, { timeout: 30000 });

    for (const baseId of bases) {
      const bDir = path.join(genDir, baseId);
      for (const variant of VARIANTS) {
        if (VARIANT && variant !== VARIANT) continue;
        const vDir = path.join(bDir, variant);
        if (!fs.existsSync(path.join(vDir, 'lesioned.png'))) continue;

        const spec = {
          baseId, variant,
          cleanUrl: `/test/fixtures/generated/${baseId}/clean.png`,
          lesionedUrl: `/test/fixtures/generated/${baseId}/${variant}/lesioned.png`,
          cheekMaskUrl: `/test/fixtures/generated/${baseId}/cheek-mask.png`,
          acneMaskUrl: `/test/fixtures/generated/${baseId}/${variant}/acne-mask.png`,
          rosaceaMaskUrl: `/test/fixtures/generated/${baseId}/${variant}/rosacea-mask.png`,
          skinMaskUrl: `/test/fixtures/generated/${baseId}/skin-mask.png`,
          strengths: STRENGTHS,
          perfSize: { w: 1280, h: 720 },
          debugMode: DEBUG,
        };

        const r = await page.evaluate(s => window.__AWE_TEST__.runFixture(s), spec);
        cases.push(r);
        saveDataUrl(r.filteredPng, path.join(outDir, 'shots', `${baseId}_${variant}.png`));
        if (r.debugPng) saveDataUrl(r.debugPng, path.join(outDir, 'shots', `${baseId}_${variant}_debug.png`));
        const s100 = r.byStrength[Math.max(...STRENGTHS)];
        console.log(
          `${baseId}/${variant}  acne=${fmt(s100.acneRemoval)}  rosacea=${fmt(s100.rosaceaRemoval)}  ` +
          `fidelity=${fmt(s100.cleanSkinFidelity)}  nonSkin=${fmt(s100.nonSkinProtection)}  ` +
          `psnr=${fmt(s100.psnr)}  flicker=${r.flickerStd.toFixed(2)}  perf=${r.perf.beautyMs.toFixed(2)}ms`
        );
      }
    }
  } finally {
    await browser.close();
    srv.kill();
  }

  // ── Aggregate ──
  const report = {
    timestamp: stamp,
    renderer: cases[0]?.renderer || 'unknown',
    strengths: STRENGTHS,
    cases: cases.map(({ filteredPng, ...rest }) => rest),
    summary: summarize(cases, STRENGTHS),
  };
  fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
  fs.writeFileSync(path.join(resultsRoot, 'latest.json'), JSON.stringify(report, null, 2));
  console.log(`\nReport: ${path.join(outDir, 'report.json')}`);
}

function fmt(v) { return v == null ? '  n/a' : v.toFixed(3); }

function summarize(cases, strengths) {
  const maxS = Math.max(...strengths);
  const pick = (fn) => cases.map(fn).filter(v => v != null);
  const at = (c, s, k) => c.byStrength[s]?.[k];

  // monotonicity: is removal non-decreasing across strengths (within tolerance)?
  const monotonic = (key) => cases.every(c => {
    const vals = strengths.map(s => at(c, s, key)).filter(v => v != null);
    return vals.every((v, i) => i === 0 || v >= vals[i - 1] - 0.02);
  });

  return {
    cases: cases.length,
    acneRemoval:      { mean: mean(pick(c => at(c, maxS, 'acneRemoval'))),      monotonic: monotonic('acneRemoval') },
    rosaceaRemoval:   { mean: mean(pick(c => at(c, maxS, 'rosaceaRemoval'))),   monotonic: monotonic('rosaceaRemoval') },
    residualRedExcess:{ mean: mean(pick(c => at(c, maxS, 'residualRedExcess'))) },
    cleanSkinFidelity:{ mean: mean(pick(c => at(c, maxS, 'cleanSkinFidelity'))) },
    textureRetention: { mean: mean(pick(c => at(c, maxS, 'textureRetention'))) },
    nonSkinProtection:{ mean: mean(pick(c => at(c, maxS, 'nonSkinProtection'))) },
    edgeBleed:        { mean: mean(pick(c => at(c, maxS, 'edgeBleed'))) },
    psnr:             { mean: mean(pick(c => at(c, maxS, 'psnr'))) },
    ssim:             { mean: mean(pick(c => at(c, maxS, 'ssim'))) },
    flickerStd:       { mean: mean(pick(c => c.flickerStd)) },
    perfMs:           { mean: mean(pick(c => c.perf.beautyMs)) },
    perfRatio:        { mean: mean(pick(c => c.perf.ratio)) },
  };
}

main().catch(e => { console.error(e); process.exit(1); });
