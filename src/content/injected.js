/**
 * AI Webcam Effects — Main World Injected Script (injected.js)
 *
 * Runs in the PAGE's main JS world — can override navigator.mediaDevices.getUserMedia.
 * No chrome.* APIs available here. Communicates with the isolated bridge via CustomEvents:
 *   ISOLATED → MAIN : window event 'awe:state'   (detail = state object)
 *   MAIN → ISOLATED : window event 'awe:ready'
 *
 * Bugs fixed vs original design:
 *  1. Now runs in MAIN world — getUserMedia intercept actually works
 *  2. preserveDrawingBuffer:true on WebGL context — multi-pass readback works
 *  3. Separate readbackCanvas for ping-pong instead of glCanvas.getContext('2d')
 */

import { ImageSegmenter, FilesetResolver, FaceLandmarker } from '@mediapipe/tasks-vision';
import { VERT_SRC, ENHANCER_FRAG, PASSTHROUGH_FRAG } from '../shared/beauty-shader.js';
import { createProgram, createBeautyPipeline } from '../shared/gl-beauty.js';
import { paintCheekMask } from '../shared/cheek-mask.js';

// ── State ──
let state = {
  pluginEnabled: true,
  enhancer:   { enabled: false, level: 60 },
  background: { mode: 'none', color: '#1a1a2e', imageUrl: '' },
  watermark:  { enabled: false, text: 'My Watermark' },
  blur:       { enabled: false, level: 50 },
  beauty:     { enabled: false, level: 50 },
};

// ── Globals ──
let segmenter = null;
let segmenterReady = false;
let segmenterLoading = false;
let faceLandmarker = null;
let faceLandmarkerReady = false;
let faceLandmarkerLoading = false;
let originalStream = null;
let rafId = null;

const video  = document.createElement('video');
video.muted  = true;
video.playsInline = true;

// Output canvas — what the page gets as its MediaStream
const outCanvas = document.createElement('canvas');
const outCtx    = outCanvas.getContext('2d');

// WebGL canvas — Bug fix: preserveDrawingBuffer so we can read it back via drawImage
const glCanvas = document.createElement('canvas');
const gl = glCanvas.getContext('webgl2', { preserveDrawingBuffer: true })
        || glCanvas.getContext('webgl',  { preserveDrawingBuffer: true });

// Bug fix: separate 2D canvas for ping-pong readback between GL passes
const readbackCanvas = document.createElement('canvas');
const readbackCtx    = readbackCanvas.getContext('2d');

const cheekMaskCanvas = document.createElement('canvas');
const cheekMaskCtx    = cheekMaskCanvas.getContext('2d');

// Background compositing canvas
const bgCanvas = document.createElement('canvas');
const bgCtx    = bgCanvas.getContext('2d');

// Background image cache
let bgImageEl  = null;
let lastBgUrl  = '';

// ── WebGL init ──
let progEnhancer, progPassthrough;
let beautyPipeline = null;
let glInitialized = false;

function initGL(w, h) {
  if (!gl) return;
  glCanvas.width       = w;
  glCanvas.height      = h;
  readbackCanvas.width = w;
  readbackCanvas.height = h;
  gl.viewport(0, 0, w, h);

  beautyPipeline  = createBeautyPipeline(gl);
  progEnhancer    = createProgram(gl, VERT_SRC, ENHANCER_FRAG);
  progPassthrough = createProgram(gl, VERT_SRC, PASSTHROUGH_FRAG);

  glInitialized = true;
}

// After a GL draw, copy glCanvas → readbackCanvas so next pass can re-upload
function readbackToIntermediate() {
  readbackCtx.drawImage(glCanvas, 0, 0);
}

function runEnhancerPass(w, h) {
  beautyPipeline.bindQuad(progEnhancer);
  const n = state.enhancer.level / 100;
  gl.uniform1i(gl.getUniformLocation(progEnhancer, 'u_texture'), 0);
  gl.uniform2f(gl.getUniformLocation(progEnhancer, 'u_resolution'), w, h);
  gl.uniform1f(gl.getUniformLocation(progEnhancer, 'u_sharpness'),  n);
  gl.uniform1f(gl.getUniformLocation(progEnhancer, 'u_brightness'), n);
  gl.uniform1f(gl.getUniformLocation(progEnhancer, 'u_contrast'),   n);
  gl.uniform1f(gl.getUniformLocation(progEnhancer, 'u_vibrance'),   n);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

function runBeautyPass(w, h) {
  beautyPipeline.render(w, h, state.beauty.level / 100, window.__AIWebcamBeautyDebugMode || 0);
}

function runPassthrough() {
  beautyPipeline.bindQuad(progPassthrough);
  gl.uniform1i(gl.getUniformLocation(progPassthrough, 'u_texture'), 0);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
}

// ── MediaPipe segmenter ──
async function initSegmenter() {
  if (segmenterReady || segmenterLoading) return;
  segmenterLoading = true;
  try {
    const wasmBase = window.__aweWasmBase;
    if (!wasmBase) {
      console.warn('[AIWebcam] wasmBase not found — segmentation disabled');
      return;
    }
    const vision = await FilesetResolver.forVisionTasks(wasmBase);
    segmenter = await ImageSegmenter.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite',
        delegate: 'GPU',
      },
      outputCategoryMask: true,
      outputConfidenceMasks: false,
      runningMode: 'VIDEO',
    });
    segmenterReady = true;
    console.log('[AIWebcam] Segmenter ready');
  } catch (e) {
    console.warn('[AIWebcam] Segmenter init failed:', e);
  }
}

async function initFaceLandmarker() {
  if (faceLandmarkerReady || faceLandmarkerLoading) return;
  faceLandmarkerLoading = true;
  try {
    const wasmBase = window.__aweWasmBase;
    if (!wasmBase) {
      console.warn('[AIWebcam] wasmBase not found — face landmarks disabled');
      return;
    }
    const vision = await FilesetResolver.forVisionTasks(wasmBase);
    faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task',
        delegate: 'GPU',
      },
      runningMode: 'VIDEO',
      numFaces: 1,
      outputFaceBlendshapes: false,
      outputFacialTransformationMatrixes: false,
    });
    faceLandmarkerReady = true;
    console.log('[AIWebcam] Face landmarker ready');
  } catch (e) {
    console.warn('[AIWebcam] Face landmarker init failed:', e);
  }
}

function updateCheekMask(w, h, landmarks) {
  cheekMaskCanvas.width = w;
  cheekMaskCanvas.height = h;
  paintCheekMask(cheekMaskCtx, w, h, landmarks);
}

// ── Background compositing ──
function applyBackground(w, h, glSource, maskData) {
  bgCanvas.width  = w;
  bgCanvas.height = h;
  bgCtx.clearRect(0, 0, w, h);

  const mode = state.background.mode;

  if (mode === 'blur') {
    const px = Math.round(8 + (state.blur.level / 100) * 16);
    bgCtx.filter = `blur(${px}px)`;
    bgCtx.drawImage(glSource, 0, 0);
    bgCtx.filter = 'none';
  } else if (mode === 'color') {
    bgCtx.fillStyle = state.background.color;
    bgCtx.fillRect(0, 0, w, h);
  } else if (mode === 'image') {
    const url = state.background.imageUrl;
    if (url && url !== lastBgUrl) {
      lastBgUrl = url;
      bgImageEl = new Image();
      bgImageEl.crossOrigin = 'anonymous';
      bgImageEl.src = url;
    }
    if (bgImageEl && bgImageEl.complete && bgImageEl.naturalWidth > 0) {
      bgCtx.drawImage(bgImageEl, 0, 0, w, h);
    } else {
      bgCtx.fillStyle = '#111';
      bgCtx.fillRect(0, 0, w, h);
    }
  }

  // Composite person on top of background using mask
  if (maskData) {
    const personCanvas   = document.createElement('canvas');
    personCanvas.width   = w;
    personCanvas.height  = h;
    const pCtx           = personCanvas.getContext('2d');
    pCtx.drawImage(glSource, 0, 0);
    const imgData = pCtx.getImageData(0, 0, w, h);
    const px      = imgData.data;
    for (let i = 0; i < maskData.length; i++) {
      px[i * 4 + 3] = maskData[i] > 0.5 ? 255 : 0;
    }
    pCtx.putImageData(imgData, 0, 0);
    bgCtx.drawImage(personCanvas, 0, 0);
  } else {
    bgCtx.drawImage(glSource, 0, 0);
  }
}

function applyFullBlur(w, h, glSource) {
  bgCanvas.width  = w;
  bgCanvas.height = h;
  const px = Math.round(4 + (state.blur.level / 100) * 12);
  bgCtx.filter = `blur(${px}px)`;
  bgCtx.drawImage(glSource, 0, 0);
  bgCtx.filter = 'none';
}

function drawWatermark(targetCtx, w, h) {
  if (!state.watermark.enabled || !state.watermark.text) return;
  const fs = Math.max(12, Math.round(w * 0.035));
  targetCtx.save();
  targetCtx.font        = `bold ${fs}px sans-serif`;
  targetCtx.fillStyle   = 'rgba(255,255,255,0.7)';
  targetCtx.shadowColor = 'rgba(0,0,0,0.6)';
  targetCtx.shadowBlur  = 4;
  targetCtx.fillText(state.watermark.text, 14, h - 14);
  targetCtx.restore();
}

// ── Main render loop ──
let lastSegmentTime = 0;
let lastMask = null;
let lastFaceTime = 0;
let lastFaceLandmarks = null;
let smoothedLandmarks = null;   // EMA-smoothed landmarks → stable mask (less flicker)
let lastSeenLandmarks = null;   // last non-null detection (grace period source)
let lastSeenAt = -1e9;

// Exponential smoothing over MediaPipe landmarks: raw detections jitter a few
// pixels per update, and the mask painted from them wobbles → visible pulsing
// of the filter strength at mask edges. Snap on (re)acquisition, blend after.
function smoothLandmarks(next) {
  if (!next) return null;
  if (!smoothedLandmarks || smoothedLandmarks.length !== next.length) {
    smoothedLandmarks = next.map(p => ({ x: p.x, y: p.y }));
    return smoothedLandmarks;
  }
  for (let i = 0; i < next.length; i++) {
    smoothedLandmarks[i].x += (next[i].x - smoothedLandmarks[i].x) * 0.4;
    smoothedLandmarks[i].y += (next[i].y - smoothedLandmarks[i].y) * 0.4;
  }
  return smoothedLandmarks;
}

function renderFrame() {
  if (!state.pluginEnabled || !originalStream || video.readyState < 2) {
    rafId = requestAnimationFrame(renderFrame);
    return;
  }

  const w = video.videoWidth;
  const h = video.videoHeight;
  if (!w || !h) {
    rafId = requestAnimationFrame(renderFrame);
    return;
  }

  // Resize if needed
  if (outCanvas.width !== w || outCanvas.height !== h) {
    outCanvas.width  = w;
    outCanvas.height = h;
  }
  if (glCanvas.width !== w || glCanvas.height !== h || !glInitialized) {
    initGL(w, h);
  }
  if (cheekMaskCanvas.width !== w || cheekMaskCanvas.height !== h) {
    updateCheekMask(w, h, lastFaceLandmarks);
  }

  // 1. Draw raw video frame to readback canvas (source for GL)
  if (readbackCanvas.width !== w || readbackCanvas.height !== h) {
    readbackCanvas.width = w;
    readbackCanvas.height = h;
  }
  readbackCtx.drawImage(video, 0, 0, w, h);

  // 2. Segmentation (~15fps)
  const needSeg = state.pluginEnabled &&
    (state.background.mode !== 'none' || state.blur.enabled);

  if (needSeg && segmenterReady && segmenter) {
    const now = performance.now();
    if (now - lastSegmentTime > 66) {
      lastSegmentTime = now;
      try {
        const result = segmenter.segmentForVideo(video, now);
        if (result && result.categoryMask) {
          lastMask = result.categoryMask.getAsFloat32Array();
          result.categoryMask.close();
        }
      } catch (_) {}
    }
  } else if (!needSeg) {
    lastMask = null;
  }

  if (state.pluginEnabled && state.beauty.enabled && faceLandmarkerReady && faceLandmarker) {
    const now = performance.now();
    if (now - lastFaceTime > 83) {
      lastFaceTime = now;
      try {
        const result = faceLandmarker.detectForVideo(video, now);
        const raw = result && result.faceLandmarks && result.faceLandmarks.length
          ? result.faceLandmarks[0]
          : null;
        if (raw) {
          lastSeenLandmarks = raw;
          lastSeenAt = now;
          if (!lastFaceLandmarks) smoothedLandmarks = null; // snap on (re)acquisition
        }
        // Grace period: keep the last mask briefly when detection drops, so a
        // single missed frame doesn't toggle the whole effect off (flicker).
        lastFaceLandmarks = raw || ((now - lastSeenAt) < 350 ? lastSeenLandmarks : null);
        updateCheekMask(w, h, smoothLandmarks(lastFaceLandmarks));
      } catch (_) {}
    }
  } else if (!state.beauty.enabled && lastFaceLandmarks) {
    lastFaceLandmarks = null;
    smoothedLandmarks = null;
    updateCheekMask(w, h, null);
  }

  // 3. WebGL effects
  if (gl && glInitialized) {
    gl.viewport(0, 0, w, h);
    beautyPipeline.uploadInput(readbackCtx.canvas); // upload from 2D canvas
    const beautyDebugActive = state.beauty.enabled && (window.__AIWebcamBeautyDebugMode || 0) > 0;

    if (state.beauty.enabled) {
      beautyPipeline.uploadCheekMask(cheekMaskCanvas);
      runBeautyPass(w, h);
      readbackToIntermediate();
      beautyPipeline.uploadInput(readbackCanvas);
    }

    if (state.enhancer.enabled && !beautyDebugActive) {
      runEnhancerPass(w, h);
      readbackToIntermediate();
      beautyPipeline.uploadInput(readbackCanvas);
    }

    if (!state.enhancer.enabled && !state.beauty.enabled) {
      runPassthrough();
    }
  } else {
    // No WebGL: just copy video frame to glCanvas via 2D fallback canvas
    readbackCtx.drawImage(video, 0, 0, w, h);
  }

  // glCanvas now holds the processed frame (or readbackCanvas if no GL passes ran)
  const glSource = (gl && glInitialized) ? glCanvas : readbackCanvas;

  // 4. Background / blur compositing
  const bgMode  = state.background.mode;
  const useBlur = state.blur.enabled && bgMode === 'none';

  if (bgMode !== 'none') {
    applyBackground(w, h, glSource, lastMask);
    outCtx.clearRect(0, 0, w, h);
    outCtx.drawImage(bgCanvas, 0, 0);
  } else if (useBlur) {
    applyFullBlur(w, h, glSource);
    outCtx.clearRect(0, 0, w, h);
    outCtx.drawImage(bgCanvas, 0, 0);
  } else {
    outCtx.clearRect(0, 0, w, h);
    outCtx.drawImage(glSource, 0, 0);
  }

  // 5. Watermark overlay
  drawWatermark(outCtx, w, h);

  rafId = requestAnimationFrame(renderFrame);
}

// ── Core pipeline setup (shared by getUserMedia + replaceTrack paths) ──
async function startPipeline(stream) {
  originalStream = stream;
  const track    = stream.getVideoTracks()[0];
  const settings = track.getSettings();
  const w = settings.width  || 1280;
  const h = settings.height || 720;

  outCanvas.width  = w;
  outCanvas.height = h;

  video.srcObject = stream;
  await video.play();

  initGL(w, h);
  initSegmenter();
  initFaceLandmarker();

  if (rafId) cancelAnimationFrame(rafId);
  renderFrame();

  const processed = outCanvas.captureStream(30);
  stream.getAudioTracks().forEach(t => processed.addTrack(t));
  console.log('[AIWebcam] Pipeline started', w, 'x', h);
  return processed;
}

// ── getUserMedia intercept ──
const _origGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);

navigator.mediaDevices.getUserMedia = async function (constraints) {
  console.log('[AIWebcam] getUserMedia called', JSON.stringify(constraints));
  const stream = await _origGetUserMedia(constraints);

  if (!constraints || !constraints.video || !state.pluginEnabled) {
    return stream;
  }

  try {
    const processed = await startPipeline(stream);
    return processed;
  } catch (err) {
    console.warn('[AIWebcam] Pipeline init failed:', err);
    return stream;
  }
};

// ── RTCRtpSender.replaceTrack intercept ──
// Jitsi and many WebRTC apps call replaceTrack() instead of a fresh getUserMedia
// for camera switches. We intercept it to pipe the new track through our pipeline.
const _origReplaceTrack = RTCRtpSender.prototype.replaceTrack;
RTCRtpSender.prototype.replaceTrack = async function (newTrack) {
  if (!newTrack || newTrack.kind !== 'video' || !state.pluginEnabled) {
    return _origReplaceTrack.call(this, newTrack);
  }
  console.log('[AIWebcam] replaceTrack intercepted, piping through pipeline');
  try {
    // Wrap the single track in a MediaStream so startPipeline can use it
    const fakeStream = new MediaStream([newTrack]);
    // Copy any audio from the existing originalStream
    if (originalStream) {
      originalStream.getAudioTracks().forEach(t => fakeStream.addTrack(t));
    }
    const processed = await startPipeline(fakeStream);
    const processedVideoTrack = processed.getVideoTracks()[0];
    return _origReplaceTrack.call(this, processedVideoTrack);
  } catch (err) {
    console.warn('[AIWebcam] replaceTrack pipeline failed:', err);
    return _origReplaceTrack.call(this, newTrack);
  }
};

// ── Listen for state updates from isolated bridge ──
window.addEventListener('awe:state', (e) => {
  const newState = e.detail;
  if (!newState) return;

  const wasEnabled = state.pluginEnabled;
  state = newState;

  if (wasEnabled && !state.pluginEnabled && rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (!wasEnabled && state.pluginEnabled && originalStream) {
    renderFrame();
  }
  // Trigger segmenter if now needed
  if (state.pluginEnabled && (state.background.mode !== 'none' || state.blur.enabled)) {
    initSegmenter();
  }
  if (state.pluginEnabled && state.beauty.enabled) {
    initFaceLandmarker();
  }
});

const AI_WEBCAM_BEAUTY_DEBUG_MESSAGE = '__AI_WEBCAM_BEAUTY_DEBUG__';

function setBeautyDebugMode(next) {
  window.__AIWebcamBeautyDebugMode = next;
  console.log('[AIWebcam] Beauty debug mode:', next === 1 ? 'mask' : next === 2 ? 'split' : 'off');
}

function broadcastBeautyDebugMode(next) {
  for (let i = 0; i < window.frames.length; i++) {
    try {
      window.frames[i].postMessage({ type: AI_WEBCAM_BEAUTY_DEBUG_MESSAGE, mode: next }, '*');
    } catch (_) {}
  }
  try {
    if (window.top && window.top !== window) {
      window.top.postMessage({ type: AI_WEBCAM_BEAUTY_DEBUG_MESSAGE, mode: next }, '*');
    }
  } catch (_) {}
}

window.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || data.type !== AI_WEBCAM_BEAUTY_DEBUG_MESSAGE) return;
  setBeautyDebugMode(Number(data.mode) || 0);
  for (let i = 0; i < window.frames.length; i++) {
    try {
      if (window.frames[i] !== event.source) {
        window.frames[i].postMessage(data, '*');
      }
    } catch (_) {}
  }
});

window.__AIWebcamBeautyDebugMode = window.__AIWebcamBeautyDebugMode || 0;
window.__AIWebcamBeautyDebug = (mode) => {
  const map = { off: 0, mask: 1, split: 2 };
  const next = typeof mode === 'string' ? (map[mode] ?? 0) : Number(mode || 0);
  setBeautyDebugMode(next);
  broadcastBeautyDebugMode(next);
};

// Signal to isolated bridge that MAIN world script is loaded
window.dispatchEvent(new CustomEvent('awe:ready'));
console.log('[AIWebcam] Main world script loaded');
