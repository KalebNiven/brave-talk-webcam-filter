/**
 * Quality gate — compares test/results/latest.json against thresholds.json.
 * Exits 1 if any gate fails. Prints a PASS/FAIL table.
 *
 * Usage: node test/gate.mjs [report.json]   (default: test/results/latest.json)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.resolve(process.cwd(), process.argv[2] || 'test/results/latest.json');
const thresholds = JSON.parse(fs.readFileSync(path.join(root, 'test', 'thresholds.json'), 'utf8'));

if (!fs.existsSync(reportPath)) {
  console.error(`No report at ${reportPath}. Run: node test/run.mjs`);
  process.exit(1);
}
const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
const S = report.summary;

// each check: [label, value, comparator, threshold, unit]
const checks = [
  ['acneRemoval ≥',        S.acneRemoval?.mean,       '>=', thresholds.acneRemoval.min,      ''],
  ['rosaceaRemoval ≥',     S.rosaceaRemoval?.mean,    '>=', thresholds.rosaceaRemoval.min,   ''],
  ['residualRedExcess ≤',  S.residualRedExcess?.mean, '<=', thresholds.residualRedExcess.max,'/255'],
  ['cleanSkinFidelity ≤',  S.cleanSkinFidelity?.mean, '<=', thresholds.cleanSkinFidelity.max,'/255'],
  ['textureRetention',     S.textureRetention?.mean,  'range', [thresholds.textureRetention.min, thresholds.textureRetention.max], '×'],
  ['nonSkinProtection ≤',  S.nonSkinProtection?.mean, '<=', thresholds.nonSkinProtection.max,'/255'],
  ['edgeBleed ≤',          S.edgeBleed?.mean,         '<=', thresholds.edgeBleed.max,        '/255'],
  ['psnr ≥',               S.psnr?.mean,              '>=', thresholds.psnr.min,             'dB'],
  ['ssim ≥',               S.ssim?.mean,              '>=', thresholds.ssim.min,             ''],
  ['flickerStd ≤',         S.flickerStd?.mean,        '<=', thresholds.flickerStd.max,       '/255'],
  ['perfMs ≤',             S.perfMs?.mean,            '<=', thresholds.perfMs.max,           'ms'],
  ['perfRatio ≤',          S.perfRatio?.mean,         '<=', thresholds.perfRatio.max,        '×'],
  ['acne monotonic',       S.acneRemoval?.monotonic,  'bool', true, ''],
  ['rosacea monotonic',    S.rosaceaRemoval?.monotonic,'bool', true, ''],
];

let fails = 0;
console.log(`Gate vs ${path.basename(reportPath)} (${report.timestamp}, ${report.renderer})\n`);
for (const [label, value, cmp, thr, unit] of checks) {
  let pass, disp;
  if (value == null) { pass = false; disp = 'n/a'; }
  else if (cmp === '>=')  { pass = value >= thr; disp = value.toFixed(3); }
  else if (cmp === '<=')  { pass = value <= thr; disp = value.toFixed(3); }
  else if (cmp === 'range'){ pass = value >= thr[0] && value <= thr[1]; disp = value.toFixed(3); }
  else if (cmp === 'bool'){ pass = value === thr; disp = String(value); }
  if (!pass) fails++;
  const thrStr = cmp === 'range' ? `[${thr[0]}..${thr[1]}]` : `${cmp} ${thr}`;
  console.log(` ${pass ? 'PASS' : 'FAIL'}  ${label.padEnd(22)} ${String(disp).padStart(8)}${unit}   (gate ${thrStr})`);
}

console.log(`\n${fails === 0 ? 'ALL GATES PASSED' : fails + ' gate(s) FAILED'}`);
process.exit(fails === 0 ? 0 : 1);
