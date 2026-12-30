// The app's eyes and ears: three small models, all run on this device.
//   YuNet            finds faces            (MIT)
//   MobileFaceNet    reads expressions      (Apache 2.0)
//   YAMNet           names sounds           (Apache 2.0)
import * as ort from './vendor/ort/ort.wasm.min.mjs';

const here = path => new URL(path, import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = here('./vendor/ort/');
ort.env.logLevel = 'error';

export const FACE = 320;          // the square the face finder looks at
const CROP = 112;                 // the square the expression reader looks at
// Where the eyes, nose and mouth corners sit in a face in standard pose, in a CROP square
const ALIGN = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
// YAMNet class numbers, grouped into what matters for home videos
const SOUNDS = { kid: [1, 4, 10, 66], laugh: [13, 14, 15, 16, 17, 18], cry: [19, 20, 21], talk: [0, 2, 3], sing: [24, 29], quiet: [494] };
const HAPPY = 3;                  // the expression reader's answer for "happy"
let models;

export async function load() {
  if (models) return;
  const options = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  const [face, look, sound] = await Promise.all(['yunet_320', 'fer', 'yamnet'].map(n => ort.InferenceSession.create(here(`./vendor/models/${n}.onnx`), options)));
  models = { face, look, sound };
}

const square = new OffscreenCanvas(FACE, FACE), squareCtx = square.getContext('2d', { willReadFrequently: true });
const crop = new OffscreenCanvas(CROP, CROP), cropCtx = crop.getContext('2d', { willReadFrequently: true });

// Canvas pixels -> model input: three planes in `order`, each value * scale + shift.
function planes(data, n, order, scale, shift) {
  const out = new Float32Array(3 * n), [a, b, c] = order;
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    out[i] = data[j + a] * scale + shift;
    out[n + i] = data[j + b] * scale + shift;
    out[2 * n + i] = data[j + c] * scale + shift;
  }
  return out;
}

// Draws `src` centred in the FACE square after `turn` quarter turns anticlockwise.
function place(ctx, src, turn) {
  const k = FACE / Math.max(src.width, src.height);
  ctx.translate(FACE / 2, FACE / 2);
  ctx.rotate(-turn * Math.PI / 2);
  ctx.scale(k, k);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
}

// The faces in `src`, biggest first: { x, y, w, h, pts, score } in FACE-square pixels.
// `pts` are the eyes, nose tip and mouth corners. `min`: the least score that counts.
export async function findFaces(src, turn = 0, min = 0.6) {
  squareCtx.setTransform(1, 0, 0, 1, 0, 0);
  squareCtx.fillStyle = '#000';
  squareCtx.fillRect(0, 0, FACE, FACE);
  squareCtx.imageSmoothingQuality = 'medium';
  place(squareCtx, src, turn);
  const px = squareCtx.getImageData(0, 0, FACE, FACE).data;
  const out = await models.face.run({ input: new ort.Tensor('float32', planes(px, FACE * FACE, [2, 1, 0], 1, 0), [1, 3, FACE, FACE]) });
  const hits = [];
  for (const stride of [8, 16, 32]) {
    const n = FACE / stride, cls = out[`cls_${stride}`].data, obj = out[`obj_${stride}`].data, box = out[`bbox_${stride}`].data, kps = out[`kps_${stride}`].data;
    for (let i = 0; i < n * n; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score <= min) continue;
      const col = i % n, row = (i / n) | 0, w = Math.exp(box[4 * i + 2]) * stride, h = Math.exp(box[4 * i + 3]) * stride, pts = [];
      for (let k = 0; k < 5; k++) pts.push((kps[10 * i + 2 * k] + col) * stride, (kps[10 * i + 2 * k + 1] + row) * stride);
      hits.push({ x: (col + box[4 * i]) * stride - w / 2, y: (row + box[4 * i + 1]) * stride - h / 2, w, h, pts, score });
    }
  }
  // The same face is found at several sizes: keep the surest of any that overlap.
  hits.sort((a, b) => b.score - a.score);
  const overlap = (a, b) => {
    const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return w * h / (a.w * a.h + b.w * b.h - w * h);
  };
  const kept = [];
  for (const a of hits) if (kept.every(b => overlap(a, b) < 0.3)) kept.push(a);
  return kept.sort((a, b) => b.w * b.h - a.w * a.h);
}
export const eyeAngle = f => Math.atan2(f.pts[3] - f.pts[1], f.pts[2] - f.pts[0]);

// A face cut out and straightened to a standard pose, as CROP-square pixels.
export function portrait(src, turn, face) {
  const p = face.pts;
  let mx = 0, my = 0, ux = 0, uy = 0;
  for (let i = 0; i < 5; i++) { mx += p[2 * i] / 5; my += p[2 * i + 1] / 5; ux += ALIGN[2 * i] / 5; uy += ALIGN[2 * i + 1] / 5; }
  let a = 0, b = 0, d = 0;                             // the turn and size that fit best (least squares)
  for (let i = 0; i < 5; i++) {
    const x = p[2 * i] - mx, y = p[2 * i + 1] - my, u = ALIGN[2 * i] - ux, v = ALIGN[2 * i + 1] - uy;
    a += x * u + y * v;
    b += x * v - y * u;
    d += x * x + y * y;
  }
  a /= d;
  b /= d;
  cropCtx.setTransform(1, 0, 0, 1, 0, 0);
  cropCtx.fillStyle = '#000';
  cropCtx.fillRect(0, 0, CROP, CROP);
  cropCtx.setTransform(a, b, -b, a, ux - a * mx + b * my, uy - b * mx - a * my);
  cropCtx.imageSmoothingQuality = 'high';
  place(cropCtx, src, turn);
  return cropCtx.getImageData(0, 0, CROP, CROP).data;
}

// 0..1, how happy that face looks. By far the slowest question, so ask it rarely.
export async function happiness(px) {
  const input = new ort.Tensor('float32', planes(px, CROP * CROP, [0, 1, 2], 1 / 127.5, -1), [1, 3, CROP, CROP]);
  const y = (await models.look.run({ [models.look.inputNames[0]]: input }))[models.look.outputNames[0]].data;
  const top = Math.max(...y), e = Array.from(y, v => Math.exp(v - top));
  return e[HAPPY] / e.reduce((s, v) => s + v, 0);
}

// Mono 16 kHz sound in, one row per half second out.
export async function hear(pcm) {
  const HOP = 8000, WIN = 15600, n = Math.max(1, Math.ceil(pcm.length / HOP)), out = { db: new Float32Array(n) };
  for (const k in SOUNDS) out[k] = new Float32Array(n);
  if (pcm.length < 1600) { out.db.fill(-120); out.quiet.fill(1); return out; }
  for (let i = 0; i < n; i++) {
    const a = i * HOP, b = Math.min(pcm.length, a + HOP);
    let sum = 0;
    for (let j = a; j < b; j++) sum += pcm[j] * pcm[j];
    out.db[i] = 20 * Math.log10(Math.sqrt(sum / Math.max(1, b - a)) + 1e-6);
  }
  for (let i = 0; i < n; i += 16) {                     // 16 windows at a time
    const m = Math.min(16, n - i), x = new Float32Array(m * WIN);
    for (let j = 0; j < m; j++) x.set(pcm.subarray((i + j) * HOP, Math.min(pcm.length, (i + j) * HOP + WIN)), j * WIN);
    const scores = (await models.sound.run({ audio: new ort.Tensor('float32', x, [m, WIN]) })).scores.data;
    for (let j = 0; j < m; j++) for (const k in SOUNDS) for (const c of SOUNDS[k]) out[k][i + j] = Math.max(out[k][i + j], scores[j * 521 + c]);
  }
  return out;
}
