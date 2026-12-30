// Decides what goes in the movie. Pure functions: records in, plan out. No
// screen, files or phone features, so every version of the app chooses alike.
// A record never changes once it has been made, which lets a clip's score be
// worked out once and remembered.
//
// What counts as a good moment was learned from clips a parent trimmed by hand
// (research/evalpick.py): a visible face, bigger is better; a child's voice or
// laughter; not silence. Movement turned out to predict nothing.
export const STEP = 0.5, SCENE_GAP = 120;

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const root = v => Math.sqrt(clamp(v, 0, 1));
const top = list => list.reduce((most, v) => Math.max(most, v), 0);
const share = (list, test) => list.reduce((n, v) => n + (test(v) ? 1 : 0), 0) / (list.length || 1);
const dayOf = t => { const d = new Date(t); return d.getFullYear() * 10000 + d.getMonth() * 100 + d.getDate(); };
const monthOf = t => Math.floor(dayOf(t) / 100);

// How good each half second is, smoothed over its neighbours.
export function worth(rec) {
  const n = rec.face.length, raw = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    raw[i] = (rec.face[i] > 0 ? 1 : 0) + rec.size_[i] + root(rec.kid[i]) + root(rec.laugh[i]) - rec.quiet[i];
  }
  return raw.map((v, i) => (raw[Math.max(0, i - 1)] + v + raw[Math.min(n - 1, i + 1)]) / 3);
}

// How good each half-second mark is for a cut, 0 to 1: high where nobody is
// talking, or where the talking pauses. The clip's own ends count as good.
const VOICES = ['talk', 'kid', 'laugh', 'sing', 'cry'];
export function pauses(rec) {
  const n = rec.db.length, out = new Float64Array(n + 1).fill(1);
  const loud = [...rec.db].sort((a, b) => a - b)[Math.floor(n * 0.8)] ?? -30;
  const voice = i => Math.max(...VOICES.map(k => rec[k]?.[i] ?? 0));
  for (let i = 1; i < n; i++) {
    if (Math.max(voice(i - 1), voice(i)) >= 0.15) out[i] = clamp((loud - Math.min(rec.db[i - 1], rec.db[i])) / 14, 0, 1);
  }
  return out;
}

// Best stretches of about `len` seconds, up to `count` that don't sit close
// together. Each may run up to `most` seconds so that it starts and ends where
// the talking pauses, instead of stopping halfway through a sentence.
export function moments(rec, len, count = 1, most = len * 1.7) {
  const score = worth(rec), cut = pauses(rec), n = score.length;
  const usual = Math.min(n, Math.max(1, Math.round(len / STEP)));   // in half seconds
  const longest = Math.max(usual, Math.round(most / STEP));
  const total = [0];                                                // running totals, for quick averages
  for (const v of score) total.push(total.at(-1) + v);
  const found = [];
  const clear = i => found.every(f => i + usual + 8 <= f.i || i >= f.j + 8);
  while (found.length < count) {
    let best = null;
    for (let i = 0; i + usual <= n; i++) {
      if (!clear(i)) continue;
      const v = (total[i + usual] - total[i]) / usual;
      if (!best || v > best.v + 1e-9) best = { i, v };
    }
    if (!best || (found.length && best.v < found[0].v * 0.85)) break;
    // Then move its ends a little, to where the talking pauses.
    const { i, v } = best;
    let bestFit = -Infinity;
    for (let a = Math.max(0, i - 6); a <= Math.min(n - 1, i + 3); a++) {
      for (let b = Math.max(a + 1, i + usual - 3); b <= Math.min(n, i + usual + 12, a + longest); b++) {
        if (found.some(f => a < f.j + 8 && b + 8 > f.i)) continue;
        const fit = cut[a] + 1.3 * cut[b] - 0.035 * Math.abs(b - a - usual) + 0.6 * Math.min(0, (total[b] - total[a]) / (b - a) - v);
        if (fit > bestFit) { bestFit = fit; best.a = a; best.b = b; }
      }
    }
    best.i = best.a ?? i;
    best.j = best.b ?? i + usual;
    found.push(best);
  }
  return found.map(({ i, j, v }) => ({ a: i * STEP, b: j >= n ? Math.max(i * STEP + 0.1, rec.dur - 0.05) : j * STEP, score: v }));
}

// The stretches of a clip most likely to end up in a movie. Smiles are read
// only there, because that is the slowest question to ask, and the clip's
// picture comes from there too.
export const likely = rec => moments(rec, Math.min(10, rec.dur), rec.dur > 75 ? 2 : 1);

// One number for "would the family want to see this clip?"
const charms = new WeakMap();
export function charm(rec) {
  let v = charms.get(rec);
  if (v === undefined) charms.set(rec, v = charmOf(rec));
  return v;
}
function charmOf(rec) {
  const m = moments(rec, Math.min(6, rec.dur))[0];
  if (!m) return -1;
  const i = Math.floor(m.a / STEP), j = Math.max(i + 1, Math.floor(m.b / STEP)), during = k => rec[k].slice(i, j);
  return m.score - 0.5 * root(top(during('kid'))) + 0.8 * root(top(during('laugh'))) + 0.6 * top(during('happy'))
    + 0.5 * share(rec.face, v => v > 0) - 0.5 * root(top(during('cry')) - 0.3);
}

// Clips filmed looking straight down often come out sideways, because the phone
// can't tell which way is up. Faces can. Only acts when they clearly agree:
// on the test library this fixed 6 of 10 and touched 1 of the other 519.
// Returns quarter turns clockwise.
export function straighten(rec) {
  const turns = rec.turns ?? [0, 0, 0, 0], k = turns.indexOf(Math.max(...turns));
  return k % 2 && turns[k] >= 0.55 * Math.ceil(rec.looks / 3) && turns[k] >= 1.5 * turns[0] ? 4 - k : 0;
}

// Nobody in it: no face to speak of and no child to be heard.
export const nobody = rec => share(rec.face, v => v > 0) < 0.08 && top(rec.kid) < 0.2 && top(rec.laugh) < 0.2;

// "clip~2.mp4" (Android) and "IMG_E1234" (iPhone) are somebody's own edit.
export function family(name) {
  const stem = name.replace(/\.[^.]+$/, '');
  const android = /^(.+?)(?:\.\w{3})?~(\d+)$/.exec(stem), iphone = /^IMG_E(\d+)$/i.exec(stem);
  if (android) return { stem: android[1], edit: +android[2] };
  if (iphone) return { stem: 'IMG_' + iphone[1], edit: 1 };
  return { stem, edit: 0 };
}

// Marks each clip with why it is left out, if it is. `out` and `keep` are the
// person's own choices and always win.
export function sort(recs, { out = new Set(), keep = new Set(), gap = SCENE_GAP } = {}) {
  const why = new Map(), alive = r => !why.has(r.id);
  const say = (r, reason) => { if (!keep.has(r.id)) why.set(r.id, reason); };
  for (const r of recs) {
    if (out.has(r.id)) why.set(r.id, 'you');
    else if (r.dur < 1.5) say(r, 'short');
  }
  // An edited copy stands in for its original, and the newest edit wins.
  const families = new Map();
  for (const r of recs) {
    const f = family(r.name);
    r.edit = f.edit;
    if (!families.has(f.stem)) families.set(f.stem, []);
    families.get(f.stem).push(r);
  }
  for (const group of families.values()) {
    const edits = group.filter(r => r.edit && alive(r)).sort((a, b) => b.edit - a.edit);
    if (edits.length) for (const r of group) if (r !== edits[0] && alive(r)) say(r, 'edited');
  }
  for (const r of recs) if (alive(r) && !r.edit && nobody(r)) say(r, 'nobody');
  // Clips filmed within a couple of minutes of each other are takes of one scene: only the best stays.
  const line = recs.filter(r => alive(r) && !r.edit).sort((a, b) => a.t - b.t);
  let scene = [];
  const close = () => {
    if (scene.length > 1) {
      const best = scene.reduce((a, b) => charm(b) > charm(a) ? b : a);
      for (const r of scene) if (r !== best) say(r, 'retake');
    }
    scene = [];
  };
  for (const r of line) {
    const last = scene.at(-1);
    if (last && (r.t - last.t) / 1000 - last.dur > gap) close();
    scene.push(r);
  }
  close();
  return why;
}

// Clips a parent trimmed by hand kept about 11 seconds each (the middle half, 7
// to 18), so moments are as close to that as the movie's length allows.
export const momentLength = seconds => !seconds ? 11 : seconds <= 75 ? 5 : seconds <= 200 ? 7 : seconds <= 700 ? 9 : 11;

export function ageText(birth, t) {
  if (!birth) return '';
  const b = new Date(birth), d = new Date(t);
  if (d < b) return '';
  const months = (d.getFullYear() - b.getFullYear()) * 12 + d.getMonth() - b.getMonth() - (d.getDate() < b.getDate() ? 1 : 0);
  if (months < 1) {
    const weeks = Math.floor((d - b) / 6048e5);
    return weeks < 1 ? 'brand new' : `${weeks} week${weeks > 1 ? 's' : ''} old`;
  }
  if (months < 24) return `${months} month${months > 1 ? 's' : ''} old`;
  return `${Math.floor(months / 12)} years old`;
}

// A sideways-shaped clip in an upright movie (or the other way round) would fill
// only a third of the screen. This enlarges it towards a square, but never so far
// that a face is cut off. `faces`: [{ x, y, w, h }] as fractions of the upright
// picture, from a few frames. Returns the zoom and which point to centre on.
export function focus(faces, sw, sh, W, H) {
  const wide = sw / sh, whole = { zoom: 1, x: 0.5, y: 0.5 };
  if ((wide > 1) === (W > H) || Math.abs(wide - 1) < 0.05) return whole;
  const most = Math.min(Math.max(wide, 1 / wide), Math.max(W / sw, H / sh) / Math.min(W / sw, H / sh));
  const along = wide > 1 ? 'x' : 'y', size = wide > 1 ? 'w' : 'h', biggest = top(faces.map(f => f.w * f.h));
  const seen = faces.filter(f => f.w * f.h >= 0.2 * biggest);
  if (!seen.length) return { ...whole, zoom: Math.min(most, 4 / 3) };   // nobody found: trim only a little
  const lo = Math.max(0, Math.min(...seen.map(f => f[along] - 0.5 * f[size])));
  const hi = Math.min(1, Math.max(...seen.map(f => f[along] + 1.5 * f[size])));
  const zoom = clamp(1 / Math.max(0.01, hi - lo), 1, most), half = 0.5 / zoom;
  return { ...whole, zoom, [along]: clamp((lo + hi) / 2, half, 1 - half) };
}

// The lengths to offer, in seconds, when everything worth keeping lasts `full`
// seconds, and the `usual` one to start on. 0 is all of it, which is where a
// movie starts when there isn't enough to be choosy about.
export function lengths(full) {
  const set = full < 900 ? [60, 180, 600] : full < 2700 ? [180, 300, 600] : full < 7200 ? [300, 600, 1200] : [600, 1200, 1800];
  const fits = set.filter(s => s < full * 0.92);
  return { fits, usual: fits.includes(set[1]) ? set[1] : 0 };
}

// Puts a title on the first moment of each chapter: a month, or a day in a short
// movie. `moments` are in order; `birth` and `name` add the child's age.
export function chapters(moments, { birth, name = '' } = {}) {
  const span = moments.length ? (moments.at(-1).t - moments[0].t) / 864e5 : 0, byMonth = span > 45;
  let last = null, lastAge = null;
  for (const m of moments) {
    m.title = m.sub = '';
    const key = byMonth ? monthOf(m.t) : dayOf(m.t);
    if (key === last) continue;
    last = key;
    m.title = new Date(m.t).toLocaleDateString(undefined, byMonth ? { month: 'long', year: 'numeric' } : { month: 'long', day: 'numeric' });
    const age = ageText(birth, m.t);
    m.sub = age && age !== lastAge ? (name ? `${name}, ${age}` : age) : '';
    lastAge = age;
  }
  return moments;
}

// Which clip's picture goes on the front: the best one no other movie is using.
// `used`: clips on other movies' covers. `now`: the cover it already has, kept if it can be.
export function cover(moments, used = new Set(), now = null) {
  const free = moments.filter(m => !used.has(m.id)), from = free.length ? free : moments;
  return from.find(m => m.id === now) ?? from.reduce((best, m) => m.value > best.value ? m : best);
}

// When there is little footage, a second take or a glimpse of someone is better
// than a very short movie. These come back, best first, until it is this long.
export const ENOUGH = 180;
const glimpse = rec => rec.face.some(v => v > 0) && (top(rec.kid) >= 0.05 || top(rec.size_) >= 0.09);

// seconds: how long the movie should be, or 0 for everything worth keeping.
// `extra` in the answer counts the clips that came back to fill it out.
export function plan(recs, { seconds = 0, out, keep, birth, name = '' } = {}) {
  const why = sort(recs, { out, keep }), pool = [];
  const usable = recs.filter(r => !why.has(r.id)).length;
  // With few videos, each moment may run longer.
  const len = seconds ? Math.min(11, Math.max(momentLength(seconds), seconds / Math.max(1, usable))) : momentLength(0);
  // Puts a clip's best moments in the pool, and says how much of the movie it could fill.
  const add = r => {
    const whole = r.edit && r.dur <= len * 1.6;          // someone's own short edit: all of it
    const count = seconds ? 1 : 1 + (r.dur > 75 ? 1 : 0) + (r.dur > 180 ? 1 : 0);
    const value = charm(r) + (r.edit ? 0.6 : 0) + (keep?.has(r.id) ? 50 : 0);
    const found = whole ? [{ a: 0, b: r.dur - 0.05, score: 9 }] : moments(r, len, count);
    found.forEach((m, i) => pool.push({ id: r.id, t: r.t, a: m.a, b: m.b, value: value - i * 0.3 }));
    return Math.min(r.dur, 11);
  };
  let have = 0, extra = 0;
  for (const r of recs) if (!why.has(r.id)) have += add(r);
  const spare = recs.filter(r => why.get(r.id) === 'retake' || (why.get(r.id) === 'nobody' && glimpse(r)));
  spare.sort((x, y) => charm(y) - charm(x));
  for (const r of spare) {
    if (have >= (seconds || ENOUGH) - len / 2) break;
    why.delete(r.id);
    have += add(r);
    extra++;
  }
  const chosen = seconds ? bestFirst(pool, seconds - len / 2) : pool;
  chosen.sort((x, y) => x.t - y.t || x.a - y.a);
  chapters(chosen, { birth, name });
  return { moments: chosen, why, extra, seconds: chosen.reduce((s, m) => s + m.b - m.a, 0) };
}

// The best moments until there are `enough` seconds, sharing the days and months out
// so that one busy day can't take over.
function bestFirst(pool, enough) {
  const day = new Map(pool.map(m => [m, dayOf(m.t)])), month = new Map(pool.map(m => [m, monthOf(m.t)]));
  const perDay = new Map(), perMonth = new Map(), left = new Set(pool), chosen = [];
  let sum = 0;
  while (left.size && sum < enough) {
    let best = null, bestValue = -Infinity;
    for (const m of left) {
      const v = m.value - 0.7 * (perDay.get(day.get(m)) ?? 0) - 0.12 * (perMonth.get(month.get(m)) ?? 0);
      if (v > bestValue) { bestValue = v; best = m; }
    }
    left.delete(best);
    chosen.push(best);
    sum += best.b - best.a;
    perDay.set(day.get(best), (perDay.get(day.get(best)) ?? 0) + 1);
    perMonth.set(month.get(best), (perMonth.get(month.get(best)) ?? 0) + 1);
  }
  return chosen;
}
