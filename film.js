// Turn a list of chosen moments into one video, on this device.
//
// Frames are drawn upright. Where a clip's shape differs from the movie's, it is
// enlarged as far as the faces in it allow, and the gap is filled with a soft blur
// of the same picture rather than black bars. Cuts slide to a gap between words.
// Loudness is evened out gently: quiet clips come up, but never so far that hiss
// does, and nothing is allowed to clip.
import {
  ALL_FORMATS, AudioSample, AudioSampleSink, AudioSampleSource, BufferSource, BufferTarget, CanvasSink, CanvasSource,
  EncodedAudioPacketSource, EncodedPacketSink, Input, Mp4OutputFormat, Output, StreamTarget, VideoSampleSink, canEncodeVideo,
} from './vendor/mediabunny.mjs';
import { sourceOf } from './measure.js';
import { focus } from './planner.js';
import { FACE, findFaces, load } from './sense.js';

const RATE = 48000, FPS = 30, FADE_IN = 0.08, FADE_OUT = 0.25;
const TARGET = -20, LIFT = 12, DROP = 12;   // loudness aimed for (LUFS), and the most a clip is lifted or lowered (dB)
const KNEE = 0.6, CEILING = 0.84;           // where the soft ceiling starts, and the loudest it lets through
const UPRIGHT = { zoom: 1, x: 0.5, y: 0.5 };

// --- sound -----------------------------------------------------------------
class Biquad {
  constructor(b0, b1, b2, a1, a2) { Object.assign(this, { b0, b1, b2, a1, a2, x1: 0, x2: 0, y1: 0, y2: 0 }); }
  run(x) {
    const y = this.b0 * x + this.b1 * this.x1 + this.b2 * this.x2 - this.a1 * this.y1 - this.a2 * this.y2;
    this.x2 = this.x1; this.x1 = x; this.y2 = this.y1; this.y1 = y;
    return y;
  }
}

// Perceived loudness, ITU-R BS.1770 with gating, for 48 kHz stereo.
export function loudness(channels) {
  const n = channels[0].length, hop = 4800, block = 19200, energy = new Float64Array(Math.ceil(n / hop));
  for (const x of channels) {
    const shelf = new Biquad(1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585);
    const highPass = new Biquad(1, -2, 1, -1.99004745483398, 0.99007225036621);
    for (let i = 0; i < n; i++) { const y = highPass.run(shelf.run(x[i])); energy[(i / hop) | 0] += y * y; }
  }
  const blocks = [];                         // 400 ms each, overlapping by three quarters
  for (let i = 0; i + 4 <= energy.length; i++) blocks.push((energy[i] + energy[i + 1] + energy[i + 2] + energy[i + 3]) / block);
  const lufs = v => -0.691 + 10 * Math.log10(v + 1e-12), mean = list => list.reduce((s, v) => s + v, 0) / (list.length || 1);
  let gated = blocks.filter(v => lufs(v) > -70);
  if (!gated.length) return -Infinity;
  const relative = lufs(mean(gated)) - 10;
  gated = gated.filter(v => lufs(v) > relative);
  return lufs(mean(gated));
}

// Both channels of the sound from `a` to `b` seconds, at 48 kHz.
async function raw(input, a, b) {
  const n = Math.round((b - a) * RATE), out = [new Float32Array(n), new Float32Array(n)];
  for (const track of await input.getAudioTracks()) {
    if (!await track.canDecode()) continue;
    for await (const s of new AudioSampleSink(track).samples(a, b)) {
      const step = s.sampleRate / RATE, frames = s.numberOfFrames, offset = (s.timestamp - a) * RATE;
      const first = Math.max(0, Math.ceil(offset)), end = Math.min(n, Math.ceil(offset + frames / step)), plane = new Float32Array(frames);
      for (let c = 0; c < 2; c++) {
        s.copyTo(plane, { planeIndex: Math.min(c, s.numberOfChannels - 1), format: 'f32-planar' });
        for (let i = first; i < end; i++) {
          const x = (i - offset) * step, j = Math.max(0, Math.min(frames - 1, x | 0)), f = x - j;
          out[c][i] = plane[j] + (plane[Math.min(frames - 1, j + 1)] - plane[j]) * f;
        }
      }
      s.close();
    }
    break;
  }
  return out;
}

// The quietest spot within `reach` seconds of `at` (both in seconds, into `x`).
export function quietSpot(x, rate, at, reach = 0.5) {
  const hop = Math.round(rate * 0.02), n = Math.floor(x.length / hop), level = new Float64Array(n);
  let last = 0;
  for (let i = 0; i < n; i++) {
    let sum = 0;
    for (let j = i * hop; j < (i + 1) * hop; j++) { const d = x[j] - 0.95 * last; last = x[j]; sum += d * d; }
    level[i] = 10 * Math.log10(sum / hop + 1e-9);
  }
  let best = at, lowest = Infinity;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) * hop / rate, far = Math.abs(t - at);
    if (far > reach) continue;
    let sum = 0, count = 0;
    for (let j = Math.max(0, i - 4); j <= Math.min(n - 1, i + 4); j++) { sum += level[j]; count++; }
    const v = sum / count + 5 * far;
    if (v < lowest - 1e-9) { lowest = v; best = t; }
  }
  return best;
}

// Settles where each moment starts and ends, and how its picture is framed.
export async function prepare(m, tall) {
  const input = new Input({ source: sourceOf(m.file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack(), dur = await video.computeDuration({ metadataOnly: true });
    const quietNear = async t => {
      const from = Math.max(0, t - 0.6), [left] = await raw(input, from, Math.min(dur, t + 0.6));
      return from + quietSpot(left, RATE, t - from);
    };
    let { a, b } = m;
    if (a > 0.1) a = await quietNear(a);
    if (b < dur - 0.3) b = await quietNear(b);
    if (b - a > 1) { m.a = a; m.b = b; }
    m.look = await framing(video, m, tall);
  } catch (e) {
    console.warn('Using the plain cut for', m.id, e);
  } finally {
    input.dispose();
  }
  return m;
}

// How to frame a moment whose shape differs from the movie's, from the faces in six of its frames.
async function framing(video, m, tall) {
  const turn = m.turn || 0, side = turn % 2, dw = await video.getDisplayWidth(), dh = await video.getDisplayHeight();
  const sw = side ? dh : dw, sh = side ? dw : dh, W = tall ? 1080 : 1920, H = tall ? 1920 : 1080;
  if ((sw > sh) === (W > H)) return UPRIGHT;
  await load();
  // where the upright picture sits in the square the face finder looks at
  const read = 640 / Math.max(dw, dh), k = FACE / Math.max(dw, dh), uw = sw * k, uh = sh * k, ox = (FACE - uw) / 2, oy = (FACE - uh) / 2;
  const sink = new CanvasSink(video, { width: Math.round(dw * read), height: Math.round(dh * read), fit: 'fill' }), found = [];
  for (let i = 0; i < 6; i++) {
    const shot = await sink.getCanvas(m.a + (m.b - m.a) * (i + 0.5) / 6);
    if (!shot) continue;
    for (const f of await findFaces(shot.canvas, (4 - turn) % 4)) found.push({ x: (f.x - ox) / uw, y: (f.y - oy) / uh, w: f.w / uw, h: f.h / uh });
  }
  return focus(found, sw, sh, W, H);
}

const soft = v => {                         // a gentle ceiling instead of a hard clip
  const m = Math.abs(v);
  return m <= KNEE ? v : Math.sign(v) * (KNEE + (CEILING - KNEE) * Math.tanh((m - KNEE) / (CEILING - KNEE)));
};

// One moment's sound, evened out, with soft edges.
async function soundOf(input, a, b) {
  const out = await raw(input, a, b), n = out[0].length, loud = loudness(out);
  const gain = Number.isFinite(loud) ? 10 ** (Math.max(-DROP, Math.min(LIFT, (TARGET - loud) * 0.8)) / 20) : 1;
  const fadeIn = Math.min(n / 2, FADE_IN * RATE) | 0, fadeOut = Math.min(n / 2, FADE_OUT * RATE) | 0;
  for (const c of out) {
    for (let i = 0; i < n; i++) c[i] = soft(c[i] * gain);
    for (let i = 0; i < fadeIn; i++) c[i] *= Math.sin(i / fadeIn * Math.PI / 2);
    for (let i = 0; i < fadeOut; i++) c[n - 1 - i] *= Math.sin(i / fadeOut * Math.PI / 2);
  }
  return { out, loud, gain };
}

// The whole soundtrack is made first and listened back to. Some browsers' sound
// encoders turn certain passages into a burst hundreds of times too loud (found
// in testing; it happens every time for the same sound, at any quality). Nobody
// should meet that with headphones on, so the damaged instant, a few hundredths
// of a second, is swapped for silence.
const TOO_LOUD = 1.05;

// Encodes what `feed` puts in, and returns it as a track to read back.
async function encode(feed) {
  const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
  const source = new AudioSampleSource({ codec: 'aac', bitrate: 160000 });
  output.addAudioTrack(source);
  await output.start();
  let at = 0;
  const put = async (left, right) => {
    const n = left.length;
    for (let q = 0; q < n; q += RATE) {          // a second at a time
      const k = Math.min(RATE, n - q), data = new Float32Array(2 * k);
      data.set(left.subarray(q, q + k), 0);
      data.set(right.subarray(q, q + k), k);
      const sample = new AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: RATE, timestamp: (at + q) / RATE });
      await source.add(sample);
      sample.close();
    }
    at += n;
  };
  if (await feed(put) === false) { await output.cancel(); return null; }
  await output.finalize();
  return new Input({ source: new BufferSource(output.target.buffer), formats: ALL_FORMATS }).getPrimaryAudioTrack();
}

export async function listenBack(track) {
  let peak = 0;
  const hurt = [];
  for await (const s of new AudioSampleSink(track).samples()) {
    const plane = new Float32Array(s.numberOfFrames);
    let most = 0;
    for (let c = 0; c < s.numberOfChannels; c++) {
      s.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
      for (const v of plane) { const a = Math.abs(v); if (!(a <= most)) most = a; }   // written so that NaN counts as too loud
    }
    if (!(most <= TOO_LOUD)) hurt.push([s.timestamp, s.timestamp + s.duration]);
    if (!(most <= peak)) peak = most;
    s.close();
  }
  return { peak, hurt };
}

export async function soundtrack(moments, { stop, progress }) {
  const info = [];
  const track = await encode(async put => {
    for (const [i, m] of moments.entries()) {
      if (stop?.()) return false;
      const n = Math.round((m.b - m.a) * FPS) * RATE / FPS;   // exactly as long as its frames
      const input = new Input({ source: sourceOf(m.file), formats: ALL_FORMATS });
      let sound;
      try {
        sound = await soundOf(input, m.a, m.a + n / RATE);
      } catch {
        sound = { out: [new Float32Array(n), new Float32Array(n)], loud: -Infinity, gain: 1 };
      } finally {
        input.dispose();
      }
      await put(...sound.out);
      info.push({ loud: sound.loud, gain: sound.gain });
      progress?.((i + 1) / moments.length);
    }
  });
  if (!track) return null;
  const result = { track, info, patched: 0, ...await listenBack(track) };
  const silence = result.hurt.length && await encode(put => put(new Float32Array(RATE), new Float32Array(RATE)));
  const hush = silence && await new EncodedPacketSink(silence).getPacket(0.5);
  result.packets = (async function* () {
    for await (const p of new EncodedPacketSink(track).packets()) {
      const bad = result.hurt.some(([x, y]) => p.timestamp < y - 0.001 && p.timestamp > x - 0.0225);   // each packet also colours the one after it
      if (bad) result.patched++;
      yield bad ? hush.clone({ timestamp: p.timestamp, duration: p.duration }) : p;
    }
  })();
  return result;
}

// --- picture ---------------------------------------------------------------
const tiny = new OffscreenCanvas(64, 64), tinyCtx = tiny.getContext('2d');

// Draws one frame upright into the movie's picture, with a soft blur behind it where it doesn't fill the shape.
function paint(ctx, W, H, sample, turn, look) {
  const side = turn % 2, sw = side ? sample.displayHeight : sample.displayWidth, sh = side ? sample.displayWidth : sample.displayHeight;
  const fit = Math.min(W / sw, H / sh), fill = Math.max(W / sw, H / sh), near = fill / fit < 1.13, scale = near ? fill : fit * look.zoom;
  const draw = (c, k, cx, cy) => {
    c.save();
    c.translate(cx, cy);
    c.rotate(turn * Math.PI / 2);
    const dw = sample.displayWidth * k, dh = sample.displayHeight * k;
    sample.draw(c, -dw / 2, -dh / 2, dw, dh);
    c.restore();
  };
  if (!near) {                               // the blurred background: drawn tiny, then stretched
    const s = 64 / Math.max(W, H), tw = Math.max(2, Math.round(W * s)), th = Math.max(2, Math.round(H * s));
    if (tiny.width !== tw || tiny.height !== th) { tiny.width = tw; tiny.height = th; }
    draw(tinyCtx, fill * s * 1.15, tw / 2, th / 2);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(tiny, 0, 0, W, H);
    ctx.fillStyle = 'rgba(20,14,18,.38)';
    ctx.fillRect(0, 0, W, H);
  }
  const cx = W / 2 + (near ? 0 : (0.5 - look.x) * sw * scale), cy = H / 2 + (near ? 0 : (0.5 - look.y) * sh * scale);
  draw(ctx, scale, cx, cy);
}

// The month (and age) that fades in and out over the first moment of a chapter. `t`: seconds into it.
function caption(ctx, W, H, text, sub, t) {
  const alpha = Math.min(1, t / 0.35, (2.8 - t) / 0.5);
  if (alpha <= 0) return;
  const u = Math.min(W, H) / 100, x = u * 6, y = H - u * (sub ? 13 : 9);
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  const shade = ctx.createLinearGradient(0, H - u * 42, 0, H);
  shade.addColorStop(0, 'rgba(0,0,0,0)');
  shade.addColorStop(1, 'rgba(0,0,0,.55)');
  ctx.fillStyle = shade;
  ctx.fillRect(0, H - u * 42, W, u * 42);
  ctx.fillStyle = '#fff';
  ctx.font = `600 ${u * 8.2}px ui-rounded, "SF Pro Rounded", "Google Sans", system-ui, sans-serif`;
  ctx.fillText(text, x, y);
  if (sub) {
    ctx.globalAlpha = alpha * 0.85;
    ctx.font = `500 ${u * 4.4}px ui-rounded, system-ui, sans-serif`;
    ctx.fillText(sub, x, y + u * 6.4);
  }
  ctx.restore();
}

// Prefer the best size the phone can manage, stepping down if it must.
export async function pickSize(tall, best = 1080) {
  const shape = s => (tall ? { W: s, H: s * 16 / 9 } : { W: s * 16 / 9, H: s });
  for (const s of [1080, 720]) {
    if (s > best) continue;
    const { W, H } = shape(s), bitrate = s === 1080 ? 11e6 : 6e6;
    if (await canEncodeVideo('avc', { width: W, height: H, bitrate })) return { W, H, bitrate, codec: 'avc' };
  }
  for (const s of [1080, 720]) {
    const { W, H } = shape(s);
    if (await canEncodeVideo('hevc', { width: W, height: H })) return { W, H, bitrate: 7e6, codec: 'hevc' };
  }
  throw new Error('cannot-make-video');
}

// A file kept in memory, for when there is no private folder to write to (a
// Private tab, say). Writes arrive in order apart from the odd correction to an
// earlier part, which is made in place, so no second copy is ever needed.
export class MemoryFile {
  #pieces = [];
  #end = 0;
  write(data, at) {
    if (at > this.#end) { this.#pieces.push({ at: this.#end, data: new Uint8Array(at - this.#end) }); this.#end = at; }
    if (at === this.#end) {                  // the usual case: more on the end
      this.#pieces.push({ at, data: data.slice() });
      this.#end += data.length;
      return;
    }
    for (const p of this.#pieces) {          // a correction: overwrite what is there
      const from = Math.max(at, p.at), to = Math.min(at + data.length, p.at + p.data.length);
      if (from < to) p.data.set(data.subarray(from - at, to - at), from - p.at);
    }
    if (at + data.length > this.#end) this.write(data.subarray(this.#end - at), this.#end);
  }
  blob(type = 'video/mp4') {
    const blob = new Blob(this.#pieces.map(p => p.data), { type });
    this.#pieces = [];
    return blob;
  }
}

// moments: [{ file, a, b, turn, title, sub }]   writable: { write(bytes, position) }
export async function film(moments, writable, { tall = true, best, progress, stop } = {}) {
  for (const [i, m] of moments.entries()) {
    if (stop?.()) return { error: 'stopped' };
    await prepare(m, tall);
    progress?.(0.06 * (i + 1) / moments.length);
  }
  const sound = await soundtrack(moments, { stop, progress: x => progress?.(0.06 + 0.04 * x) });
  if (!sound) return { error: 'stopped' };

  const { W, H, bitrate, codec } = await pickSize(tall, best), canvas = new OffscreenCanvas(W, H), ctx = canvas.getContext('2d', { alpha: false });
  const target = new StreamTarget(new WritableStream({ write(c) { writable.write(c.data, c.position); } }), { chunked: true, chunkSize: 4 << 20 });
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target });
  const video = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: 2, latencyMode: 'quality' }), audio = new EncodedAudioPacketSource('aac');
  output.addVideoTrack(video, { frameRate: FPS });
  output.addAudioTrack(audio);
  output.setMetadataTags({ title: 'Kinfilm', creationTime: new Date() });
  await output.start();

  const audioSetup = { decoderConfig: await sound.track.getDecoderConfig() };
  let next = (await sound.packets.next()).value, described = false;
  const soundUntil = async t => {             // the sound that goes with the frames so far
    while (next && next.timestamp < t) {
      await audio.add(next, described ? undefined : audioSetup);
      described = true;
      next = (await sound.packets.next()).value;
    }
  };

  const total = moments.reduce((s, m) => s + m.b - m.a, 0), marks = [], skipped = [], lens = [];
  let done = 0, frame = 0;                    // seconds of the moments so far, and frames written
  try {
    for (const [index, m] of moments.entries()) {
      if (stop?.()) { await output.cancel(); return { error: 'stopped' }; }
      const input = new Input({ source: sourceOf(m.file), formats: ALL_FORMATS }), len = Math.round((m.b - m.a) * FPS), first = frame;
      let shown = 0;
      lens.push(len / FPS);
      try {
        const track = await input.getPrimaryVideoTrack();
        const times = (function* () { for (let i = 0; i < len; i++) yield m.a + (i + 0.5) / FPS; })();
        let drawn = 0;
        for await (const sample of new VideoSampleSink(track).samplesAtTimestamps(times)) {
          if (sample) {
            paint(ctx, W, H, sample, m.turn || 0, m.look ?? UPRIGHT);
            if (m.title) caption(ctx, W, H, m.title, m.sub, shown / FPS);
            sample.close();
            drawn++;
          }
          await video.add((first + shown) / FPS, 1 / FPS);
          shown++;
          if (shown % 15 === 0) {
            progress?.(0.1 + 0.9 * (done + shown / FPS) / total);
            if (stop?.()) break;
          }
        }
        if (!drawn) throw new Error('no picture');
        frame += shown;
        await soundUntil(frame / FPS);
        marks.push({ at: first / FPS, id: m.id, title: m.title, ...sound.info[index] });
        done += shown / FPS;
      } catch (e) {
        if (stop?.()) throw e;
        console.warn('Could not show', m.id, e);
        skipped.push(m.id);
        const end = first + len;               // hold the last picture so sound and picture stay together
        for (let f = Math.max(frame, first + shown); f < end; f++) await video.add(f / FPS, 1 / FPS);
        frame = end;
        done += len / FPS;
        await soundUntil(frame / FPS);
      } finally {
        input.dispose();
      }
    }
    await output.finalize();
    return { W, H, codec, seconds: frame / FPS, marks, skipped, lens, patched: sound.patched };
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
}
