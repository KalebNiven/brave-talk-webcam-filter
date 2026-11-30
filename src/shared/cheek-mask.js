/**
 * Shared cheek-mask painting.
 *
 * Used by the extension (src/content/injected.js) to build the u_cheekMask
 * texture every time MediaPipe landmarks update, AND by the test fixture
 * generator to produce the identical mask offline from cached landmarks.
 */

export function averagePoint(points) {
  const sum = points.reduce((acc, point) => {
    acc.x += point.x;
    acc.y += point.y;
    return acc;
  }, { x: 0, y: 0 });
  return { x: sum.x / points.length, y: sum.y / points.length };
}

export function pickPoint(landmarks, index, fallback) {
  const point = landmarks[index];
  return point ? { x: point.x, y: point.y } : fallback;
}

export function pointDistance(a, b, w, h) {
  const dx = (a.x - b.x) * w;
  const dy = (a.y - b.y) * h;
  return Math.sqrt(dx * dx + dy * dy);
}

export function drawSoftEllipse(ctx, cx, cy, rx, ry, alpha) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.scale(Math.max(rx, 1), Math.max(ry, 1));
  const gradient = ctx.createRadialGradient(0, 0, 0.12, 0, 0, 1.0);
  gradient.addColorStop(0.0, `rgba(255,255,255,${alpha})`);
  gradient.addColorStop(0.68, `rgba(255,255,255,${alpha * 0.82})`);
  gradient.addColorStop(1.0, 'rgba(255,255,255,0.0)');
  ctx.fillStyle = gradient;
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

export function cutEllipse(ctx, cx, cy, rx, ry) {
  ctx.save();
  ctx.globalCompositeOperation = 'destination-out';
  ctx.translate(cx, cy);
  ctx.scale(Math.max(rx, 1), Math.max(ry, 1));
  ctx.fillStyle = 'rgba(0,0,0,1)';
  ctx.beginPath();
  ctx.arc(0, 0, 1, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

/**
 * Paint the cheek mask into a 2D context sized w×h.
 * landmarks: MediaPipe FaceLandmarker normalized points (or null → empty mask).
 */
export function paintCheekMask(ctx, w, h, landmarks) {
  ctx.clearRect(0, 0, w, h);

  if (!landmarks || !landmarks.length) return;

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
  const eyeRadiusX = Math.max(pointDistance(pickPoint(landmarks, 33, leftEye), pickPoint(landmarks, 133, leftEye), w, h) * 1.05, faceWidth * 0.045);
  const eyeRadiusY = Math.max(faceHeight * 0.04, eyeRadiusX * 0.58);
  const mouthRadiusX = Math.max(pointDistance(mouthLeft, mouthRight, w, h) * 0.95, faceWidth * 0.11);
  const mouthRadiusY = Math.max(faceHeight * 0.07, mouthRadiusX * 0.42);
  const noseRadiusX = Math.max(faceWidth * 0.065, 14);
  const noseRadiusY = Math.max(faceHeight * 0.12, 20);

  drawSoftEllipse(ctx, leftCenterX, cheekCenterY, leftRadiusX, cheekRadiusY, 1.0);
  drawSoftEllipse(ctx, rightCenterX, cheekCenterY, rightRadiusX, cheekRadiusY, 1.0);
  cutEllipse(ctx, leftEye.x * w, leftEye.y * h, eyeRadiusX, eyeRadiusY);
  cutEllipse(ctx, rightEye.x * w, rightEye.y * h, eyeRadiusX, eyeRadiusY);
  cutEllipse(ctx, mouthCenter.x * w, mouthCenter.y * h, mouthRadiusX, mouthRadiusY);
  cutEllipse(ctx, nose.x * w, cheekCenterY, noseRadiusX, noseRadiusY);
}
