// Decides what goes in the movie. Pure functions: records in, plan out. No
// screen, files or phone features, so every version of the app chooses alike.
//
// What counts as a good moment was learned from clips a parent trimmed by hand
// (research/evalpick.py): a visible face, bigger is better; a child's voice or
// laughter; not silence. Movement turned out to predict nothing.
export const STEP = 0.5, SCENE_GAP = 120;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), root = v => Math.sqrt(clamp(v, 0, 1));

export function worth(rec) {
  const n = rec.face.length, s = new Float64Array(n);
  for (let i = 0; i < n; i++) s[i] = (rec.face[i] > 0 ? 1 : 0) + rec.size_[i] + root(rec.kid[i]) + root(rec.laugh[i]) - rec.quiet[i];
  return s.map((v, i) => (s[Math.max(0, i - 1)] + v + s[Math.min(n - 1, i + 1)]) / 3);
}

// How good each half-second mark is for a cut, 0 to 1: high where nobody is
// talking, or where the talking pauses. The clip's own ends count as good.
export function pauses(rec) {
  const n = rec.db.length, loud = [...rec.db].sort((a, b) => a - b)[Math.floor(n * 0.8)] ?? -30, out = new Float64Array(n + 1).fill(1);
  const voice = i => Math.max(...['talk', 'kid', 'laugh', 'sing', 'cry'].map(k => rec[k]?.[i] ?? 0));
  for (let i = 1; i < n; i++) if (Math.max(voice(i - 1), voice(i)) >= 0.15) out[i] = clamp((loud - Math.min(rec.db[i - 1], rec.db[i])) / 14, 0, 1);
  return out;
}

// Best stretches of about `len` seconds, up to `count` that don't sit close
// together. Each may run up to `most` seconds so that it starts and ends where
// the talking pauses, instead of stopping halfway through a sentence.
export function moments(rec, len, count = 1, most = len * 1.7) {
  const s = worth(rec), n = s.length, w = Math.min(n, Math.max(1, Math.round(len / STEP))), W = Math.max(w, Math.round(most / STEP)), c = [0], p = pauses(rec);
  for (const v of s) c.push(c.at(-1) + v);
  const found = [], ok = (i) => found.every(f => i + w + 8 <= f.i || i >= f.j + 8);
  while (found.length < count) {
    let best = null;
    for (let i = 0; i + w <= n; i++) if (ok(i)) { const v = (c[i + w] - c[i]) / w; if (!best || v > best.v + 1e-9) best = { i, v }; }
    if (!best || (found.length && best.v < found[0].v * 0.85)) break;
    let top = -Infinity; const { i, v } = best;
    for (let a = Math.max(0, i - 6); a <= Math.min(n - 1, i + 3); a++) for (let b = Math.max(a + 1, i + w - 3); b <= Math.min(n, i + w + 12, a + W); b++) {
      if (found.some(f => a < f.j + 8 && b + 8 > f.i)) continue;
      const q = p[a] + 1.3 * p[b] - 0.035 * Math.abs(b - a - w) + 0.6 * Math.min(0, (c[b] - c[a]) / (b - a) - v); if (q > top) { top = q; best.a = a; best.b = b; }
    }
    best.i = best.a ?? i; best.j = best.b ?? i + w; found.push(best);
  }
  return found.map(({ i, j, v }) => ({ a: i * STEP, b: j >= n ? Math.max(i * STEP + 0.1, rec.dur - 0.05) : j * STEP, score: v }));
}

const share = (a, f) => a.reduce((s, v) => s + (f(v) ? 1 : 0), 0) / (a.length || 1), top = a => a.reduce((m, v) => Math.max(m, v), 0);
// One number for "would the family want to see this clip?"
export function charm(rec) {
  const m = moments(rec, Math.min(6, rec.dur))[0]; if (!m) return -1;
  const i = Math.floor(m.a / STEP), j = Math.max(i + 1, Math.floor(m.b / STEP)), cut = k => rec[k].slice(i, j);
  return m.score - 0.5 * root(top(cut('kid'))) + 0.8 * root(top(cut('laugh'))) + 0.6 * top(cut('happy')) + 0.5 * share(rec.face, v => v > 0) - 0.5 * root(top(cut('cry')) - 0.3);
}
// Clips filmed looking straight down often come out sideways, because the phone
// can't tell which way is up. Faces can. Only acts when they clearly agree:
// on the test library this fixed 6 of 10 and touched 1 of the other 519.
// Returns quarter turns clockwise.
export function straighten(rec) {
  const q = rec.turns ?? [0, 0, 0, 0], k = q.indexOf(Math.max(...q));
  return k % 2 && q[k] >= 0.55 * Math.ceil(rec.looks / 3) && q[k] >= 1.5 * q[0] ? 4 - k : 0;
}
// Nobody in it: no face to speak of and no child to be heard.
export const nobody = rec => share(rec.face, v => v > 0) < 0.08 && top(rec.kid) < 0.2 && top(rec.laugh) < 0.2;

// "clip~2.mp4" (Android) and "IMG_E1234" (iPhone) are somebody's own edit.
export function family(name) {
  const stem = name.replace(/\.[^.]+$/, ''), a = /^(.+?)(?:\.\w{3})?~(\d+)$/.exec(stem), b = /^IMG_E(\d+)$/i.exec(stem);
  return a ? { stem: a[1], edit: +a[2] } : b ? { stem: 'IMG_' + b[1], edit: 1 } : { stem, edit: 0 };
}

// Marks each clip with why it is left out, if it is. `out` and `keep` are the
// person's own choices and always win.
export function sort(recs, { out = new Set(), keep = new Set(), gap = SCENE_GAP } = {}) {
  const why = new Map(), alive = r => !why.has(r.id), say = (r, w) => { if (!keep.has(r.id)) why.set(r.id, w); };
  for (const r of recs) if (out.has(r.id)) why.set(r.id, 'you'); else if (r.dur < 1.5) say(r, 'short');
  const fam = new Map(); for (const r of recs) { const f = family(r.name); r.edit = f.edit; if (!fam.has(f.stem)) fam.set(f.stem, []); fam.get(f.stem).push(r); }
  for (const g of fam.values()) { const e = g.filter(r => r.edit && alive(r)).sort((a, b) => b.edit - a.edit); if (e.length) for (const r of g) if (r !== e[0] && alive(r)) say(r, 'edited'); }
  for (const r of recs) if (alive(r) && !r.edit && nobody(r)) say(r, 'nobody');
  const line = recs.filter(r => alive(r) && !r.edit).sort((a, b) => a.t - b.t); let scene = [];
  const close = () => { if (scene.length > 1) { const best = scene.reduce((a, b) => charm(b) > charm(a) ? b : a); for (const r of scene) if (r !== best) say(r, 'retake'); } scene = []; };
  for (const r of line) { const p = scene.at(-1); if (p && (r.t - p.t) / 1000 - p.dur > gap) close(); scene.push(r); } close();
  return why;
}

const dayOf = t => { const d = new Date(t); return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate(); }, monthOf = t => Math.floor(dayOf(t) / 100);
// Clips a parent trimmed by hand kept about 11 seconds each (the middle half, 7
// to 18), so moments are as close to that as the movie's length allows.
export const momentLength = seconds => !seconds ? 11 : seconds <= 75 ? 5 : seconds <= 200 ? 7 : seconds <= 700 ? 9 : 11;

export function ageText(birth, t) {
  if (!birth) return ''; const b = new Date(birth), d = new Date(t); if (d < b) return '';
  let m = (d.getFullYear() - b.getFullYear()) * 12 + d.getMonth() - b.getMonth() - (d.getDate() < b.getDate() ? 1 : 0);
  if (m < 1) { const w = Math.floor((d - b) / 6048e5); return w < 1 ? 'brand new' : `${w} week${w > 1 ? 's' : ''} old`; }
  if (m < 24) return `${m} month${m > 1 ? 's' : ''} old`; return `${Math.floor(m / 12)} years old`;
}

// A sideways-shaped clip in an upright movie (or the other way round) would fill
// only a third of the screen. This enlarges it towards a square, but never so far
// that a face is cut off. `faces`: [{ x, y, w, h }] as fractions of the upright
// picture, from a few frames. Returns the zoom and which point to centre on.
export function focus(faces, sw, sh, W, H) {
  const wide = sw / sh, whole = { zoom: 1, x: 0.5, y: 0.5 }; if ((wide > 1) === (W > H) || Math.abs(wide - 1) < 0.05) return whole;
  const most = Math.min(Math.max(wide, 1 / wide), Math.max(W / sw, H / sh) / Math.min(W / sw, H / sh)), k = wide > 1 ? 'x' : 'y', len = wide > 1 ? 'w' : 'h', big = top(faces.map(f => f.w * f.h));
  const seen = faces.filter(f => f.w * f.h >= 0.2 * big); if (!seen.length) return { ...whole, zoom: Math.min(most, 4 / 3) };   // nobody found: trim only a little
  const lo = Math.max(0, Math.min(...seen.map(f => f[k] - 0.5 * f[len]))), hi = Math.min(1, Math.max(...seen.map(f => f[k] + 1.5 * f[len])));
  const zoom = clamp(1 / Math.max(0.01, hi - lo), 1, most), half = 0.5 / zoom; return { ...whole, zoom, [k]: clamp((lo + hi) / 2, half, 1 - half) };
}

// The lengths to offer, in seconds, when everything worth keeping lasts `full`
// seconds, and the `usual` one to start on. 0 is all of it, which is where a
// movie starts when there isn't enough to be choosy about.
export function lengths(full) {
  const set = full < 900 ? [60, 180, 600] : full < 2700 ? [180, 300, 600] : full < 7200 ? [300, 600, 1200] : [600, 1200, 1800], fits = set.filter(s => s < full * 0.92);
  return { fits, usual: fits.includes(set[1]) ? set[1] : 0 };
}

// Puts a title on the first moment of each chapter: a month, or a day in a short
// movie. `moments` are in order; `birth` and `name` add the child's age.
export function chapters(moments, { birth, name = '' } = {}) {
  const span = moments.length ? (moments.at(-1).t - moments[0].t) / 864e5 : 0; let last = null, age = null;
  for (const m of moments) {                    // a title whenever the chapter changes
    m.title = m.sub = ''; const d = new Date(m.t), key = span > 45 ? monthOf(m.t) : dayOf(m.t);
    if (key !== last) { last = key; m.title = d.toLocaleDateString(undefined, span > 45 ? { month: 'long', year: 'numeric' } : { month: 'long', day: 'numeric' }); const g = ageText(birth, m.t); m.sub = g && g !== age ? (name ? `${name}, ${g}` : g) : ''; age = g; }
  }
  return moments;
}

// Which clip's picture goes on the front: the best one no other movie is using.
// `used`: clips on other movies' covers. `now`: the cover it already has, kept if it can be.
export function cover(moments, used = new Set(), now = null) {
  const free = moments.filter(m => !used.has(m.id)), from = free.length ? free : moments;
  return from.find(m => m.id === now) ?? from.reduce((x, m) => m.value > x.value ? m : x);
}

// When there is little footage, a second take or a glimpse of someone is better
// than a very short movie. These come back, best first, until it is this long.
export const ENOUGH = 180;
const glimpse = rec => rec.face.some(v => v > 0) && (top(rec.kid) >= 0.05 || top(rec.size_) >= 0.09);

// seconds: how long the movie should be, or 0 for everything worth keeping.
// `extra` in the answer counts the clips that came back to fill it out.
export function plan(recs, { seconds = 0, out, keep, birth, name = '' } = {}) {
  const why = sort(recs, { out, keep }), pool = [], usable = recs.filter(r => !why.has(r.id)).length;
  const len = seconds ? Math.min(11, Math.max(momentLength(seconds), seconds / Math.max(1, usable))) : momentLength(0);   // few videos: let each run longer
  const add = r => {
    const whole = r.edit && r.dur <= len * 1.6, n = seconds ? 1 : 1 + (r.dur > 75 ? 1 : 0) + (r.dur > 180 ? 1 : 0), c = charm(r);
    const got = whole ? [{ a: 0, b: r.dur - 0.05, score: 9 }] : moments(r, len, n);
    got.forEach((m, i) => pool.push({ id: r.id, t: r.t, a: m.a, b: m.b, value: c + (r.edit ? 0.6 : 0) + (keep?.has(r.id) ? 50 : 0) - i * 0.3 })); return Math.min(r.dur, 11);   // how much it could fill
  };
  let have = 0, extra = 0; for (const r of recs) if (!why.has(r.id)) have += add(r);
  const back = recs.filter(r => why.get(r.id) === 'retake' || why.get(r.id) === 'nobody' && glimpse(r)).sort((x, y) => charm(y) - charm(x));
  for (const r of back) if (have < (seconds || ENOUGH) - len / 2) { why.delete(r.id); have += add(r); extra++; }
  let chosen = pool;
  if (seconds) {                               // best first, but share the days out
    chosen = []; const days = new Map(), months = new Map(), left = new Set(pool); let sum = 0;
    while (left.size && sum < seconds - len / 2) {
      let best = null, bv = -Infinity;
      for (const m of left) { const v = m.value - 0.7 * (days.get(dayOf(m.t)) ?? 0) - 0.12 * (months.get(monthOf(m.t)) ?? 0); if (v > bv) { bv = v; best = m; } }
      left.delete(best); chosen.push(best); sum += best.b - best.a; const d = dayOf(best.t), k = monthOf(best.t); days.set(d, (days.get(d) ?? 0) + 1); months.set(k, (months.get(k) ?? 0) + 1);
    }
  }
  chosen.sort((x, y) => x.t - y.t || x.a - y.a);
  chapters(chosen, { birth, name });
  return { moments: chosen, why, extra, seconds: chosen.reduce((s, m) => s + m.b - m.a, 0) };
}
