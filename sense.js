// The app's eyes and ears: three small models, all run on this device.
//   YuNet            finds faces            (MIT)
//   MobileFaceNet    reads expressions      (Apache 2.0)
//   YAMNet           names sounds           (Apache 2.0)
import * as ort from './vendor/ort/ort.wasm.min.mjs';

const at = p => new URL(p, import.meta.url).href;
ort.env.wasm.numThreads = 1;
ort.env.wasm.wasmPaths = at('./vendor/ort/');
ort.env.logLevel = 'error';

export const FACE = 320;          // square the face finder looks at
const ALIGN = [38.2946, 51.6963, 73.5318, 51.5014, 56.0252, 71.7366, 41.5493, 92.3655, 70.7299, 92.2041];
// YAMNet class numbers, grouped into what matters for home videos
const SOUNDS = { kid: [1, 4, 10, 66], laugh: [13, 14, 15, 16, 17, 18], cry: [19, 20, 21], talk: [0, 2, 3], sing: [24, 29], quiet: [494] };
let M;

export async function load() {
  if (M) return;
  const o = { executionProviders: ['wasm'], graphOptimizationLevel: 'all', logSeverityLevel: 3 };
  const [face, look, sound] = await Promise.all(['yunet_320', 'fer', 'yamnet'].map(n => ort.InferenceSession.create(at(`./vendor/models/${n}.onnx`), o)));
  M = { face, look, sound };
}

const small = new OffscreenCanvas(FACE, FACE), sctx = small.getContext('2d', { willReadFrequently: true });
const crop = new OffscreenCanvas(112, 112), cctx = crop.getContext('2d', { willReadFrequently: true });

function planes(data, n, order, scale, shift) {        // canvas pixels -> model input
  const f = new Float32Array(3 * n), [a, b, c] = order;
  for (let i = 0, j = 0; i < n; i++, j += 4) { f[i] = data[j + a] * scale + shift; f[n + i] = data[j + b] * scale + shift; f[2 * n + i] = data[j + c] * scale + shift; }
  return f;
}

// Draw `src` centred in a FACE square after `turn` quarter turns anticlockwise.
function place(src, turn) {
  const k = FACE / Math.max(src.width, src.height);
  sctx.setTransform(1, 0, 0, 1, 0, 0); sctx.fillStyle = '#000'; sctx.fillRect(0, 0, FACE, FACE);
  sctx.translate(FACE / 2, FACE / 2); sctx.rotate(-turn * Math.PI / 2); sctx.scale(k, k);
  sctx.imageSmoothingQuality = 'medium'; sctx.drawImage(src, -src.width / 2, -src.height / 2);
}

export async function findFaces(src, turn = 0, min = 0.6) {
  place(src, turn);
  const px = sctx.getImageData(0, 0, FACE, FACE).data;
  const out = await M.face.run({ input: new ort.Tensor('float32', planes(px, FACE * FACE, [2, 1, 0], 1, 0), [1, 3, FACE, FACE]) });
  const hits = [];
  for (const s of [8, 16, 32]) {
    const n = FACE / s, cls = out[`cls_${s}`].data, obj = out[`obj_${s}`].data, box = out[`bbox_${s}`].data, kp = out[`kps_${s}`].data;
    for (let i = 0; i < n * n; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score <= min) continue;
      const c = i % n, r = (i / n) | 0, w = Math.exp(box[4 * i + 2]) * s, h = Math.exp(box[4 * i + 3]) * s, pts = [];
      for (let k = 0; k < 5; k++) pts.push((kp[10 * i + 2 * k] + c) * s, (kp[10 * i + 2 * k + 1] + r) * s);
      hits.push({ x: (c + box[4 * i]) * s - w / 2, y: (r + box[4 * i + 1]) * s - h / 2, w, h, pts, score });
    }
  }
  hits.sort((a, b) => b.score - a.score);
  const keep = [];
  for (const a of hits) if (keep.every(b => {
    const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)), h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
    return w * h / (a.w * a.h + b.w * b.h - w * h) < 0.3;
  })) keep.push(a);
  return keep.sort((a, b) => b.w * b.h - a.w * a.h);
}
export const eyeAngle = f => Math.atan2(f.pts[3] - f.pts[1], f.pts[2] - f.pts[0]);

// A face cut out and straightened to a standard pose, kept small until needed.
export function portrait(src, turn, face) {
  const p = face.pts; let mx = 0, my = 0, ux = 0, uy = 0;
  for (let i = 0; i < 5; i++) { mx += p[2 * i] / 5; my += p[2 * i + 1] / 5; ux += ALIGN[2 * i] / 5; uy += ALIGN[2 * i + 1] / 5; }
  let a = 0, b = 0, d = 0;                             // least-squares rotate + scale
  for (let i = 0; i < 5; i++) { const x = p[2 * i] - mx, y = p[2 * i + 1] - my, u = ALIGN[2 * i] - ux, v = ALIGN[2 * i + 1] - uy; a += x * u + y * v; b += x * v - y * u; d += x * x + y * y; }
  a /= d; b /= d;
  const k = FACE / Math.max(src.width, src.height);
  cctx.setTransform(1, 0, 0, 1, 0, 0); cctx.fillStyle = '#000'; cctx.fillRect(0, 0, 112, 112);
  cctx.setTransform(a, b, -b, a, ux - a * mx + b * my, uy - b * mx - a * my);
  cctx.translate(FACE / 2, FACE / 2); cctx.rotate(-turn * Math.PI / 2); cctx.scale(k, k);
  cctx.imageSmoothingQuality = 'high'; cctx.drawImage(src, -src.width / 2, -src.height / 2);
  return cctx.getImageData(0, 0, 112, 112).data;
}
// 0..1, how happy that face looks. By far the slowest question, so ask it rarely.
export async function happiness(px) {
  const t = new ort.Tensor('float32', planes(px, 112 * 112, [0, 1, 2], 1 / 127.5, -1), [1, 3, 112, 112]);
  const y = (await M.look.run({ [M.look.inputNames[0]]: t }))[M.look.outputNames[0]].data;
  const top = Math.max(...y), e = Array.from(y, v => Math.exp(v - top));
  return e[3] / e.reduce((s, v) => s + v, 0);
}

// Mono 16 kHz sound in, one row per half second out.
export async function hear(pcm) {
  const HOP = 8000, WIN = 15600, n = Math.max(1, Math.ceil(pcm.length / HOP)), out = { db: new Float32Array(n) };
  for (const k in SOUNDS) out[k] = new Float32Array(n);
  if (pcm.length < 1600) { out.db.fill(-120); out.quiet.fill(1); return out; }
  for (let i = 0; i < n; i++) {
    const a = i * HOP, b = Math.min(pcm.length, a + HOP); let s = 0;
    for (let j = a; j < b; j++) s += pcm[j] * pcm[j];
    out.db[i] = 20 * Math.log10(Math.sqrt(s / Math.max(1, b - a)) + 1e-6);
  }
  for (let i = 0; i < n; i += 16) {
    const m = Math.min(16, n - i), x = new Float32Array(m * WIN);
    for (let j = 0; j < m; j++) x.set(pcm.subarray((i + j) * HOP, Math.min(pcm.length, (i + j) * HOP + WIN)), j * WIN);
    const y = (await M.sound.run({ audio: new ort.Tensor('float32', x, [m, WIN]) })).scores.data;
    for (let j = 0; j < m; j++) for (const k in SOUNDS) for (const c of SOUNDS[k]) out[k][i + j] = Math.max(out[k][i + j], y[j * 521 + c]);
  }
  return out;
}
