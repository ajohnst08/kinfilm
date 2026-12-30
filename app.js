import { WebEngine } from './engine.js';
import { chapters, charm, cover, lengths, plan as makePlan, straighten } from './planner.js';
import { get, put } from './store.js';

const engine = window.KinfilmNative ? new ((await import('./native.js')).NativeEngine)() : new WebEngine();
const $ = document.getElementById('app'), toastEl = document.getElementById('toast');
const said = await get('prefs', 'said') ?? {};               // what the person chose to leave out or add, remembered for next time
const S = { clips: [], out: new Set(Object.keys(said).filter(k => said[k] === 'out')), keep: new Set(Object.keys(said).filter(k => said[k] === 'keep')), seconds: null, child: await get('prefs', 'child') ?? {}, turns: await get('prefs', 'turns') ?? {}, urls: [], edits: new Map() };

// --- tiny helpers
const h = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) { if (v == null || v === false) continue; if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'class') e.className = v; else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v); }
  e.append(...kids.flat(9).filter(k => k != null && k !== false)); return e;
};
const svg = d => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 24 24'); s.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(s.namespaceURI, 'path'); p.setAttribute('d', d); p.setAttribute('fill', 'none'); p.setAttribute('stroke', 'currentColor'); p.setAttribute('stroke-width', '2.2'); p.setAttribute('stroke-linecap', 'round'); p.setAttribute('stroke-linejoin', 'round'); s.append(p); return s; };
const I = { lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3', back: 'M15 5l-7 7 7 7', x: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14', share: 'M12 15V4M8 7.5L12 3.5l4 4M6 12v8h12v-8', play: 'M8 5.5v13l10.5-6.5z', edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', save: 'M12 4v11M8 11.5l4 4 4-4M5 19.5h14' };
const show = (...kids) => {
  $.replaceChildren(...kids.flat().filter(Boolean)); scrollTo(0, 0);
  const used = new Set([...$.querySelectorAll('img,video')].flatMap(e => [e.src, e.poster]));   // let go of pictures no longer on screen
  S.urls = S.urls.filter(u => used.has(u) || (URL.revokeObjectURL(u), false));
};
const url = b => { if (typeof b === 'string' || !b) return b ?? ''; const u = URL.createObjectURL(b); S.urls.push(u); return u; };
const ipad = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1), device = ipad ? 'iPad' : 'phone';   // iPads say they are Macs
const tryFolder = !engine.canScan && new URLSearchParams(location.search).has('folder');   // on trial: only at the address ending in ?folder
const toast = t => { toastEl.textContent = t; toastEl.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => toastEl.classList.remove('on'), 3800); };
const howLong = s => { s = Math.round(s); return s < 60 ? `${s} seconds` : s < 600 ? `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} sec` : ''}`.trim() : `${Math.round(s / 60)} minutes`; };
const month = t => new Date(t).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const lock = () => h('p', { class: 'lock' }, svg(I.lock), `Your videos never leave this ${device}.`);
const bar = (back, right) => (S.back = back ?? null, h('div', { class: 'bar' }, back ? h('button', { class: 'icon', 'aria-label': 'Back', onclick: back }, svg(I.back)) : h('div', { class: 'brand' }, h('img', { src: 'icons/icon.svg', alt: '' }), 'Kinfilm'), right ?? h('span')));

// --- home
async function home() {
  S.back = null; S.seconds = null;
  const why = await engine.check(), movies = why ? [] : await engine.movies();
  if (why) return show(bar(), h('div', { class: 'grow stack mid' }, h('div', { class: 'gap' }), h('h1', {}, why === 'old` ? `This ${device} needs an update first` : `Please open the secure link'), h('p', { class: 'soft' }, why === 'old' ? 'On an iPhone or iPad, open Settings, then General, then Software Update, and install version 26 or later. Then come back here.' : 'The address should start with https.')));
  const gear = h('button', { class: 'pill', onclick: settings }, S.child.name ? S.child.name : 'Add a birthday');
  show(bar(null, gear),
    movies.length ? h('div', { class: 'stack' }, h('h1', {}, 'Your movies'), h('div', { class: 'movies' }, movies.map(m => h('button', { class: 'movie', onclick: () => watch(m) }, h('img', { src: url(m.poster), alt: '' }), h('span', {}, m.title, h('small', {}, howLong(m.seconds)))))))
      : h('div', { class: 'stack mid' }, h('div', { class: 'gap' }), h('img', { class: 'hero', src: 'icons/hero.svg', alt: '' }), h('h1', {}, 'All those videos, one lovely movie'), h('p', { class: 'soft' }, 'Kinfilm finds the faces, giggles and little voices in your videos and puts the best bits together.')),
    h('div', { class: 'grow gap' }),
    h('div', { class: 'stack foot' }, h('button', { class: 'btn main', onclick: start }, movies.length ? 'Make a new movie' : 'Make a movie'), tryFolder && h('button', { class: 'btn', onclick: () => start(true) }, 'Choose a folder'), !engine.canScan && h('p', { class: 'soft small mid' }, `Start with 10 or 20 videos and add more while it works. Your ${device} copies them before the gallery closes. Nothing is uploaded.`), toHomeScreen(), lock()));
}

// iPhones and iPads keep an app's movies safe only once it is on the Home Screen,
// and what was made in Safari doesn't move there, so it's offered from the start.
function toHomeScreen() {
  if (navigator.standalone || !(ipad || /iPhone/.test(navigator.userAgent))) return null;
  return h('button', { class: 'btn plain', onclick: () => {
    const d = h('dialog', { 'aria-label': 'Add to Home Screen' }, h('div', { class: 'in stack' }, h('h2', {}, 'Add Kinfilm to your Home Screen'), h('p', { class: 'soft' }, 'It opens like any other app and keeps your movies in one place.'),
      h('ol', { class: 'steps' }, h('li', {}, h('span', {}, 'Tap Share ', svg(I.share), ' in Safari. If you don’t see it, tap the three dots first.')), h('li', {}, h('span', {}, 'Scroll down and choose Add to Home Screen.')), h('li', {}, h('span', {}, 'From then on, open Kinfilm from its new icon.'))),
      h('p', { class: 'soft small' }, 'Movies you’ve already made here stay in Safari, so save those to Photos first.'), h('button', { class: 'btn', onclick: () => d.close() }, 'Got it')));
    d.addEventListener('close', () => d.remove()); d.addEventListener('click', e => e.target === d && d.close()); document.body.append(d); d.showModal();
  } }, svg(I.plus), 'Add to Home Screen');
}
function settings() {
  const n = h('input', { type: 'text', value: S.child.name ?? '', autocomplete: 'off', maxLength: 24 }), b = h('input', { type: 'date', value: S.child.birth ?? '' });
  show(bar(home), h('div', { class: 'stack' }, h('h1', {}, 'Show their age'), h('p', { class: 'soft' }, 'Optional. Add a child’s birthday and the movie will say how old they are as the months go by.'),
    h('label', { class: 'field' }, 'Name', n), h('label', { class: 'field' }, 'Birthday', b), h('div', {}),
    h('button', { class: 'btn main', onclick: async () => { S.child = { name: n.value.trim(), birth: b.value }; await put('prefs', 'child', S.child); toast('Saved'); home(); } }, 'Save'), lock()));
}

// --- gather
async function start(folder) {
  navigator.storage?.persist?.();
  if (engine.canScan) return engine.choose({ h, show, bar, home, go: gather, lock });
  const files = await engine.pick(folder === true); if (files.length) gather(await engine.adopt(files)); else if (folder === true) toast('No videos found in that folder.');
}
// More videos on top of the ones already here. iPhones hand a batch over only when
// every video in it is ready, so small batches get the work started sooner.
async function addMore() {
  const have = new Set(S.clips.map(c => c.id)), more = (await engine.adopt(await engine.pick())).filter(c => !have.has(c.id)); S.clips = [...S.clips, ...more]; return more.filter(c => !c.rec && !c.bad);
}
async function gather(clips) {
  S.clips = clips; const todo = clips.filter(c => !c.rec && !c.bad); if (todo.length) await watching(todo); if (S.clips.some(c => c.rec)) review(); else if (!S.paused) { toast(`Those files didn’t have any video this ${device} can open.`); home(); } S.paused = false;
}
async function watching(todo) {
  const ctl = new AbortController(), t0 = Date.now(), R = 97, C = 2 * Math.PI * R;
  const ring = h('div', { class: 'ring' }), face = h('img', { alt: '', src: '' }), title = h('h1', {}, 'Analyzing your videos'), line = h('p', { class: 'soft', 'aria-live': 'polite' }, 'Getting ready…'), left = h('p', { class: 'soft small' }, '\u00a0');
  ring.innerHTML = `<svg viewBox="0 0 208 208"><circle cx="104" cy="104" r="${R}"/><circle cx="104" cy="104" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg>`; ring.append(h('div', { class: 'face' }, face)); const arc = ring.querySelectorAll('circle')[1];
  let pictured = false, p0 = null, smiles = 0, giggles = 0, adding = null, before = 0, total = todo.length; const queue = [];
  const picture = t => { pictured = true; face.src = url(t); face.style.animation = 'none'; void face.offsetWidth; face.style.animation = ''; };
  const plus = !engine.canScan && h('button', { class: 'btn slim', onclick: async () => { if (adding) return; adding = addMore().catch(() => []); const got = await adding; adding = null; queue.push(...got); total += got.length; if (got.length) toast(`${got.length} more added`); } }, svg(I.plus), 'Add more videos');
  show(bar(), h('div', { class: 'grow stack mid' }, h('div', { class: 'gap' }), ring, h('div', {}), title, line, left), h('div', { class: 'stack' }, h('p', { class: 'note mid' }, engine.background ? 'You can close the app. It will tell you when it’s ready.' : 'Please keep this screen open. If you have to stop, it will remember where it was.'), h('div', { class: plus ? 'pair' : '' }, h('button', { class: 'btn plain', onclick: () => { S.paused = true; ctl.abort(); } }, 'Stop for now'), plus), lock()));
  await engine.awake?.(true); const back = () => document.visibilityState === 'visible' && engine.awake?.(true); document.addEventListener('visibilitychange', back);
  try {
    for (let batch = todo; batch.length && !S.paused; batch = queue.splice(0)) {
    await engine.measure(batch, { signal: ctl.signal, now: pictured ? null : c => pictured || picture(c.thumb),      // something to see until the first one is finished
      progress: (q, done, n) => { if (engine.background) total = n; const p = Math.min(1, engine.background ? q : (before + q * batch.length) / total); p0 ??= p; arc.setAttribute('stroke-dashoffset', C * (1 - p)); line.textContent = `${Math.min(total, before + done + 1)} of ${total}`; const s = (Date.now() - t0) / 1000; if (p - p0 > 0.04 && s > 6) { const r = s / (p - p0) * (1 - p); left.textContent = r < 50 ? 'Less than a minute left' : `About ${Math.max(1, Math.round(r / 60))} minute${r >= 90 ? 's' : ''} left`; } },
      each: c => { if (!c.rec) return; if (c.thumb) picture(c.thumb); if (Math.max(...c.rec.happy) > 0.6) smiles++; if (Math.max(...c.rec.laugh) > 0.25) giggles++; if (smiles + giggles) title.textContent = [smiles && `${smiles} smile${smiles > 1 ? 's' : ''}`, giggles && `${giggles} giggle${giggles > 1 ? 's' : ''}`].filter(Boolean).join(' and ') + ' so far'; } });
    before += batch.length;
    if (adding && !S.paused) { line.textContent = 'Waiting for the videos you’re adding…'; left.textContent = '\u00a0'; await Promise.race([adding, new Promise(ok => ctl.signal.addEventListener('abort', ok, { once: true }))]); await 0; }
    }
  } finally { document.removeEventListener('visibilitychange', back); await engine.awake?.(false); }
  if (S.paused) S.clips = S.clips.filter(c => c.rec);
}

// --- choose
const turnOf = c => S.turns[c.id] ?? (c.rec ? straighten(c.rec) : 0);      // quarter turns clockwise, for clips filmed sideways
const WHY = { nobody: 'No people in these', retake: 'Another take was better', short: 'Very short', edited: 'You already have an edited copy', you: 'You left these out', fit: 'Didn’t fit this length' };
function current() {
  const recs = S.clips.filter(c => c.rec).map(c => c.rec), p = makePlan(recs, { seconds: S.seconds, out: S.out, keep: S.keep, birth: S.child.birth && S.child.birth + 'T12:00', name: S.child.name });
  const by = new Map(S.clips.map(c => [c.id, c])); for (const m of p.moments) m.turn = turnOf(by.get(m.id)); const tall = p.moments.filter(m => { const r = by.get(m.id).rec; return (r.h > r.w) !== (m.turn % 2 === 1); }).length >= p.moments.length / 2; const used = new Set(p.moments.map(m => m.id)), left = {};
  for (const r of recs) if (!used.has(r.id)) (left[p.why.get(r.id) ?? 'fit'] ??= []).push(r.id); return { ...p, tall, by, left };
}
// One clip in a grid. on: it's in the movie. at: when it comes up, in seconds.
const picture = (c, { on, at, swap, play }) => h('div', { class: 'tile' + (on ? '' : ' out') }, h('button', { 'aria-label': 'Play this clip', onclick: play }, h('img', { src: url(c.thumb), alt: '', loading: 'lazy', class: `turn${turnOf(c)}` })), at != null && h('span', { class: 'at' }, clock(at)), h('button', { class: 'flip', 'aria-label': on ? 'Leave it out' : 'Put it in the movie', onclick: swap }, h('i', {}, svg(on ? I.x : I.plus))));
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
function review() {
  const recs = S.clips.filter(c => c.rec).length, y = scrollY, opened = document.querySelector('details')?.open, full = (() => { const k = S.seconds; S.seconds = 0; const s = current().seconds; S.seconds = k; return s; })();
  const { fits, usual } = lengths(full); if (S.seconds == null) S.seconds = usual; if (S.seconds >= full) S.seconds = 0;
  const p = current(), groups = new Map(); for (const m of p.moments) { const k = month(m.t); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(m); }
  const tile = (id, m) => { const c = p.by.get(id), swap = () => flip(id, !m); return picture(c, { on: !!m, swap, play: () => preview(c, m, { swap, redraw: review }) }); };
  const leftN = Object.values(p.left).reduce((s, a) => s + a.length, 0);
  show(bar(home), h('div', { class: 'stack' }, h('h1', {}, p.moments.length ? `Your movie is ${howLong(p.seconds)}` : 'Nothing picked yet'), h('p', { class: 'soft' }, `${p.moments.length} moment${p.moments.length === 1 ? '' : 's'} from ${recs} video${recs === 1 ? '' : 's'}. Tap a picture to watch it, or the X to leave it out.`), p.extra > 0 && h('p', { class: 'note' }, `There wasn’t much to choose from, so ${p.extra === 1 ? 'one clip is' : `${p.extra} clips are`} here that would usually be left out, like a second take of the same thing.`)), h('div', { class: 'gap' }),
    fits.length > 0 && h('div', { class: 'stack' }, h('div', { class: 'chips', role: 'group', 'aria-label': 'How long' }, [...fits, 0].map(s => h('button', { 'aria-pressed': String(S.seconds === s), onclick: () => { S.seconds = s; review(); } }, s ? `${s / 60} min` : 'All the best'))),
      full >= 180 && h('button', { class: 'btn plain slim', onclick: () => another(full) }, S.seconds && !fits.includes(S.seconds) ? `About ${S.seconds / 60} minute${S.seconds > 60 ? 's' : ''}. Change` : 'Choose another length')),
    [...groups].map(([k, ms]) => [h('div', { class: 'month' }, h('h2', {}, k)), h('div', { class: 'grid' }, ms.map(m => tile(m.id, m)))]).flat(),
    leftN ? h('details', { open: opened }, h('summary', {}, `Left out (${leftN})`), Object.entries(p.left).map(([w, ids]) => [h('div', { class: 'month' }, h('span', { class: 'soft' }, WHY[w])), h('div', { class: 'grid' }, ids.slice(0, 120).map(id => tile(id)))])) : null,
    h('div', { class: 'grow' }), h('div', { class: 'foot' }, h('button', { class: 'btn main', disabled: !p.moments.length, onclick: () => make(p, { back: review }) }, 'Make my movie'), !engine.canScan && h('button', { class: 'btn plain', onclick: async () => { const n = S.clips.length; await addMore(); if (S.clips.length > n) gather(S.clips); } }, svg(I.plus), 'Add more videos')));
  scrollTo(0, y);
}
// Any length, in whole minutes. full: how long it would be with everything in.
function another(full) {
  const most = Math.max(2, Math.floor(full / 60)), says = h('h2', { class: 'mid', 'aria-live': 'polite' }), r = h('input', { type: 'range', min: 1, max: most, step: 1, 'aria-label': 'Minutes', oninput: () => tell() }), tell = () => { says.textContent = `About ${r.value} minute${r.value === '1' ? '' : 's'}`; };
  r.value = String(Math.min(most, Math.max(1, Math.round((S.seconds || full) / 60)))); tell();
  const d = h('dialog', { 'aria-label': 'Choose a length' }, h('div', { class: 'in stack' }, says, r, h('p', { class: 'soft small mid' }, `Everything worth keeping comes to ${howLong(full)}.`), h('button', { class: 'btn main', onclick: () => { S.seconds = r.value * 60; d.close(); review(); } }, 'Use this length'), h('button', { class: 'btn plain', onclick: () => d.close() }, 'Close')));
  d.addEventListener('close', () => d.remove()); d.addEventListener('click', e => e.target === d && d.close()); document.body.append(d); d.showModal();
}
function flip(id, add) { if (add) { S.keep.add(id); S.out.delete(id); } else { S.out.add(id); S.keep.delete(id); } said[id] = add ? 'keep' : 'out'; put('prefs', 'said', said); review(); toast(add ? 'Added' : 'Left out from now on. It’s at the bottom if you change your mind.'); }
// Watch one clip. m: the part that's in the movie, if it is. swap: take it out or put it in. redraw: after it has been turned.
function preview(c, m, { on = !!m, swap, redraw }) {
  const own = !!engine.playClip, src = own ? '' : engine.clipURL(c.id), a = m?.a ?? (own ? 0 : c.rec.thumbAt ?? 0), b = m?.b ?? c.rec.dur;      // Android plays it full screen instead
  const v = own ? h('img', { src: url(c.thumb), alt: '' }) : h('video', { src: `${src}#t=${a.toFixed(2)}`, playsInline: true, autoplay: true, onclick: () => v.paused ? v.play() : v.pause() }), frame = h('div', { class: 'frame' }, v, own && h('button', { class: 'go', 'aria-label': 'Play', onclick: () => engine.playClip(c, a, b, turnOf(c)) }, h('i', {}, svg(I.play)))); let turned = false;
  const pose = () => { const t = turnOf(c), side = t % 2, r = c.rec, w = side ? r.h : r.w, k = side ? r.w : r.h; frame.style.aspectRatio = `${w} / ${k}`; frame.style.width = `min(100%, calc(56dvh * ${(w / k).toFixed(4)}))`; v.className = `turn${t}`; v.style.width = side ? `${k / w * 100}%` : '100%'; }; pose();
  if (!own) v.addEventListener('timeupdate', () => { if (m && v.currentTime > b) v.currentTime = a; });
  const d = h('dialog', { 'aria-label': 'Clip' }, h('div', { class: 'in stack' }, frame, h('p', { class: 'soft mid small' }, new Date(c.rec.t).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })), h('button', { class: 'btn' + (on ? '' : ' main'), onclick: () => { d.close(); swap(); } }, on ? 'Leave this one out' : 'Put it in the movie'), h('div', { class: 'pair' }, h('button', { class: 'btn plain', onclick: async () => { S.turns[c.id] = (turnOf(c) + 1) % 4; turned = true; pose(); await put('prefs', 'turns', S.turns); } }, 'Turn it'), h('button', { class: 'btn plain', onclick: () => d.close() }, 'Close'))));
  d.addEventListener('close', () => { v.pause?.(); if (src.startsWith('blob:')) URL.revokeObjectURL(src); d.remove(); if (turned) redraw(); }); d.addEventListener('click', e => e.target === d && d.close()); document.body.append(d); d.showModal();
}

// --- make and enjoy
// p: the plan. old: the movie this one replaces, if any. gone: what was taken out of it. back: where to go if it can't be made.
async function make(p, { old, gone, back }) {
  const a = p.moments[0].t, z = p.moments.at(-1).t, s = month(a), e = month(z), other = new Date(a).getFullYear() !== new Date(z).getFullYear();
  const title = s === e ? s : `${new Date(a).toLocaleDateString(undefined, { month: 'long', ...(other && { year: 'numeric' }) })} to ${e}`;
  const best = cover(p.moments, new Set((await engine.movies()).filter(m => m.id !== old?.id).map(m => m.posterId)), old?.posterId);
  return making({ ...p, replaces: old }, { title, poster: p.by.get(best.id).thumb, posterId: best.id, count: p.moments.length, gone }, back);
}
async function making(p, meta, back = home) {
  const ctl = new AbortController(), meter = h('h1', {}, '0%'), t0 = Date.now(), left = h('p', { class: 'soft' }, '\u00a0');
  show(bar(), h('div', { class: 'grow stack mid' }, h('div', { class: 'gap' }), h('div', { class: 'ring' }, h('div', { class: 'face' }, h('img', { src: meta ? url(meta.poster) : 'icons/icon.svg', alt: '' }))), h('p', { class: 'soft' }, 'Putting your movie together'), meter, left), h('div', { class: 'stack foot' }, h('p', { class: 'note mid' }, engine.background ? 'You can close the app. It will tell you when it’s ready.' : 'Please keep this screen open until it’s done.'), h('button', { class: 'btn plain', onclick: () => ctl.abort() }, 'Cancel')));
  await engine.awake?.(true); let p0 = null;
  try {
    const m = await engine.film(p, meta, { signal: ctl.signal, progress: x => { p0 ??= x; meter.textContent = `${Math.round(x * 100)}%`; const s = (Date.now() - t0) / 1000; if (x - p0 > 0.04 && s > 6) { const r = s / (x - p0) * (1 - x); left.textContent = r < 50 ? 'Nearly there' : `About ${Math.round(r / 60) || 1} min left`; } } }); watch(m, true);
  } catch (e) { console.warn(e, e.detail); back(); toast(e.message === 'stopped' ? 'Stopped' : e.message === 'no-room' ? `Not enough free space on this ${device} for that movie. Try a shorter one.` : 'Something went wrong making the movie. Please try again.'); } finally { await engine.awake?.(false); }
}
async function watch(m, fresh) {
  const own = !!engine.play, u = own ? '' : await engine.movieURL(m); let sure = false; if (u.startsWith('blob:')) S.urls.push(u);
  const rm = h('button', { class: 'btn plain', onclick: async () => { if (!sure) { sure = true; rm.textContent = 'Tap again to delete this movie'; return; } await engine.remove(m); toast(engine.background ? 'Deleted. Your videos, and any copy you saved, are untouched.' : 'Movie deleted. Your videos are untouched.'); home(); } }, 'Delete this movie');
  const note = h('p', { class: 'soft small mid' }), keep = own && h('button', { class: 'btn main' });      // Android: saving and sharing are separate
  const draw = s => {
    keep.disabled = s === 'busy'; keep.replaceChildren(svg(I.save), s === 'yes' ? 'See it in your gallery' : s === 'busy' ? 'Saving…' : 'Save to your gallery');
    note.textContent = s === 'yes' ? 'Saved in your gallery, in a folder called Kinfilm.' : 'Saving puts a copy in your gallery, in a folder called Kinfilm.';
    keep.onclick = async () => {
      if (s === 'yes') { if (!engine.view(m)) { draw('no'); toast('That copy isn’t there any more. You can save it again.'); } return; }
      draw('busy'); const ok = await engine.save(m); draw(ok ? 'yes' : 'no'); toast(ok ? 'Saved to your gallery' : 'It couldn’t be saved. Your phone may be low on space.');
    };
  };
  if (own) { const s = engine.saveState(m); draw(s); if (s === 'busy') keep.onclick(); }
  show(bar(home), h('div', { class: 'stack done' }, h('h1', {}, fresh ? 'Your movie is ready' : m.title), own ? h('div', { class: 'frame still' + (m.tall === false ? ' wide' : '') }, h('img', { src: url(m.poster), alt: '' }), h('button', { class: 'go', 'aria-label': 'Play the movie', onclick: () => engine.play(m) }, h('i', {}, svg(I.play)))) : h('video', { src: u, controls: true, playsInline: true, poster: url(m.poster) }), h('p', { class: 'soft mid' }, `${fresh ? m.title + ', ' : ''}${howLong(m.seconds)}`), keep, h('button', { class: own ? 'btn' : 'btn main', onclick: async () => { if (await engine.share(m)) toast('Done'); } }, svg(I.share), own ? 'Share' : 'Save or share'), engine.canChange(m) && h('button', { class: 'btn', onclick: () => change(m) }, svg(I.edit), 'Change this movie'), own ? note : h('p', { class: 'soft small mid' }, m.blob ? 'Save it before you close this page. It can’t be kept here, which usually means this is a Private tab. Choose Save Video.' : 'To keep it with your photos, choose Save Video.'), rm));
}

// --- change a finished movie
// Only what is taken out or put back changes. Nothing is chosen again, so the rest stays as it was.
async function change(m) {
  const by = new Map((await engine.recall(m)).filter(c => c.rec).map(c => [c.id, c])), key = x => `${x.id}@${x.a}`, was = new Set((m.gone ?? []).map(key));
  let at = 0; const all = [...m.moments.map(x => { const y = { ...x, at }; at += x.len ?? x.b - x.a; return y; }), ...(m.gone ?? [])], lost = m.moments.filter(x => !by.has(x.id)).length;
  const items = all.filter(x => by.has(x.id)).map(x => ({ ...x, t: by.get(x.id).rec.t, value: x.value || charm(by.get(x.id).rec) })).sort((x, y) => x.t - y.t || x.a - y.a);
  if (!S.edits.has(m.id)) S.edits.set(m.id, new Set(was)); const cut = S.edits.get(m.id);
  const draw = () => {
    const y = scrollY, opened = document.querySelector('details')?.open, keep = items.filter(x => !cut.has(key(x))), gone = items.filter(x => cut.has(key(x))), secs = keep.reduce((s, x) => s + (x.len ?? x.b - x.a), 0);
    const same = items.every(x => cut.has(key(x)) === was.has(key(x)) && (cut.has(key(x)) || turnOf(by.get(x.id)) === (x.turn ?? 0))), groups = new Map(); for (const x of keep) { const k = month(x.t); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); }
    const tile = x => { const c = by.get(x.id), on = !cut.has(key(x)), swap = () => { on ? cut.add(key(x)) : cut.delete(key(x)); draw(); toast(on ? 'Taken out. It’s at the bottom if you change your mind.' : 'Put back'); }; return picture(c, { on, at: x.at, swap, play: () => preview(c, x, { on, swap, redraw: draw }) }); };
    show(bar(() => watch(m)), h('div', { class: 'stack' }, h('h1', {}, 'Change this movie'), h('p', { class: 'soft' }, 'Tap the X to take a clip out, or its picture to watch it. The times show where each one comes up in the movie.'), lost > 0 && h('p', { class: 'note' }, `${lost} clip${lost > 1 ? 's are' : ' is'} no longer on this ${device}, so a remake will leave ${lost > 1 ? 'them' : 'it'} out.`)),
      [...groups].map(([k, xs]) => [h('div', { class: 'month' }, h('h2', {}, k)), h('div', { class: 'grid' }, xs.map(tile))]).flat(),
      gone.length > 0 && h('details', { open: opened }, h('summary', {}, `Taken out (${gone.length})`), h('div', { class: 'grid' }, gone.map(tile))), h('div', { class: 'grow' }),
      h('div', { class: 'stack foot' }, h('button', { class: 'btn main', disabled: same || !keep.length, onclick: () => make({ moments: chapters(keep.map(({ id, t, a, b, value }) => ({ id, t, a, b, value, turn: turnOf(by.get(id)) })), { birth: S.child.birth && S.child.birth + 'T12:00', name: S.child.name }), seconds: secs, tall: m.tall !== false, by }, { old: m, gone: gone.map(({ id, a, b, value, turn, len }) => ({ id, a, b, value, turn, len })), back: () => change(m) }) }, same ? 'Nothing changed yet' : `Remake it: ${howLong(secs)}`),
        h('p', { class: 'soft small mid' }, `This replaces the movie in Kinfilm. ${engine.background ? 'A copy in your gallery stays' : 'One you saved to Photos stays'} as it is.`)));
    scrollTo(0, y);
  };
  draw(); scrollTo(0, 0);
}

window.__yl = { S, engine, gather, review, home, current };   // for testing
if ('serviceWorker' in navigator && location.hostname !== 'localhost' && !window.KinfilmNative) navigator.serviceWorker.register('sw.js');
window.goBack = () => { const d = document.querySelector('dialog'); if (d) { d.close(); return true; } if (S.back) { S.back(); return true; } return false; };
const again = await engine.resume?.();
again?.film ? making(null, null) : again?.clips?.length ? gather(again.clips) : home();
