/**
 * Shared GLSL shader sources.
 *
 * Single source of truth for the extension (src/content/injected.js) AND the
 * automated test harness (test/harness/). If you change a shader here, both
 * the shipped filter and the tests see the identical code — no drift.
 */

export const VERT_SRC = `
  attribute vec2 a_position;
  attribute vec2 a_texCoord;
  varying vec2 v_texCoord;
  void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
    // Flip Y so canvas draws right-side up
    v_texCoord = vec2(a_texCoord.x, 1.0 - a_texCoord.y);
  }
`;

export const ENHANCER_FRAG = `
  precision mediump float;
  uniform sampler2D u_texture;
  uniform vec2 u_resolution;
  uniform float u_sharpness;
  uniform float u_brightness;
  uniform float u_contrast;
  uniform float u_vibrance;
  varying vec2 v_texCoord;

  vec3 unsharpMask(sampler2D tex, vec2 uv, vec2 res, float strength) {
    vec2 px = 1.0 / res;
    vec3 center = texture2D(tex, uv).rgb;
    vec3 blurred =
      texture2D(tex, uv + vec2(-px.x,  0.0 )).rgb * 0.25 +
      texture2D(tex, uv + vec2( px.x,  0.0 )).rgb * 0.25 +
      texture2D(tex, uv + vec2( 0.0,  -px.y)).rgb * 0.25 +
      texture2D(tex, uv + vec2( 0.0,   px.y)).rgb * 0.25;
    return center + (center - blurred) * strength;
  }

  vec3 adjustVibrance(vec3 c, float v) {
    float avg = (c.r + c.g + c.b) / 3.0;
    float mx  = max(c.r, max(c.g, c.b));
    float sat = (mx - avg) / (mx + 0.001);
    return mix(vec3(avg), c, 1.0 + (1.0 - sat) * v);
  }

  void main() {
    vec3 color = unsharpMask(u_texture, v_texCoord, u_resolution, u_sharpness * 3.0);
    color = clamp(color + u_brightness * 0.15, 0.0, 1.0);
    color = clamp((color - 0.5) * (1.0 + u_contrast * 0.3) + 0.5, 0.0, 1.0);
    color = adjustVibrance(color, u_vibrance * 0.6);
    gl_FragColor = vec4(clamp(color, 0.0, 1.0), 1.0);
  }
`;

export const BEAUTY_FRAG = `
  precision mediump float;
  uniform sampler2D u_texture;
  uniform sampler2D u_cheekMask;
  uniform vec2 u_resolution;
  uniform float u_strength;
  uniform float u_debugMode;
  varying vec2 v_texCoord;

  float luma(vec3 c) {
    return dot(c, vec3(0.299, 0.587, 0.114));
  }

  // Red excess over the green/blue mean — positive on warm/red pixels
  float redExcess(vec3 c) {
    return c.r - (c.g + c.b) * 0.5;
  }

  // Skin detection using YCbCr color space
  float skinMask(vec3 c) {
    float y  = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    float cb = 0.5 + (-0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b);
    float cr = 0.5 + ( 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b);
    float cbMask = smoothstep(0.35, 0.40, cb) * (1.0 - smoothstep(0.55, 0.62, cb));
    float crMask = smoothstep(0.45, 0.50, cr) * (1.0 - smoothstep(0.70, 0.78, cr));
    float bright = smoothstep(0.10, 0.25, y);
    float spread = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
    float saturation = smoothstep(0.05, 0.12, spread);
    float warmth = smoothstep(0.02, 0.08, c.r - c.b);
    float baseSkin = cbMask * crMask * bright * saturation * warmth;
    float neutralCb = smoothstep(0.46, 0.485, cb) * (1.0 - smoothstep(0.515, 0.57, cb));
    float neutralCr = smoothstep(0.46, 0.485, cr) * (1.0 - smoothstep(0.515, 0.57, cr));
    float neutralFallback = neutralCb * neutralCr * smoothstep(0.13, 0.38, y) * (1.0 - smoothstep(0.61, 0.84, y)) * (1.0 - smoothstep(0.055, 0.18, spread));
    return clamp(max(baseSkin, neutralFallback * 0.36), 0.0, 1.0);
  }

  // Redness-tolerant skin test for the diffuse-redness (rosacea) path. Severe
  // rosacea pushes Cr past the skinMask ceiling (0.78), which would gate OUT the
  // very pixels that most need de-reddening. This variant extends the Cr ceiling
  // to ~0.88 while keeping the same Cb/luma/saturation/warmth requirements, so a
  // red cheek still reads as skin. It is anchored to the cheek region at the call
  // site so it cannot fire on red clothing/background off the face.
  float skinMaskRed(vec3 c) {
    float y  = 0.299 * c.r + 0.587 * c.g + 0.114 * c.b;
    float cb = 0.5 + (-0.168736 * c.r - 0.331264 * c.g + 0.5 * c.b);
    float cr = 0.5 + ( 0.5 * c.r - 0.418688 * c.g - 0.081312 * c.b);
    float cbMask = smoothstep(0.28, 0.36, cb) * (1.0 - smoothstep(0.55, 0.62, cb)); // lower floor: rosacea shifts skin toward yellow-red (low Cb)
    float crMask = smoothstep(0.45, 0.50, cr) * (1.0 - smoothstep(0.78, 0.88, cr)); // extended ceiling vs skinMask
    float bright = smoothstep(0.10, 0.25, y);
    float spread = max(max(c.r, c.g), c.b) - min(min(c.r, c.g), c.b);
    float saturation = smoothstep(0.05, 0.12, spread);
    float warmth = smoothstep(0.02, 0.08, c.r - c.b);
    return clamp(cbMask * crMask * bright * saturation * warmth, 0.0, 1.0);
  }

  // Bilateral filter - edge-preserving smoothing
  // Spatial weight * Color similarity weight
  vec3 bilateralFilter(sampler2D tex, vec2 uv, vec2 px, float stride, float sigmaColor, float skinMaskValue) {
    vec3 center = texture2D(tex, uv).rgb;
    vec3 sum = vec3(0.0);
    float weightSum = 0.0;
    
    float centerLuma = luma(center);
    
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        vec2 offset = vec2(float(x), float(y)) * px * stride;
        vec3 sampleColor = texture2D(tex, uv + offset).rgb;
        
        float spatialDist = length(vec2(float(x), float(y)));
        float spatialWeight = exp(-(spatialDist * spatialDist) / 4.5);
        
        float sampleLuma = luma(sampleColor);
        float lumaDist = abs(sampleLuma - centerLuma);
        // Chroma-aware rejection: blocks differently-hued neighbors (hair/background) to stop edge bleed
        float chromaDist = abs((sampleColor.r - sampleColor.b) - (center.r - center.b)) + abs((sampleColor.g - sampleColor.b) - (center.g - center.b));
        float colorWeight = exp(-(lumaDist * lumaDist) / (2.0 * sigmaColor * sigmaColor)) * exp(-(chromaDist * chromaDist) / 0.012);
        
        float weight = spatialWeight * colorWeight * skinMaskValue;
        
        sum += sampleColor * weight;
        weightSum += weight;
      }
    }
    
    return weightSum > 0.0 ? sum / weightSum : center;
  }

  // Calculate local texture roughness (variance from smooth average)
  // Only measures roughness WITHIN skin areas, excludes edges
  float textureRoughness(sampler2D tex, vec2 uv, vec2 px, float skinMaskValue) {
    // Skip roughness calculation if not on skin
    if (skinMaskValue < 0.2) return 0.0;
    
    vec3 center = texture2D(tex, uv).rgb;
    
    // Small blur for local average (only consider skin pixels)
    vec3 avg = vec3(0.0);
    float skinSum = 0.0;
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec2 offset = vec2(float(x), float(y)) * px;
        vec3 sampleColor = texture2D(tex, uv + offset).rgb;
        float sampleSkin = skinMask(sampleColor);
        avg += sampleColor * sampleSkin;
        skinSum += sampleSkin;
      }
    }
    // Only proceed if we have enough skin neighbors
    if (skinSum < 5.0) return 0.0;
    avg /= skinSum;
    float avgLuma = luma(avg);
    
    // Measure local variance (roughness) - only from skin pixels
    float variance = 0.0;
    float skinWeightSum = 0.0;
    for (int x = -1; x <= 1; x++) {
      for (int y = -1; y <= 1; y++) {
        vec2 offset = vec2(float(x), float(y)) * px;
        vec3 sampleColor = texture2D(tex, uv + offset).rgb;
        float sampleSkin = skinMask(sampleColor);
        if (sampleSkin > 0.1) {
          float diff = luma(sampleColor) - avgLuma;
          variance += diff * diff * sampleSkin;
          skinWeightSum += sampleSkin;
        }
      }
    }
    if (skinWeightSum < 1.0) return 0.0;
    variance /= skinWeightSum;
    
    // Normalize and threshold - higher variance = rougher texture (acne)
    // Lower threshold since we're now only measuring on skin
    return smoothstep(0.0005, 0.004, variance);
  }

  // Healthy-skin reference: two rings around the pixel, weighted toward
  // skin-like, luma-similar, LESS-red neighbors. Unlike the bilateral (whose
  // chroma rejection treats a red spot as an edge and blends it with itself),
  // this deliberately reaches PAST the spot to the clean skin around it, so a
  // blemish can be filled with real surrounding skin color.
  // Returns the reference color; refWeight = total weight (0..24) → confidence.
  // ringRed = UNWEIGHTED mean redExcess of the ring — how red the surroundings
  // really are (high on diffuse rosacea, low around an isolated spot).
  vec3 skinReference(sampler2D tex, vec2 uv, vec2 px, vec3 center, out float refWeight, out float ringRed) {
    vec3 sum = vec3(0.0);
    float colorSum = 0.0;
    refWeight = 0.0;
    float ringRedSum = 0.0;
    float centerRed = redExcess(center);
    float centerLuma = luma(center);
    for (int r = 0; r < 2; r++) {
      float ring = r == 0 ? 7.0 : 14.0;          // fixed pixel radii (webcam-scale spots)
      for (int i = 0; i < 12; i++) {
        float ang = float(i) * 0.5235988;         // 2π/12 — denser ring → smoother, stabler reference
        vec2 offset = vec2(cos(ang), sin(ang)) * px * ring;
        vec3 s = texture2D(tex, uv + offset).rgb;
        ringRedSum += redExcess(s);
        float sk = skinMask(s);
        float dl = luma(s) - centerLuma;
        float lumaSim = exp(-(dl * dl) / 0.0648); // 2·0.18² — tolerant of spot darkening
        float avail = sk * lumaSim;                        // usable skin neighbor? (drives refValid)
        float lessRed = smoothstep(-0.02, 0.06, centerRed - redExcess(s)); // prefer less-red neighbors
        float wColor = avail * (0.25 + 0.75 * lessRed);    // prefer less-red but not exclusively → ref stays near true skin tone (avoids de-reddening overshoot)
        sum += s * wColor;
        colorSum += wColor;
        refWeight += avail;                                // availability only → stable refValid
      }
    }
    ringRed = ringRedSum / 24.0;
    return colorSum > 0.0 ? sum / colorSum : center;
  }

  void main() {
    vec2 px = 1.0 / u_resolution;
    vec3 original = texture2D(u_texture, v_texCoord).rgb;
    vec2 maskCh = texture2D(u_cheekMask, v_texCoord).rg;
    float cheek = maskCh.r;
    // Treatment region: cheeks (R) + forehead/chin zones (G). Confines the
    // discrete-spot fill to lesion-prone facial skin — the nose is cut out and
    // hair/clothing are never inside, so they can't be filled with ring-sampled
    // neighbor color (blocky patches).
    float treat = max(maskCh.r, maskCh.g);
    
    // Compute skin mask with local average for stability
    float pixelSkin = skinMask(original);
    vec3 localAvg = vec3(0.0);
    for (int x = -2; x <= 2; x++) {
      for (int y = -2; y <= 2; y++) {
        localAvg += texture2D(u_texture, v_texCoord + vec2(float(x), float(y)) * px).rgb;
      }
    }
    localAvg /= 25.0;
    float avgSkin = skinMask(localAvg);
    float avgSpread = max(max(localAvg.r, localAvg.g), localAvg.b) - min(min(localAvg.r, localAvg.g), localAvg.b);
    float pixelSpread = max(max(original.r, original.g), original.b) - min(min(original.r, original.g), original.b);
    float neutralSkin = smoothstep(0.14, 0.36, luma(localAvg)) * (1.0 - smoothstep(0.62, 0.84, luma(localAvg))) * (1.0 - smoothstep(0.05, 0.17, pixelSpread + avgSpread * 0.6)) * (1.0 - smoothstep(0.04, 0.14, abs(luma(original) - luma(localAvg))));
    float skin = clamp(max(smoothstep(0.2, 0.5, (pixelSkin + avgSkin) * 0.5), neutralSkin * 0.58), 0.0, 1.0);
    
    // Bilateral filter: single call with stride-based sampling
    float stride = 3.0 + u_strength * 18.0;  // 3-21 pixel stride
    float sigmaColor = 0.12 + u_strength * 0.36; // 0.12-0.48 color tolerance (blends broad redness)
    
    vec3 bilateral = bilateralFilter(u_texture, v_texCoord, px, stride, sigmaColor, skin);
    float cheekBoost = smoothstep(0.08, 0.55, cheek); // saturates early: soft mask rim keeps anti-flicker smoothness without shrinking coverage
    // Discrete-spot reference: sample clean skin AROUND the pixel and measure redness
    // RELATIVE to it. Computed early because spotSig (high on isolated spots, ~0 on
    // diffuse redness) gates the redSkin boost below — spots are handled by spotFill.
    float refWeight;
    float ringRed;
    vec3 skinRef = skinReference(u_texture, v_texCoord, px, original, refWeight, ringRed);
    float refValid = smoothstep(3.0, 7.0, refWeight);          // enough CLEAN skin neighbors? (24-sample scale)
    float spotRed = redExcess(original) - redExcess(skinRef);  // redness vs surrounding skin
    float spotSig = smoothstep(0.012, 0.05, spotRed);          // softer onset than raw threshold → less frame-to-frame pulsing
    // Redness-tolerant skin for the diffuse-redness path. Severe rosacea pushes Cr
    // past the skinMask ceiling so the skin gate collapses to ~0 on exactly the pixels
    // that need de-reddening. skinMaskRed keeps them; anchoring to cheekBoost confines
    // the relaxed test to the cheek region so red clothing/background/lips can't trigger it.
    // diffuseGate keeps it firing on DIFFUSE redness but not isolated spots: it compares
    // the ring's mean redness to the pixel's. A spot's 7-14px ring is clean (ratio ~0.5)
    // while rosacea's ring is still red (ratio ~0.93). The ratio is skin-tone invariant,
    // so it works on dark skin where an absolute-redness test would misfire.
    float diffuseGate = smoothstep(0.60, 0.90, ringRed / (max(redExcess(original), 0.0) + 0.03)); // wide transition → stable under noise
    float redSkin = max(skin, skinMaskRed(localAvg) * cheekBoost * diffuseGate);
    // Derive stronger smooth versions cheaply from bilateral + localAvg (no extra texture lookups)
    vec3 strongBilateral = mix(bilateral, localAvg, 0.4 + cheekBoost * 0.15);
    vec3 glamBilateral = mix(bilateral, localAvg, 0.65 + cheekBoost * 0.15);
    
    // Frequency separation: separate base color (low freq) from texture (high freq)
    vec3 baseColor = mix(strongBilateral, glamBilateral, 0.5 + cheekBoost * 0.2);
    vec3 highFreq = original - bilateral;
    
    // Detect blemishes: relative redness + absolute redness + texture roughness
    float redBias = max((original.r - ((original.g + original.b) * 0.5)) - (baseColor.r - ((baseColor.g + baseColor.b) * 0.5)) * 0.92, 0.0);
    float redness = smoothstep(0.003, 0.035, redBias);
    float absRed = baseColor.r - (baseColor.g + baseColor.b) * 0.5; // smoothed base -> stable broad-redness detection (reduces flicker)
    float absRedSignal = smoothstep(mix(0.015, 0.004, u_strength), mix(0.05, 0.02, u_strength), absRed);
    float textureDelta = (abs(original.r - bilateral.r) + abs(original.g - bilateral.g) + abs(original.b - bilateral.b)) / 3.0;
    float roughness = smoothstep(0.01, 0.05, textureDelta) * skin;
    float localContrast = smoothstep(0.008, 0.04, textureDelta + abs(luma(original) - luma(baseColor)) * 0.65);
    float edge = abs(luma(texture2D(u_texture, v_texCoord + vec2(px.x, 0.0)).rgb) - luma(texture2D(u_texture, v_texCoord - vec2(px.x, 0.0)).rgb)) + abs(luma(texture2D(u_texture, v_texCoord + vec2(0.0, px.y)).rgb) - luma(texture2D(u_texture, v_texCoord - vec2(0.0, px.y)).rgb));
    float edgeReject = 1.0 - smoothstep(0.035, 0.12, edge);
    float textureBlemish = roughness * smoothstep(0.08, 0.25, skin) * edgeReject;

    // Diffuse-redness path needs a more tolerant edge test: severe rosacea on dark
    // skin carries strong luma texture that the strict edgeReject reads as edges,
    // collapsing acneFocus to ~0 on exactly the pixels that need de-reddening. Inside
    // a broad red region (diffuseGate high) relax the threshold so only strong
    // structural edges (jaw/hairline/nose) still reject; elsewhere keep edgeReject.
    float diffuseEdgeReject = 1.0 - smoothstep(0.10, 0.30, edge);
    float edgeGate = max(edgeReject, diffuseEdgeReject * diffuseGate);
    // Blemish seed: relative redness (spot vs its base), absolute broad redness
    // (rosacea driver), and texture. Strongest signal wins.
    float acneSeed = max(redness * (0.55 + localContrast * 0.45), max(absRedSignal * 0.88, textureBlemish * 0.9));
    float acneFocus = clamp(acneSeed * redSkin * edgeGate * (0.82 + cheekBoost * 0.18), 0.0, 1.0);
    
    float baseSmoothAmount = skin * edgeReject * min(0.92, 0.55 + u_strength * 0.90) * (0.4 + cheekBoost * 0.6); // cap < 1.0 keeps some original skin (anti-plastic)
    float spotAmount = acneFocus * (0.75 + u_strength * 0.25);
    vec3 acneBase = mix(strongBilateral, glamBilateral, min(1.0, 0.4 + acneFocus * 0.35));
    vec3 smoothedBase = mix(mix(original, baseColor, baseSmoothAmount), acneBase, spotAmount);
    
    float detailMask = smoothstep(0.015, 0.09, textureDelta) * (0.3 + edgeReject * 0.4);
    float detailSuppress = clamp(1.0 - acneFocus * (0.65 + u_strength * 0.50), 0.2, 1.0); // floor keeps a hint of texture (anti-plastic)
    float detailPreserve = clamp((0.015 + detailMask * 0.08) * detailSuppress, 0.0, 1.0);
    vec3 preservedDetail = highFreq * detailPreserve * 0.3;
    
    vec3 result = smoothedBase + preservedDetail;
    
    float toneCorrectAmount = acneFocus * min(1.0, 0.80 + u_strength * 0.20);
    // Rosacea: neutralize excess red toward a desaturated skin tone, strongest on cheeks
    float neutralR = (baseColor.g + baseColor.b) * 0.5;
    // redFloor preserves natural warmth (a fraction of the base red). For severe
    // diffuse redness that fraction still leaves a lot of pathological red, so drop
    // the multiplier when absRed is high — mild/natural warmth keeps the 0.62 guard.
    float floorMul = mix(0.85, mix(0.62, 0.46, smoothstep(0.38, 0.52, absRed)), cheekBoost);
    float redFloor = baseColor.r * floorMul;
    float redPull = min(1.0, (0.25 + u_strength * 0.45) * (0.5 + cheekBoost * 0.7));
    float correctedR = min(result.r, mix(baseColor.r, max(neutralR, redFloor), redPull));
    vec3 toneCorrected = vec3(
      mix(result.r, correctedR, toneCorrectAmount),
      mix(result.g, mix(result.g, baseColor.g, 0.28), toneCorrectAmount * 0.65),
      mix(result.b, mix(result.b, baseColor.b, 0.22), toneCorrectAmount * 0.65)
    );
    result = mix(result, toneCorrected, toneCorrectAmount);
    
    float finishAmount = skin * edgeReject * (0.26 + u_strength * 0.40) * (0.4 + acneFocus * 0.5);
    vec3 finishBase = mix(strongBilateral, glamBilateral, 0.35 + cheekBoost * 0.25);
    result = mix(result, finishBase, finishAmount);

    // ── Discrete-spot fill ────────────────────────────────────────────────
    // The paths above can't remove a localized spot: the bilateral's chroma
    // rejection blends a spot with itself, and localAvg sits inside it. skinRef /
    // refValid / spotRed / spotSig were computed earlier (they also gate redSkin).
    float spotEdge = 1.0 - smoothstep(0.10, 0.30, edge);       // spot rims are moderate edges; strong boundaries (jaw/hairline) still blocked
    // If the surroundings are skin, a redder pixel still counts as skin even when
    // its own Cr exceeds the skinMask ceiling (dark/saturated spot cores).
    float spotSkin = max(skin, refValid);
    // Luma agreement: a real lesion sits NEAR its surroundings' luminance (slightly
    // darker). Hair, clothing and mask-edge pixels differ far more — without this
    // gate the fill paints skin-colored blocks into them (the "pixelated" look).
    float spotDL = luma(original) - luma(skinRef);
    float spotLumaGate = exp(-(spotDL * spotDL) / 0.025);
    float treatGate = smoothstep(0.05, 0.30, treat);
    float spotFocus = clamp(spotSig * spotSkin * spotEdge * refValid * spotLumaGate * treatGate * 1.5, 0.0, 1.0);
    float fillAmt = spotFocus * (0.55 + 0.40 * u_strength); // cap ~0.95: keep a little processed original → avoids pure-skinRef overshoot at max strength
    // Fill toward real neighbor skin; keep a hint of original texture (anti-plastic).
    result = mix(result, skinRef + highFreq * 0.15 * (1.0 - spotSig), fillAmt);

    // Debug mode 3: spotFocus (red), refValid (green), spotRed (blue)
    if (u_debugMode > 2.5) {
      vec3 debug = vec3(spotFocus, refValid * 0.6, clamp(spotRed * 4.0, 0.0, 1.0));
      gl_FragColor = vec4(mix(original * 0.3, debug, 0.85), 1.0);
      return;
    }

    // Split view debug (mode 2): left = original, right = result.
    if (u_debugMode > 1.5) {
      float divider = smoothstep(0.498, 0.5, v_texCoord.x) - smoothstep(0.5, 0.502, v_texCoord.x);
      vec3 splitView = v_texCoord.x < 0.5 ? original : result;
      gl_FragColor = vec4(mix(splitView, vec3(0.0, 1.0, 1.0), divider), 1.0);
      return;
    }

    // Debug mode (mode 1): show acne focus (red) and skin mask (green)
    if (u_debugMode > 0.5) {
      vec3 debug = vec3(acneFocus, skin * edgeReject, detailPreserve);
      gl_FragColor = vec4(mix(original * 0.3, debug, 0.85), 1.0);
      return;
    }

    gl_FragColor = vec4(result, 1.0);
  }
`;

export const PASSTHROUGH_FRAG = `
  precision mediump float;
  uniform sampler2D u_texture;
  varying vec2 v_texCoord;
  void main() {
    gl_FragColor = texture2D(u_texture, v_texCoord);
  }
`;
