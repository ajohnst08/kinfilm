// Turn a list of chosen moments into one video, on this device.
//
// Frames are drawn upright. Where a clip's shape differs from the movie's, it is
// enlarged as far as the faces in it allow, and the gap is filled with a soft blur
// of the same picture rather than black bars. Cuts slide to a gap between words. Loudness is evened out gently: quiet clips come up, but never so
// far that hiss does, and nothing is allowed to clip.
import { ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BufferSource, BufferTarget, CanvasSink, CanvasSource, EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, StreamTarget, VideoSampleSink, canEncodeVideo } from './vendor/mediabunny.mjs';
import { sourceOf } from './measure.js';
import { focus } from './planner.js';
import { FACE, findFaces, load } from './sense.js';

const RATE = 48000, FPS = 30, FADE_IN = 0.08, FADE_OUT = 0.25, TARGET = -20, LIFT = 12, DROP = 12, CEILING = 0.84;

// --- sound -----------------------------------------------------------------
class Biquad {
  constructor(b0, b1, b2, a1, a2) { Object.assign(this, { b0, b1, b2, a1, a2, x1: 0, x2: 0, y1: 0, y2: 0 }); }
  run(x) { const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2; this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y; return y; }
}
// Perceived loudness, ITU-R BS.1770 with gating, for 48 kHz stereo.
export function loudness(ch) {
  const n = ch[0].length, hop = 4800, win = 19200, e = new Float64Array(Math.ceil(n / hop));
  for (const x of ch) {
    const a = new Biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585), b = new Biquad(1, -2, 1, -1.99004745483398, 0.99007225036621);
    for (let i = 0; i < n; i++) { const y = b.run(a.run(x[i])); e[(i / hop) | 0] += y * y; }
  }
  const p = []; for (let i = 0; i + 4 <= e.length; i++) p.push((e[i] + e[i + 1] + e[i + 2] + e[i + 3]) / win);
  const lu = v => -0.691 + 10 * Math.log10(v + 1e-12), avg = a => a.reduce((s, v) => s + v, 0) / (a.length || 1);
  let g = p.filter(v => lu(v) > -70); if (!g.length) return -Infinity;
  const rel = lu(avg(g)) - 10; g = g.filter(v => lu(v) > rel); return lu(avg(g));
}
async function raw(input, a, b) {
  const n = Math.round((b - a) * RATE), out = [new Float32Array(n), new Float32Array(n)];
  for (const track of await input.getAudioTracks()) {
    if (!await track.canDecode()) continue;
    for await (const s of new AudioSampleSink(track).samples(a, b)) {
      const k = s.sampleRate / RATE, m = s.numberOfFrames, off = (s.timestamp - a) * RATE, i0 = Math.max(0, Math.ceil(off)), i1 = Math.min(n, Math.ceil(off + m / k));
      for (let c = 0; c < 2; c++) {
        const p = new Float32Array(m); s.copyTo(p, { planeIndex: Math.min(c, s.numberOfChannels - 1), format: 'f32-planar' });
        for (let i = i0; i < i1; i++) { const x = (i - off) * k, j = Math.max(0, Math.min(m - 1, x | 0)), f = x - j; out[c][i] = p[j] + (p[Math.min(m - 1, j + 1)] - p[j]) * f; }
      }
      s.close();
    }
    break;
  }
  return out;
}
// The quietest spot within `reach` seconds of `at` (both in seconds, into `x`).
export function quietSpot(x, rate, at, reach = 0.5) {
  const hop = Math.round(rate * 0.02), n = Math.floor(x.length / hop), e = new Float64Array(n); let last = 0;
  for (let i = 0; i < n; i++) { let s = 0; for (let j = i * hop; j < (i + 1) * hop; j++) { const d = x[j] - 0.95 * last; last = x[j]; s += d * d; } e[i] = 10 * Math.log10(s / hop + 1e-9); }
  let best = at, low = Infinity;
  for (let i = 0; i < n; i++) { const t = (i + 0.5) * hop / rate, far = Math.abs(t - at); if (far > reach) continue; let s = 0, c = 0; for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) { s += e[j]; c++; } const v = s / c + 5 * far; if (v < low - 1e-9) { low = v; best = t; } }
  return best;
}
// Settles where each moment starts and ends, and how its picture is framed.
export async function prepare(m, tall) {
  const input = new Input({ source: sourceOf(m.file), formats: ALL_FORMATS });
  try {
    const v = await input.getPrimaryVideoTrack(), dur = await v.computeDuration({ metadataOnly: true }), edge = async t => { const a = Math.max(0, t - 0.6), x = (await raw(input, a, Math.min(dur, t + 0.6)))[0]; return a + quietSpot(x, RATE, t - a); };
    let { a, b } = m; if (a > 0.1) a = await edge(a); if (b < dur - 0.3) b = await edge(b); if (b - a > 1) { m.a = a; m.b = b; }
    const turn = m.turn || 0, side = turn % 2, dw = await v.getDisplayWidth(), dh = await v.getDisplayHeight(), sw = side ? dh : dw, sh = side ? dw : dh, W = tall ? 1080 : 1920, H = tall ? 1920 : 1080; m.look = { zoom: 1, x: 0.5, y: 0.5 };
    if ((sw > sh) !== (W > H)) {
      await load(); const z = 640 / Math.max(dw, dh), k = FACE / Math.max(dw, dh), uw = sw * k, uh = sh * k, ox = (FACE - uw) / 2, oy = (FACE - uh) / 2, found = [], sink = new CanvasSink(v, { width: Math.round(dw * z), height: Math.round(dh * z), fit: 'fill' });
      for (let i = 0; i < 6; i++) { const s = await sink.getCanvas(m.a + (m.b - m.a) * (i + 0.5) / 6); if (s) for (const f of await findFaces(s.canvas, (4 - turn) % 4)) found.push({ x: (f.x - ox) / uw, y: (f.y - oy) / uh, w: f.w / uw, h: f.h / uh }); }
      m.look = focus(found, sw, sh, W, H);
    }
  } catch (e) { console.warn('Using the plain cut for', m.id, e); } finally { input.dispose(); }
  return m;
}
async function soundOf(input, a, b) {
  const out = await raw(input, a, b), n = out[0].length, L = loudness(out);   let gain = Number.isFinite(L) ? 10 ** (Math.max(-DROP, Math.min(LIFT, (TARGET - L) * 0.8)) / 20) : 1;
  const fi = Math.min(n / 2, FADE_IN * RATE) | 0, fo = Math.min(n / 2, FADE_OUT * RATE) | 0;
  for (const c of out) {
    for (let i = 0; i < n; i++) { let v = c[i] * gain, m = Math.abs(v); if (m > 0.6) v = Math.sign(v) * (0.6 + (CEILING - 0.6) * Math.tanh((m - 0.6) / (CEILING - 0.6))); c[i] = v; }  // soft ceiling
    for (let i = 0; i < fi; i++) c[i] *= Math.sin(i / fi * Math.PI / 2); for (let i = 0; i < fo; i++) c[n - 1 - i] *= Math.sin(i / fo * Math.PI / 2);
  }
  return { out, loud: L, gain };
}

// The whole soundtrack is made first and listened back to. Some browsers' sound
// encoders turn certain passages into a burst hundreds of times too loud (found
// in testing; it happens every time for the same sound, at any quality). Nobody
// should meet that with headphones on, so the damaged instant, a few hundredths
// of a second, is swapped for silence.
const TOO_LOUD = 1.05;
async function encode(feed) {
  const out = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() }), as = new AudioSampleSource({ codec: 'aac', bitrate: 160000 }); out.addAudioTrack(as); await out.start();
  let at = 0; const put = async (l, r) => { const n = l.length; for (let q = 0; q < n; q += RATE) { const k = Math.min(RATE, n - q), d = new Float32Array(2 * k); d.set(l.subarray(q, q + k), 0); d.set(r.subarray(q, q + k), k); const s = new AudioSample({ data: d, format: 'f32-planar', numberOfChannels: 2, sampleRate: RATE, timestamp: (at + q) / RATE }); await as.add(s); s.close(); } at += n; };
  if (await feed(put) === false) { await out.cancel(); return null; }
  await out.finalize(); return new Input({ source: new BufferSource(out.target.buffer), formats: ALL_FORMATS }).getPrimaryAudioTrack();
}
export async function listenBack(track) {
  let peak = 0; const hurt = [];
  for await (const s of new AudioSampleSink(track).samples()) { const p = new Float32Array(s.numberOfFrames); let m = 0; for (let c = 0; c < s.numberOfChannels; c++) { s.copyTo(p, { planeIndex: c, format: 'f32-planar' }); for (const v of p) { const a = Math.abs(v); if (!(a <= m)) m = a; } } if (!(m <= TOO_LOUD)) hurt.push([s.timestamp, s.timestamp + s.duration]); if (!(m <= peak)) peak = m; s.close(); }
  return { peak, hurt };
}
export async function soundtrack(moments, { stop, progress }) {
  const info = [], track = await encode(async put => {
    for (const [i, m] of moments.entries()) {
      if (stop?.()) return false;
      const n = Math.round((m.b - m.a) * FPS) * RATE / FPS, input = new Input({ source: sourceOf(m.file), formats: ALL_FORMATS }); let snd;
      try { snd = await soundOf(input, m.a, m.a + n / RATE); } catch { snd = { out: [new Float32Array(n), new Float32Array(n)], loud: -Infinity, gain: 1 }; } finally { input.dispose(); }
      await put(...snd.out); info.push({ loud: snd.loud, gain: snd.gain }); progress?.((i + 1) / moments.length);
    }
  });
  if (!track) return null;
  const r = { track, info, patched: 0, ...await listenBack(track) }, quiet = r.hurt.length && await encode(put => put(new Float32Array(RATE), new Float32Array(RATE))), hush = quiet && await new EncodedPacketSink(quiet).getPacket(0.5);
  r.packets = (async function* () {
    for await (const p of new EncodedPacketSink(track).packets()) {
      const bad = r.hurt.some(([x, y]) => p.timestamp < y - 0.001 && p.timestamp > x - 0.0225);   // each packet also colours the one after it
      if (bad) r.patched++; yield bad ? hush.clone({ timestamp: p.timestamp, duration: p.duration }) : p;
    }
  })();
  return r;
}

// --- picture ---------------------------------------------------------------
const tiny = new OffscreenCanvas(64, 64), tctx = tiny.getContext('2d');
function paint(ctx, W, H, sample, turn, look) {
  const side = turn % 2, sw = side ? sample.displayHeight : sample.displayWidth, sh = side ? sample.displayWidth : sample.displayHeight;
  const fit = Math.min(W / sw, H / sh), fill = Math.max(W / sw, H / sh), near = fill / fit < 1.13, k = near ? fill : fit * look.zoom;
  const draw = (c, w, h, k, cx, cy) => { c.save(); c.translate(cx, cy); c.rotate(turn * Math.PI / 2); const dw = sample.displayWidth * k, dh = sample.displayHeight * k; sample.draw(c, -dw / 2, -dh / 2, dw, dh); c.restore(); };
  if (!near) {
    const s = Math.min(W, H) > 0 ? 64 / Math.max(W, H) : 1, tw = Math.max(2, Math.round(W * s)), th = Math.max(2, Math.round(H * s));
    if (tiny.width !== tw || tiny.height !== th) { tiny.width = tw; tiny.height = th; }
    draw(tctx, tw, th, fill * s * 1.15, tw / 2, th / 2);
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(tiny, 0, 0, W, H);
    ctx.fillStyle = 'rgba(20,14,18,.38)'; ctx.fillRect(0, 0, W, H);
  }
  draw(ctx, W, H, k, W / 2 + (near ? 0 : (0.5 - look.x) * sw * k), H / 2 + (near ? 0 : (0.5 - look.y) * sh * k));
}
function caption(ctx, W, H, text, sub, t) {
  const a = Math.min(1, t / 0.35, (2.8 - t) / 0.5); if (a <= 0) return;
  const u = Math.min(W, H) / 100; ctx.save(); ctx.globalAlpha = a; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
  const x = u * 6, y = H - u * (sub ? 13 : 9), g = ctx.createLinearGradient(0, H - u * 42, 0, H);
  g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.55)'); ctx.fillStyle = g; ctx.fillRect(0, H - u * 42, W, u * 42);
  ctx.fillStyle = '#fff'; ctx.font = `600 ${u * 8.2}px ui-rounded, "SF Pro Rounded", "Google Sans", system-ui, sans-serif`; ctx.fillText(text, x, y);
  if (sub) { ctx.globalAlpha = a * 0.85; ctx.font = `500 ${u * 4.4}px ui-rounded, system-ui, sans-serif`; ctx.fillText(sub, x, y + u * 6.4); }
  ctx.restore();
}

// Prefer the best size the phone can manage, stepping down if it must.
export async function pickSize(tall, best = 1080) {
  for (const s of [1080, 720]) {
    if (s > best) continue; const W = tall ? s : s * 16 / 9, H = tall ? s * 16 / 9 : s, bitrate = s === 1080 ? 11e6 : 6e6;
    if (await canEncodeVideo('avc', { width: W, height: H, bitrate })) return { W, H, bitrate, codec: 'avc' };
  }
  for (const s of [1080, 720]) { const W = tall ? s : s * 16 / 9, H = tall ? s * 16 / 9 : s; if (await canEncodeVideo('hevc', { width: W, height: H })) return { W, H, bitrate: 7e6, codec: 'hevc' }; }
  throw new Error('cannot-make-video');
}

// moments: [{ file, a, b, turn, title, sub }]   writable: { write(bytes, position) }
export async function film(moments, writable, { tall = true, best, progress, stop } = {}) {
  for (const [i, m] of moments.entries()) { if (stop?.()) return { error: 'stopped' }; await prepare(m, tall); progress?.(0.06 * (i + 1) / moments.length); }
  const sound = await soundtrack(moments, { stop, progress: x => progress?.(0.06 + 0.04 * x) }); if (!sound) return { error: 'stopped' };
  const packets = sound.packets, setup = { decoderConfig: await sound.track.getDecoderConfig() }; let next = (await packets.next()).value, told = false;
  const { W, H, bitrate, codec } = await pickSize(tall, best), canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext('2d', { alpha: false });
  const out = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(new WritableStream({ write(c) { writable.write(c.data, c.position); } }), { chunked: true, chunkSize: 4 << 20 }) });
  const vs = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2, latencyMode: 'quality' }), as = new EncodedAudioPacketSource('aac');
  out.addVideoTrack(vs, { frameRate: FPS }); out.addAudioTrack(as); out.setMetadataTags({ title: 'Kinfilm', creationTime: new Date() });
  await out.start();
  const total = moments.reduce((s, m) => s + m.b - m.a, 0); let T = 0, frame = 0; const marks = [], skipped = [], lens = [];
  try {
    for (const m of moments) {
      if (stop?.()) { await out.cancel(); return { error: 'stopped' }; }
      const input = new Input({ source: sourceOf(m.file), formats: ALL_FORMATS }), len = Math.round((m.b - m.a) * FPS), startFrame = frame; let shown = 0; lens.push(len / FPS);
      try {
        const v = await input.getPrimaryVideoTrack();
        const want = (function* () { for (let i = 0; i < len; i++) yield m.a + (i + 0.5) / FPS; })(); let i = 0, drawn = 0;
        for await (const s of new VideoSampleSink(v).samplesAtTimestamps(want)) {
          if (s) { paint(ctx, W, H, s, m.turn || 0, m.look ?? { zoom: 1, x: 0.5, y: 0.5 }); if (m.title) caption(ctx, W, H, m.title, m.sub, i / FPS); s.close(); drawn++; }
          await vs.add((startFrame + i) / FPS, 1 / FPS); shown = ++i;
          if (i % 15 === 0) { progress?.(0.1 + 0.9 * (T + i / FPS) / total); if (stop?.()) break; }
        }
        if (!drawn) throw new Error('no picture');
        frame += i;
        while (next && next.timestamp < frame / FPS) { await as.add(next, told ? undefined : setup); told = true; next = (await packets.next()).value; }
        marks.push({ at: startFrame / FPS, id: m.id, title: m.title, ...sound.info[moments.indexOf(m)] }); T += i / FPS;
      } catch (e) {
        if (stop?.()) throw e; console.warn('Could not show', m.id, e); skipped.push(m.id); const end = startFrame + len;   // hold the last picture so sound and picture stay together
        for (let f = Math.max(frame, startFrame + shown); f < end; f++) await vs.add(f / FPS, 1 / FPS); frame = end; T += len / FPS;
        while (next && next.timestamp < frame / FPS) { await as.add(next, told ? undefined : setup); told = true; next = (await packets.next()).value; }
      } finally { input.dispose(); }
    }
    await out.finalize(); return { W, H, codec, seconds: frame / FPS, marks, skipped, lens, patched: sound.patched };
  } catch (e) { await out.cancel().catch(() => {}); throw e; }
}
