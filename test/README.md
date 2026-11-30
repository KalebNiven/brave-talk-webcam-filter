# Beauty Filter Test Pipeline

Fully automated, ground-truth testing for the `BEAUTY_FRAG` shader — no manual
self-assessment. The real GLSL shader runs headlessly on synthetic acne/rosacea
lesions painted onto clear-skin portraits, and the output is scored against the
clean original.

## How it works

```
clear-skin portrait (CC, Wikimedia Commons)
        │
        ▼  MediaPipe FaceLandmarker → landmarks.json
        ▼  paint synthetic acne spots + rosacea patches (seeded, deterministic)
        ▼  masks: acne / rosacea / cheek (SHARED paintCheekMask) / skin
        │
        ▼  test/harness/ renders REAL BEAUTY_FRAG via shared gl-beauty.js
        │     at strengths 25/50/75/100
        ▼
   metrics vs clean ground truth  →  test/results/<ts>/report.json
        │
        ▼  test/gate.mjs compares vs thresholds.json → exit 0/1
```

Because the shader, cheek-mask painter, and GL plumbing live in `src/shared/`
and are imported by BOTH `src/content/injected.js` and the harness, the thing
being tested is byte-identical to the thing that ships.

## Commands

```bash
npm run fixtures:download   # fetch clean base portraits (once, cached)
npm run fixtures:build      # detect landmarks + paint lesions + masks
npm run test:run            # render real shader on all fixtures, write report
npm run test:gate           # compare latest report vs thresholds.json
npm run ci                  # build + all of the above, end to end
```

Useful flags:

```bash
node scripts/build-fixtures.mjs --force --only clean-winter-man
node test/run.mjs --only clean-face-portrait-1 --variant combo-severe --strengths 50,100
node test/gate.mjs test/results/<ts>/report.json
```

## Metrics (all computed on raw pixels, independent of filter internals)

- **acneRemoval** — `1 − |filtered−clean| / |lesioned−clean|` over the acne mask. 1 = spots fully erased.
- **rosaceaRemoval** — same ratio on red-excess `R−(G+B)/2` over rosacea∩cheek.
- **residualRedExcess** — leftover redness on cheeks after filtering (0-255).
- **cleanSkinFidelity** — mean abs diff on healthy skin (should be low; high = over-smoothing).
- **textureRetention** — local-variance ratio filtered/clean on healthy skin (<1 = plastic smoothing).
- **nonSkinProtection** — mean abs diff on eyes/brows/lips/hair/background (should be ~0).
- **edgeBleed** — non-skin pixels near the face boundary (catches color smearing).
- **psnr / ssim** — global similarity to clean over the face bbox.
- **flickerStd** — per-pixel output std over 8 noisy renders of the same frame (temporal stability).
- **perfMs / perfRatio** — ms/frame at 1280×720 vs the passthrough shader.
- **monotonic** — removal must not decrease as strength rises 25→100.

## Files

- `test/fixtures/sources-clean.json` — curated CC portrait list
- `test/fixtures/base/` — downloaded clean images (gitignored)
- `test/fixtures/generated/<base>/` — clean.png, masks, landmarks.json, per-variant lesioned.png (gitignored)
- `test/fixture-gen/` — in-browser fixture painter (Playwright-driven)
- `test/harness/` — WebGL harness running the real shader
- `test/run.mjs` — runner, `test/gate.mjs` — gate, `test/thresholds.json` — gates
- `test/results/<ts>/` — report.json + filtered.png shots (gitignored)

## Notes

- Headless runs use SwiftShader (`--use-angle=swiftshader`) so `perfMs` is a
  CPU-rasterized upper bound — real GPUs are faster. The **perfRatio** vs the
  passthrough shader is the portable signal.
- Fixtures are deterministic (seeded RNG per base+variant) — re-running
  `fixtures:build` reproduces identical lesions.
- To add a base face: append an entry to `sources-clean.json`, then
  `fixtures:download && fixtures:build`. Bases where MediaPipe finds no face
  (e.g. side profiles) are skipped automatically.
