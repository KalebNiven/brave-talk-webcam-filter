/**
 * Build test fixtures: run the fixture-gen page in headless Chromium.
 *
 * For each base image in test/fixtures/base/manifest.json:
 *   - detect landmarks (MediaPipe, local model+wasm)
 *   - paint synthetic acne/rosacea variants
 *   - save clean.png, cheek-mask.png, skin-mask.png, landmarks.json, meta.json
 *     and per-variant lesioned.png / acne-mask.png / rosacea-mask.png
 *
 * Output: test/fixtures/generated/<baseId>/...
 * Idempotent: skips bases whose meta.json already exists (use --force to redo).
 *
 * Usage: node scripts/build-fixtures.mjs [--force] [--only <baseId>]
 */
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baseDir = path.join(root, 'test', 'fixtures', 'base');
const outRoot = path.join(root, 'test', 'fixtures', 'generated');
const PORT = 4180;

const args = process.argv.slice(2);
const FORCE = args.includes('--force');
const onlyIdx = args.indexOf('--only');
const ONLY = onlyIdx >= 0 ? args[onlyIdx + 1] : null;

function startServer() {
  const srv = spawn('python3', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], {
    cwd: root, stdio: 'ignore',
  });
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 8000;
    (function poll() {
      fetch(`http://127.0.0.1:${PORT}/test/fixture-gen/index.html`)
        .then(r => (r.ok ? resolve(srv) : setTimeout(poll, 200)))
        .catch(() => (Date.now() > deadline ? reject(new Error('server did not start')) : setTimeout(poll, 200)));
    })();
  });
}

function saveDataUrl(dataUrl, filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const b64 = dataUrl.split(',')[1];
  fs.writeFileSync(filePath, Buffer.from(b64, 'base64'));
}

async function main() {
  const manifest = JSON.parse(fs.readFileSync(path.join(baseDir, 'manifest.json'), 'utf8'));
  const srv = await startServer();
  const browser = await chromium.launch({
    headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });

  try {
    const page = await browser.newPage();
    page.on('console', m => { if (m.type() === 'error') console.error('[page]', m.text()); });
    page.on('pageerror', e => console.error('[pageerror]', e.message));
    await page.goto(`http://127.0.0.1:${PORT}/test/fixture-gen/index.html`);
    await page.waitForFunction(() => window.__FIXTURE_GEN__, { timeout: 30000 });
    // warm up landmarker once (model load)
    await page.evaluate(() => window.__FIXTURE_GEN__.initLandmarker());
    console.log('landmarker ready');

    for (const sample of manifest) {
      if (ONLY && sample.id !== ONLY) continue;
      const outDir = path.join(outRoot, sample.id);
      const metaPath = path.join(outDir, 'meta.json');
      if (!FORCE && fs.existsSync(metaPath)) {
        console.log(`skip ${sample.id} (cached)`);
        continue;
      }
      const imageUrl = `/test/fixtures/base/${sample.file}`;
      console.log(`generating ${sample.id} …`);
      const result = await page.evaluate(
        ({ url, id }) => window.__FIXTURE_GEN__.generateFixture(url, id),
        { url: imageUrl, id: sample.id },
      );

      if (!result.ok) {
        console.warn(`  FAILED ${sample.id}: ${result.reason}`);
        continue;
      }

      saveDataUrl(result.clean, path.join(outDir, 'clean.png'));
      saveDataUrl(result.cheekMask, path.join(outDir, 'cheek-mask.png'));
      saveDataUrl(result.skinMask, path.join(outDir, 'skin-mask.png'));
      fs.writeFileSync(path.join(outDir, 'landmarks.json'), JSON.stringify(result.landmarks));

      const meta = {
        baseId: sample.id,
        title: sample.title,
        sourcePage: sample.sourcePage,
        license: sample.license,
        width: result.w,
        height: result.h,
        geo: result.geo,
        variants: {},
      };
      for (const [name, v] of Object.entries(result.variants)) {
        const vDir = path.join(outDir, name);
        saveDataUrl(v.lesioned, path.join(vDir, 'lesioned.png'));
        saveDataUrl(v.acneMask, path.join(vDir, 'acne-mask.png'));
        saveDataUrl(v.rosaceaMask, path.join(vDir, 'rosacea-mask.png'));
        meta.variants[name] = { spotCount: v.spotCount };
      }
      fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2));
      console.log(`  done ${sample.id} (${result.w}x${result.h})`);
    }
  } finally {
    await browser.close();
    srv.kill();
  }
}

main().catch(e => { console.error(e); process.exit(1); });
