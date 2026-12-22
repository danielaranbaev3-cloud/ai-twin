// Live face scan: MediaPipe Face Landmarker on the camera feed, guided poses,
// captures the person's own expressions as 3D shapes, cuts out the bust with selfie segmentation.
import { FilesetResolver, FaceLandmarker, ImageSegmenter } from 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs';
import { STABLE, OVAL } from './head3d.js';

let fileset, landmarker, segmenter, mode = '';
const MOBILE = /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const SPARSE = (() => { const out = []; let i = 0; for (const e of FaceLandmarker.FACE_LANDMARKS_TESSELATION) { if (i++ % 4 === 0) out.push(e); } return out; })();
async function make(Cls, opts) {
  try { return await Cls.createFromOptions(fileset, opts); }
  catch (e) { opts.baseOptions.delegate = 'CPU'; return await Cls.createFromOptions(fileset, opts); }
}
export async function loadVision() {
  fileset ??= await FilesetResolver.forVisionTasks('https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm');
  landmarker ??= await make(FaceLandmarker, { baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task', delegate: 'GPU' }, runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true });
  mode = 'VIDEO';
  return landmarker;
}
async function loadSegmenter() {
  segmenter ??= await make(ImageSegmenter, { baseOptions: { modelAssetPath: 'https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite', delegate: 'GPU' }, runningMode: 'IMAGE', outputCategoryMask: false, outputConfidenceMasks: true });
  return segmenter;
}
async function setMode(m) { if (mode !== m) { await landmarker.setOptions({ runningMode: m }); mode = m; } }

export const TESS = FaceLandmarker.FACE_LANDMARKS_TESSELATION;
const bsMap = r => { const o = {}; (r.faceBlendshapes?.[0]?.categories || []).forEach(c => o[c.categoryName] = c.score); return o; };
function metrics(lm, bs) {
  const n = lm[1], l = lm[234], r = lm[454];
  const yaw = ((n.x - l.x) / (r.x - l.x) - 0.5) * 2;
  const ey = (lm[33].y + lm[263].y) / 2, pitch = (n.y - ey) / (lm[152].y - ey);
  const size = Math.hypot(r.x - l.x, r.y - l.y);
  const smile = ((bs.mouthSmileLeft || 0) + (bs.mouthSmileRight || 0)) / 2;
  const blink = Math.min(bs.eyeBlinkLeft || 0, bs.eyeBlinkRight || 0);
  return { yaw, pitch, size, smile, blink, jaw: bs.jawOpen || 0, brows: Math.max(bs.browInnerUp || 0, ((bs.browOuterUpLeft || 0) + (bs.browOuterUpRight || 0)) / 2), round: Math.max(bs.mouthPucker || 0, (bs.mouthFunnel || 0) * 1.2) };
}

export const STEPS = [
  { k: 'front', t: 'Look straight at the camera', say: 'Look straight at the camera, with a relaxed face, and hold still.', test: (m, s) => Math.abs(m.yaw) < 0.12 && m.pitch > 0.22 && m.pitch < 0.7 && m.blink < 0.35 && m.jaw < 0.12 && m.smile < 0.4 && m.size > 0.18, hold: 900 },
  { k: 'turnA', t: 'Slowly turn your head to one side', say: 'Now slowly turn your head to one side.', test: m => Math.abs(m.yaw) > 0.3, hold: 250 },
  { k: 'turnB', t: 'Now turn to the other side', say: 'Great. Now turn to the other side.', test: (m, s) => Math.abs(m.yaw) > 0.3 && Math.sign(m.yaw) !== s.sideA, hold: 250 },
  { k: 'smile', t: 'Give a big smile, showing your teeth', say: 'Face the camera and give me a big smile, showing your teeth.', val: m => m.smile, need: 0.5 },
  { k: 'brows', t: 'Raise your eyebrows high', say: 'Relax. Now raise your eyebrows high, like you are surprised, with your mouth closed.', val: m => m.jaw < 0.3 ? m.brows : 0, need: 0.4 },
  { k: 'open', t: 'Open your mouth wide: "ahh"', say: 'Relax your face. Now open your mouth wide, like at the doctor, and say ahh.', val: m => m.jaw, need: 0.38 },
  { k: 'round', t: 'Push your lips forward: "ooo"', say: 'Close your mouth and relax. Now push your lips forward into a small ooo, like blowing out a candle.', val: m => m.jaw < 0.45 ? m.round : 0, need: 0.4 },
  { k: 'blink', t: 'Close your eyes until you hear the beep', say: 'Last one. Close your eyes until you hear the beep.', val: m => m.blink, need: 0.5, relaxed: true },
];

export class Scanner {
  constructor({ video, overlay, onStatus, onStep, speak, accent }) {
    Object.assign(this, { video, overlay, onStatus, onStep, speak, accent: accent || '#8b5cf6' });
    this.caps = {}; this.i = 0; this.side = { sideA: 0 }; this.running = false;
  }
  async start() {
    this.onStatus?.('Starting camera…');
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: MOBILE ? 960 : 1280 }, height: { ideal: MOBILE ? 720 : 960 }, frameRate: { ideal: 30, max: 30 } }, audio: false });
    this.video.srcObject = this.stream; this.video.muted = true; this.video.playsInline = true; await this.video.play();
    this.onStatus?.('Loading face tracking…'); await loadVision(); await setMode('VIDEO');
    this.running = true; this.announce(); this.tick();
  }
  stop() { this.running = false; cancelAnimationFrame(this.raf); this.stream?.getTracks().forEach(t => t.stop()); this.stream = null; }
  announce() { const s = STEPS[this.i]; if (!s) return; this.onStep?.(this.i, s); this.speak?.(s.say); this.since = 0; this.peak = null; this.relaxed = false; this.relaxSince = 0; this.annT = performance.now(); }
  grab(key, force) { const now = performance.now(); if (!force && now - (this.grabT || 0) < 300) return; this.grabT = now; const c = this[key] ??= document.createElement('canvas'); c.width = this.video.videoWidth; c.height = this.video.videoHeight; c.getContext('2d').drawImage(this.video, 0, 0); }
  // "Capture now": take the pose as the face is right now (for when automatic detection doesn't trigger)
  skip() { const s = STEPS[this.i]; if (!s) return; if (this.lastLm) { if (s.k === 'open') this.grab('openFrame', true); this.capture(s, (this.peak?.lm || this.lastLm).map(o => ({ ...o })), this.lastM); return; } if (s.k === 'front') return; this.i++; if (this.i >= STEPS.length) this.finish(); else this.announce(); }
  beep(f = 880) { try { const ac = this.ac ??= new (window.AudioContext || window.webkitAudioContext)(); const o = ac.createOscillator(), g = ac.createGain(); o.frequency.value = f; g.gain.setValueAtTime(0.15, ac.currentTime); g.gain.exponentialRampToValueAtTime(0.001, ac.currentTime + 0.25); o.connect(g).connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.26); } catch (e) {} }
  tick() {
    if (!this.running) return; this.raf = requestAnimationFrame(() => this.tick());
    const v = this.video; if (v.paused && !this.resuming) { this.resuming = true; v.play().catch(() => {}).finally(() => this.resuming = false); } if (v.readyState < 2) return;
    const now = performance.now(); if (now - (this.lastT || 0) < (MOBILE ? 70 : 33)) return; this.lastT = now;
    if (v.currentTime === this.lastVT) return; this.lastVT = v.currentTime;
    let r; try { r = landmarker.detectForVideo(v, now); } catch (e) { return; }
    const lm = r.faceLandmarks?.[0]; this.draw(lm);
    if (!lm) { this.onStatus?.('Move your face into the oval'); this.since = 0; return; }
    const bs = bsMap(r), m = metrics(lm, bs), s = STEPS[this.i]; if (!s) return; this.lastLm = lm; this.lastM = m;
    if (m.size < 0.18) { this.onStatus?.('Come a little closer'); this.since = 0; return; }
    const ok = s.test ? s.test(m, this.side) : false;
    if (s.val) {
      const bar = f => '▮'.repeat(Math.round(f * 10)) + '▯'.repeat(10 - Math.round(f * 10));
      if (!this.relaxed) {
        const neutral = s.relaxed || (m.jaw < 0.16 && m.smile < 0.35 && m.brows < 0.35 && m.round < 0.35);
        if (now - this.annT > 1400 && neutral) { this.relaxSince ||= now; if (now - this.relaxSince > 300) { this.relaxed = true; this.onStatus?.(s.t + '  ' + bar(0)); } }
        else { this.relaxSince = 0; this.onStatus?.(now - this.annT > 1400 ? 'First relax your face and close your mouth…' : s.t); }
        return;
      }
      const v = s.val(m), f = Math.min(1, v / s.need);
      if (v >= s.need) {
        if (!this.peak) this.peak = { t: now, p: -1 };
        if (v > this.peak.p) { Object.assign(this.peak, { p: v, lm: lm.map(o => ({ ...o })) }); if (s.k === 'open') this.grab('openFrame'); }
        this.onStatus?.('Hold it…  ' + bar(1));
        if (now - this.peak.t > 700) this.capture(s, this.peak.lm, m);
      } else { this.onStatus?.((this.peak ? 'Keep holding it!  ' : s.t + '  ') + bar(f)); if (this.peak && now - this.peak.t > 1500) this.capture(s, this.peak.lm, m); }
    } else {
      if (ok) { this.since ||= now; this.onStatus?.('Hold still…'); if (now - this.since > s.hold) this.capture(s, lm.map(o => ({ ...o })), m); }
      else { this.since = 0; this.onStatus?.(s.k === 'front' ? (Math.abs(m.yaw) >= 0.1 ? 'Face the camera straight on' : m.smile >= 0.35 || m.jaw >= 0.1 ? 'Relax your face' : m.blink >= 0.3 ? 'Keep your eyes open' : 'Hold your head level') : s.t); }
    }
  }
  capture(s, lm, m) {
    if (s.k === 'front') { const c = document.createElement('canvas'); c.width = this.video.videoWidth; c.height = this.video.videoHeight; c.getContext('2d').drawImage(this.video, 0, 0); this.frame = c; }
    if (s.k === 'turnA') this.side.sideA = Math.sign(m.yaw);
    this.caps[s.k] = lm; this.beep(s.k === 'blink' ? 1200 : 880);
    this.i++; if (this.i >= STEPS.length) this.finish(); else setTimeout(() => this.running && this.announce(), 350);
  }
  finish() { this.running = false; this.onStep?.(STEPS.length, null); this.done?.(); }
  draw(lm) {
    const c = this.overlay, x = c.getContext('2d'), W = c.clientWidth, H = c.clientHeight, dpr = MOBILE ? 1 : Math.min(2, devicePixelRatio || 1);
    if (c.width !== Math.round(W * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H); if (!lm) return;
    const vw = this.video.videoWidth, vh = this.video.videoHeight, sc = Math.max(W / vw, H / vh), ox = (W - vw * sc) / 2, oy = (H - vh * sc) / 2;
    const P = p => [W - (ox + p.x * vw * sc), oy + p.y * vh * sc];
    x.strokeStyle = this.accent + '55'; x.lineWidth = 0.6; x.beginPath();
    for (const e of (MOBILE ? SPARSE : TESS)) { const a = P(lm[e.start]), b = P(lm[e.end]); x.moveTo(a[0], a[1]); x.lineTo(b[0], b[1]); }
    x.stroke(); x.fillStyle = '#fff'; x.shadowColor = this.accent; x.shadowBlur = 8;
    OVAL.forEach(i => { const [a, b] = P(lm[i]); x.fillRect(a - 1.2, b - 1.2, 2.4, 2.4); }); x.shadowBlur = 0;
  }
  async build() { return buildScan(this.frame, this.caps.front, this.caps, this.openFrame); }
}

export async function scanFromPhoto(file) {
  await loadVision(); await setMode('IMAGE');
  const url = URL.createObjectURL(file); const im = new Image(); im.src = url; await im.decode();
  const c = document.createElement('canvas'); const k = Math.min(1, 1600 / Math.max(im.naturalWidth, im.naturalHeight)); c.width = Math.round(im.naturalWidth * k); c.height = Math.round(im.naturalHeight * k); c.getContext('2d').drawImage(im, 0, 0, c.width, c.height); URL.revokeObjectURL(url);
  const r = landmarker.detect(c); await setMode('VIDEO');
  const lm = r.faceLandmarks?.[0]; if (!lm) throw new Error('No face found in that photo. Use a clear, front-facing photo.');
  return buildScan(c, lm, { front: lm });
}

function sim2(src, dst, idx) { // similarity transform src -> dst using 2D points
  let sx = 0, sy = 0, dx = 0, dy = 0, n = idx.length;
  idx.forEach(i => { sx += src[i][0]; sy += src[i][1]; dx += dst[i][0]; dy += dst[i][1]; }); sx /= n; sy /= n; dx /= n; dy /= n;
  let a = 0, b = 0, q = 0, sz = 0, dz = 0;
  idx.forEach(i => { const X = src[i][0] - sx, Y = src[i][1] - sy, U = dst[i][0] - dx, V = dst[i][1] - dy; a += X * U + Y * V; b += X * V - Y * U; q += X * X + Y * Y; sz += src[i][2]; dz += dst[i][2]; });
  a /= q; b /= q; const k = Math.hypot(a, b); sz /= n; dz /= n;
  let err = 0; const map = p => [a * (p[0] - sx) - b * (p[1] - sy) + dx, b * (p[0] - sx) + a * (p[1] - sy) + dy, (p[2] - sz) * k + dz];
  idx.forEach(i => { const m = map(src[i]); err += (m[0] - dst[i][0]) ** 2 + (m[1] - dst[i][1]) ** 2; });
  return { map, err };
}

const INNER = [78,191,80,81,82,13,312,311,310,415,308,324,318,402,317,14,87,178,88,95];
export function mouthTexture(img, lm) {
  if (!img || !lm) return null;
  const W = img.width, H = img.height, P = INNER.map(i => [lm[i].x * W, lm[i].y * H]);
  let x0 = Math.min(...P.map(p => p[0])), x1 = Math.max(...P.map(p => p[0])), y0 = Math.min(...P.map(p => p[1])), y1 = Math.max(...P.map(p => p[1]));
  if (y1 - y0 < (x1 - x0) * 0.25) return null; // mouth was not really open
  const pad = (x1 - x0) * 0.12; x0 -= pad; x1 += pad; y0 -= pad; y1 += pad;
  const k = Math.min(1, 320 / (x1 - x0)), c = document.createElement('canvas'); c.width = Math.round((x1 - x0) * k); c.height = Math.round((y1 - y0) * k);
  c.getContext('2d').drawImage(img, x0, y0, x1 - x0, y1 - y0, 0, 0, c.width, c.height);
  return { img: c.toDataURL('image/jpeg', 0.9), uv: P.map(([x, y]) => [(x - x0) / (x1 - x0), 1 - (y - y0) / (y1 - y0)]) };
}

async function buildScan(frame, frontLm, caps, openFrame) {
  const VW = frame.width, VH = frame.height, px = lm => lm.map(p => [p.x * VW, p.y * VH, p.z * VW]);
  const F = px(frontLm);
  const top = F[10][1], chin = F[152][1], fh = chin - top; let cx = 0; OVAL.forEach(i => cx += F[i][0]); cx /= OVAL.length;
  const cropH = fh * 2.7, cropW = cropH * 0.75, cropX = cx - cropW / 2, cropY = top - fh * 0.62;
  const k = Math.min(1, 1100 / cropH), W = Math.round(cropW * k), H = Math.round(cropH * k);
  const c = document.createElement('canvas'); c.width = W; c.height = H; const x = c.getContext('2d', { willReadFrequently: true });
  // copy the visible part of the frame (manual clipping keeps every browser consistent)
  const sx0 = Math.max(0, cropX), sy0 = Math.max(0, cropY), sx1 = Math.min(VW, cropX + cropW), sy1 = Math.min(VH, cropY + cropH);
  x.drawImage(frame, sx0, sy0, sx1 - sx0, sy1 - sy0, (sx0 - cropX) * k, (sy0 - cropY) * k, (sx1 - sx0) * k, (sy1 - sy0) * k);
  const toCrop = p => [(p[0] - cropX) * k, (p[1] - cropY) * k, p[2] * k];

  // person cut-out
  const alpha = document.createElement('canvas'); alpha.width = W; alpha.height = H; const ax = alpha.getContext('2d', { willReadFrequently: true });
  try {
    const seg = await loadSegmenter(); const res = seg.segment(c); const m = res.confidenceMasks[0]; const arr = m.getAsFloat32Array(), mw = m.width, mh = m.height;
    const mc = document.createElement('canvas'); mc.width = mw; mc.height = mh; const mx = mc.getContext('2d'); const id = mx.createImageData(mw, mh);
    for (let i = 0; i < arr.length; i++) { const t = Math.min(1, Math.max(0, (arr[i] - 0.3) / 0.4)); id.data[i * 4 + 3] = 255 * t * t * (3 - 2 * t); }
    mx.putImageData(id, 0, 0); res.close?.();
    ax.filter = 'blur(1.5px)'; ax.drawImage(mc, 0, 0, W, H); ax.filter = 'none';
  } catch (e) { const g = ax.createRadialGradient(W / 2, H * 0.45, W * 0.2, W / 2, H * 0.5, W * 0.62); g.addColorStop(0, '#000'); g.addColorStop(1, 'rgba(0,0,0,0)'); ax.fillStyle = g; ax.fillRect(0, 0, W, H); }
  ax.fillStyle = '#000'; ax.beginPath(); OVAL.forEach((i, n) => { const [a, b] = toCrop(F[i]); n ? ax.lineTo(a, b) : ax.moveTo(a, b); }); ax.fill();
  const img = x.getImageData(0, 0, W, H), al = ax.getImageData(0, 0, W, H).data;
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = Math.min(img.data[i], al[i]);
  x.putImageData(img, 0, 0);
  let photo = c.toDataURL('image/webp', 0.92); if (!photo.startsWith('data:image/webp')) photo = c.toDataURL('image/png');

  const neutral = new Float32Array(478 * 3); F.forEach((p, i) => neutral.set(toCrop(p), i * 3));
  const morphs = {};
  for (const key of ['smile', 'brows', 'open', 'round', 'blink']) {
    if (!caps[key]) continue; const E = px(caps[key]); const { map } = sim2(E, F, STABLE);
    const a = new Float32Array(478 * 3); E.forEach((p, i) => a.set(toCrop(map(p)), i * 3)); morphs[key] = a;
  }
  // depth calibration from the two head turns: find the depth scale that best explains how the face moved
  const zs = [];
  for (const key of ['turnA', 'turnB']) {
    if (!caps[key]) continue; const T = px(caps[key]); let best = { e: 1e18, s: 1 };
    let mx = 0, mz = 0; STABLE.forEach(i => { mx += F[i][0]; mz += F[i][2]; }); mx /= STABLE.length; mz /= STABLE.length;
    for (let th = -50; th <= 50; th += 2) { if (Math.abs(th) < 8) continue; const r = th * Math.PI / 180, co = Math.cos(r), si = Math.sin(r);
      for (let s = 0.5; s <= 1.81; s += 0.05) { const R = F.map(p => [(p[0] - mx) * co - (p[2] - mz) * s * si, p[1], 0]); const { err } = sim2(R, T, STABLE); if (err < best.e) best = { e: err, s }; } }
    zs.push(best.s);
  }
  const zScale = zs.length ? Math.min(1.5, Math.max(0.7, zs.reduce((a, b) => a + b) / zs.length)) : 1;
  let mouth = null; try { mouth = mouthTexture(openFrame, caps.open); } catch (e) {}
  return { photo, w: W, h: H, neutral, morphs, zScale, mouth, created: Date.now() };
}
