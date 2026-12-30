// Watch and listen to one video, and boil it down to a few numbers per half
// second. Nothing here decides anything; planner.js does that.
import { ALL_FORMATS, AudioSampleSink, BlobSource, CanvasSink, EncodedPacketSink, Input, UrlSource } from './vendor/mediabunny.mjs';
import { dateFromName } from './dates.js';
import { likely } from './planner.js';
import { eyeAngle, findFaces, happiness, hear, load, portrait } from './sense.js';

export const RECORD_VERSION = 1, STEP = 0.5;
const LOOK = 640;                              // frames are read at this size
const SOUND_KINDS = ['kid', 'laugh', 'cry', 'talk', 'sing', 'quiet'];

// A file the person picked, or (when testing) one served by this same computer.
export const sourceOf = f => f instanceof Blob ? new BlobSource(f) : new UrlSource(f.url);
const r2 = list => Array.from(list, v => Math.round(v * 100) / 100);

async function whenFilmed(input, file, dur) {
  const named = dateFromName(file.name);
  if (named?.exact) return named.t;
  const tags = await input.getMetadataTags().catch(() => ({}));
  const apple = tags.raw && Object.entries(tags.raw).find(([k]) => /creationdate/i.test(k))?.[1];
  const t = apple && typeof apple === 'string' ? Date.parse(apple.replace(/([+-]\d\d)(\d\d)$/, '$1:$2')) : NaN;
  if (t > 9e11) return t;                      // iPhone: start of filming, with time zone
  const made = tags.creationTime ?? tags.date;
  if (made && +made > 9e11) return +made - dur * 1000;   // others stamp the end
  return named?.t ?? file.lastModified;
}

// The whole soundtrack as mono 16 kHz, or null if stopped.
async function listen(track, stop) {
  const rate = await track.getSampleRate(), step = rate / 16000, chunks = [];
  let total = 0, carry = 0, sum = 0, count = 0, first = null;
  for await (const s of new AudioSampleSink(track).samples()) {
    if (stop?.()) { s.close(); return null; }
    if (first === null) first = Math.max(0, s.timestamp);
    const n = s.numberOfFrames, channels = Math.min(2, s.numberOfChannels), mono = new Float32Array(n), plane = new Float32Array(n);
    for (let c = 0; c < channels; c++) {
      s.copyTo(plane, { planeIndex: c, format: 'f32-planar' });
      for (let i = 0; i < n; i++) mono[i] += plane[i] / channels;
    }
    s.close();
    const out = new Float32Array(Math.ceil(n / step) + 1);
    let o = 0;
    for (let i = 0; i < n; i++) {               // average each group of samples into one
      sum += mono[i]; count++; carry++;
      if (carry >= step) { out[o++] = sum / count; sum = count = 0; carry -= step; }
    }
    chunks.push(out.subarray(0, o));
    total += o;
  }
  const lead = Math.round((first ?? 0) * 16000), pcm = new Float32Array(total + lead);   // silence before a late start
  let at = lead;
  for (const c of chunks) { pcm.set(c, at); at += c.length; }
  return pcm;
}

// About one frame a second, preferring key frames: a phone can open those
// directly instead of decoding everything in between.
async function lookTimes(track, dur) {
  const sink = new EncodedPacketSink(track), times = [];
  let p = await sink.getFirstKeyPacket({ metadataOnly: true }), last = -9;
  while (p) {
    while (p.timestamp - last > 2.6 && last >= 0) times.push(last += 1.3);   // fill long gaps between key frames
    if (p.timestamp - last >= 0.85) times.push(last = p.timestamp);
    p = await sink.getNextKeyPacket(p, { metadataOnly: true });
  }
  while (dur - last > 2.6) times.push(last += 1.3);
  return times;
}

// Which way up the faces are, from all four ways: how sure each way is, with a slight lean to "as filmed".
async function bestTurn(canvas) {
  const found = [], sure = [];
  for (let k = 0; k < 4; k++) {
    found.push(await findFaces(canvas, k));
    const f = found[k][0];
    sure.push(f ? f.score * Math.max(0, Math.cos(eyeAngle(f))) : 0);
  }
  const lean = sure.slice();
  lean[0] += 0.05;
  const turn = lean.indexOf(Math.max(...lean));
  return { turn, sure, faces: found[turn] };
}

async function picture(video, W, H, size, t) {
  const k = size / Math.max(W, H);
  return new CanvasSink(video, { width: Math.round(W * k), height: Math.round(H * k), fit: 'fill' }).getCanvas(t);
}
const jpeg = canvas => canvas.convertToBlob?.({ type: 'image/jpeg', quality: 0.8 }) ?? new Promise(ok => canvas.toBlob(ok, 'image/jpeg', 0.8));

// peek(blob): asks for a quick picture before the real work starts, so there is something to look at.
export async function measure(file, { stop, progress, peek } = {}) {
  await load();
  const input = new Input({ source: sourceOf(file), formats: ALL_FORMATS });
  try {
    const video = await input.getPrimaryVideoTrack();
    if (!video) return { error: 'no-video' };
    if (!await video.canDecode()) return { error: 'cannot-play' };
    const dur = await video.computeDuration({ metadataOnly: true }), W = await video.getDisplayWidth(), H = await video.getDisplayHeight();
    if (peek) {
      try {
        const shot = await picture(video, W, H, Math.min(Math.max(W, H), 480), await video.getFirstTimestamp()), blob = shot && await jpeg(shot.canvas);
        if (blob) peek(blob);
      } catch {}
    }

    let sound = null;
    for (const track of await input.getAudioTracks()) {
      if (!await track.canDecode()) continue;
      const pcm = await listen(track, stop);
      if (!pcm) return { error: 'stopped' };
      sound = await hear(pcm);
      break;
    }

    // Faces, about once a second. Every third look also checks which way up they are.
    const times = await lookTimes(video, dur), scale = Math.min(1, LOOK / Math.max(W, H));
    const sink = new CanvasSink(video, { width: Math.round(W * scale), height: Math.round(H * scale), fit: 'fill', poolSize: 2 });
    const seen = [], turns = [0, 0, 0, 0];
    let turn = 0, i = 0;
    for await (const shot of sink.canvasesAtTimestamps(times)) {
      if (stop?.()) return { error: 'stopped' };
      if (!shot) { i++; continue; }
      const canvas = shot.canvas;
      let faces = null;
      if (i % 3 === 0) {
        const best = await bestTurn(canvas);
        best.sure.forEach((v, k) => turns[k] += v);
        ({ turn, faces } = best);
      }
      faces ??= await findFaces(canvas, turn);
      const top = faces[0];
      seen.push({ t: times[i], n: faces.length, area: top ? top.w * top.h / 102400 : 0, score: top?.score ?? 0, happy: 0, faces: faces.slice(0, 2).map(f => portrait(canvas, turn, f)) });
      i++;
      progress?.(0.9 * i / times.length);
    }

    // Spread what was seen over the half seconds.
    const n = Math.max(1, Math.floor(dur / STEP));
    const spread = value => {
      const out = [];
      for (let s = 0, j = 0; s < n; s++) {
        const t = (s + 0.5) * STEP;
        while (j + 1 < seen.length && Math.abs(seen[j + 1].t - t) <= Math.abs(seen[j].t - t)) j++;
        out.push(seen[j] ? value(seen[j]) : 0);
      }
      return out;
    };
    const fit = list => { const out = new Float32Array(n); for (let s = 0; s < n; s++) out[s] = list ? list[Math.min(s, list.length - 1)] : 0; return out; };
    const rec = {
      v: RECORD_VERSION, name: file.name, size: file.size, t: await whenFilmed(input, file, dur), dur, w: W, h: H,
      turns: r2(turns), looks: seen.length, hasSound: !!sound, thumbAt: 0,
      face: spread(v => v.n), size_: r2(spread(v => Math.sqrt(v.area))), happy: [],
    };
    for (const k of SOUND_KINDS) rec[k] = r2(sound ? fit(sound[k]) : new Float32Array(n).fill(k === 'quiet' ? 1 : 0));
    rec.db = Array.from(sound ? fit(sound.db) : new Float32Array(n).fill(-120), v => Math.round(v * 10) / 10);

    // Smiles are only read in the stretches most likely to be used, and the
    // clip's picture comes from there too.
    const parts = likely(rec), inside = v => parts.some(m => v.t >= m.a - 0.6 && v.t <= m.b + 0.6);
    for (const v of seen) if (inside(v)) for (const px of v.faces) v.happy = Math.max(v.happy, await happiness(px));
    rec.happy = r2(spread(v => v.happy));
    const pretty = v => Math.sqrt(v.area) + 0.5 * v.happy + 0.3 * v.score, from = seen.some(inside) ? seen.filter(inside) : seen;
    const best = from.reduce((a, v) => !a || pretty(v) > pretty(a) ? v : a, null);
    let thumb = null;
    if (best) {
      const shot = await picture(video, W, H, 360, best.t);
      if (shot) { rec.thumbAt = best.t; thumb = await jpeg(shot.canvas); }
    }
    progress?.(1);
    return { rec, thumb };
  } finally {
    input.dispose();
  }
}
