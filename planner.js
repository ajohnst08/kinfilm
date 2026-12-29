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

// Best stretches of `len` seconds, up to `count` that don't sit close together.
export function moments(rec, len, count = 1) {
  const s = worth(rec), n = s.length, w = Math.min(n, Math.max(1, Math.round(len / STEP))), c = [0];
  for (const v of s) c.push(c.at(-1) + v);
  const found = [], ok = (i) => found.every(f => i + w + 8 <= f.i || i >= f.i + w + 8);
  while (found.length < count) {
    let best = null;
    for (let i = 0; i + w <= n; i++) if (ok(i)) { const v = (c[i + w] - c[i]) / w; if (!best || v > best.v + 1e-9) best = { i, v }; }
    if (!best || (found.length && best.v < found[0].v * 0.85)) break;
    found.push(best);
  }
  return found.map(({ i, v }) => {
    // start on a quieter beat when one is close by, so words aren't cut in half
    let j = i; for (const d of [-2, -1, 1, 2]) { const k = i + d; if (k >= 0 && k + w <= n && rec.db[k] < rec.db[j] - 4 && (c[k + w] - c[k]) / w > v - 0.08) j = k; }
    const a = j * STEP, b = Math.min(rec.dur - 0.05, a + w * STEP); return { a: Math.max(0, a), b, score: v };
  });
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
export const momentLength = seconds => !seconds ? 10 : seconds <= 75 ? 4 : seconds <= 200 ? 5 : seconds <= 700 ? 7 : 10;

export function ageText(birth, t) {
  if (!birth) return ''; const b = new Date(birth), d = new Date(t); if (d < b) return '';
  let m = (d.getFullYear() - b.getFullYear()) * 12 + d.getMonth() - b.getMonth() - (d.getDate() < b.getDate() ? 1 : 0);
  if (m < 1) { const w = Math.floor((d - b) / 6048e5); return w < 1 ? 'brand new' : `${w} week${w > 1 ? 's' : ''} old`; }
  if (m < 24) return `${m} month${m > 1 ? 's' : ''} old`; return `${Math.floor(m / 12)} years old`;
}

// seconds: how long the movie should be, or 0 for everything worth keeping.
export function plan(recs, { seconds = 0, out, keep, birth, name = '' } = {}) {
  const why = sort(recs, { out, keep }), len = momentLength(seconds), pool = [];
  for (const r of recs) if (!why.has(r.id)) {
    const whole = r.edit && r.dur <= len * 1.6, n = seconds ? 1 : 1 + (r.dur > 75 ? 1 : 0) + (r.dur > 180 ? 1 : 0), c = charm(r);
    const got = whole ? [{ a: 0, b: r.dur - 0.05, score: 9 }] : moments(r, len, n);
    got.forEach((m, i) => pool.push({ id: r.id, t: r.t, a: m.a, b: m.b, value: c + (r.edit ? 0.6 : 0) + (keep?.has(r.id) ? 50 : 0) - i * 0.3 }));
  }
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
  const span = chosen.length ? (chosen.at(-1).t - chosen[0].t) / 864e5 : 0; let last = null, age = null;
  for (const m of chosen) {                    // a title whenever the chapter changes
    const d = new Date(m.t), key = span > 45 ? monthOf(m.t) : dayOf(m.t);
    if (key !== last) { last = key; m.title = d.toLocaleDateString(undefined, span > 45 ? { month: 'long', year: 'numeric' } : { month: 'long', day: 'numeric' }); const g = ageText(birth, m.t); m.sub = g && g !== age ? (name ? `${name}, ${g}` : g) : ''; age = g; }
  }
  return { moments: chosen, why, seconds: chosen.reduce((s, m) => s + m.b - m.a, 0) };
}
