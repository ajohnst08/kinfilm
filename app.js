// The screens. The same file runs in browsers and inside the Android app; only
// the engine underneath differs (engine.js or native.js).
import { WebEngine } from './engine.js';
import { chapters, charm, cover, lengths, plan as makePlan, straighten } from './planner.js';
import { get, put } from './store.js';

const engine = window.KinfilmNative ? new (await import('./native.js')).NativeEngine() : new WebEngine();
const $ = document.getElementById('app'), toastEl = document.getElementById('toast');

// What the person said about particular clips, remembered for next time: clip id -> 'out' or 'keep'
const said = await get('prefs', 'said') ?? {};
const saidIs = word => new Set(Object.keys(said).filter(id => said[id] === word));
const S = {
  clips: [],                                  // the videos being worked on: { id, name, rec?, thumb?, bad? }
  out: saidIs('out'),                         // clips the person left out
  keep: saidIs('keep'),                       // clips the person put in
  seconds: null,                              // the length asked for: 0 for everything, null for the usual one
  child: await get('prefs', 'child') ?? {},   // { name, birth }
  turns: await get('prefs', 'turns') ?? {},   // clip id -> quarter turns the person chose
  edits: new Map(),                           // movie id -> what has been taken out of it so far
  back: null,                                 // what the back button does on this screen
  paused: false,                              // "Stop for now" was pressed
};

// --- small helpers

// Builds part of a screen: h('button', { class: 'btn', onclick }, 'Label')
function h(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k in e && k !== 'list') e[k] = v;
    else e.setAttribute(k, v);
  }
  e.append(...kids.flat(9).filter(k => k != null && k !== false));
  return e;
}
function svg(path) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS(s.namespaceURI, 'path');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  for (const [k, v] of Object.entries({ d: path, fill: 'none', stroke: 'currentColor', 'stroke-width': '2.2', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' })) p.setAttribute(k, v);
  s.append(p);
  return s;
}
const I = {
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3', back: 'M15 5l-7 7 7 7', x: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14',
  share: 'M12 15V4M8 7.5L12 3.5l4 4M6 12v8h12v-8', play: 'M8 5.5v13l10.5-6.5z', edit: 'M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4', save: 'M12 4v11M8 11.5l4 4 4-4M5 19.5h14',
};

// Pictures held in memory need a link before they can be shown. Each gets one,
// and links to pictures no longer on the screen are let go.
const links = new Map();                     // the picture (or a link made elsewhere) -> its link
const url = picture => {
  if (typeof picture === 'string' || !picture) return picture ?? '';
  if (!links.has(picture)) links.set(picture, URL.createObjectURL(picture));
  return links.get(picture);
};
const keepLink = link => { if (link.startsWith('blob:')) links.set(link, link); return link; };
const letGo = link => { for (const [key, held] of links) if (held === link) { URL.revokeObjectURL(held); links.delete(key); } };
function show(...kids) {
  $.replaceChildren(...kids.flat(9).filter(Boolean));
  scrollTo(0, 0);
  const onScreen = new Set([...$.querySelectorAll('img,video')].flatMap(e => [e.src, e.poster]));
  for (const [key, link] of links) if (!onScreen.has(link)) { URL.revokeObjectURL(link); links.delete(key); }
}

// A sheet over the screen. Tapping outside it closes it; `closed` runs when it has.
function popup(label, kids, closed) {
  const d = h('dialog', { 'aria-label': label }, h('div', { class: 'in stack' }, kids));
  d.addEventListener('close', () => { d.remove(); closed?.(); });
  d.addEventListener('click', e => e.target === d && d.close());
  document.body.append(d);
  d.showModal();
}
const closeSheet = e => e.currentTarget.closest('dialog').close();

const ipad = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);   // iPads say they are Macs
const device = ipad ? 'iPad' : 'phone';
const tryFolder = !engine.canScan && new URLSearchParams(location.search).has('folder');   // on trial: only at the address ending in ?folder
function toast(text) {
  toastEl.textContent = text;
  toastEl.classList.add('on');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => toastEl.classList.remove('on'), 3800);
}
function howLong(seconds) {
  const s = Math.round(seconds);
  if (s < 60) return `${s} seconds`;
  if (s < 600) return `${Math.floor(s / 60)} min ${s % 60 ? `${s % 60} sec` : ''}`.trim();
  return `${Math.round(s / 60)} minutes`;
}
const clock = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const month = t => new Date(t).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const lock = () => h('p', { class: 'lock' }, svg(I.lock), `Your videos never leave this ${device}.`);
// The bar along the top: a back button (which the phone's own back button also uses), or the name.
function bar(back, right) {
  S.back = back ?? null;
  const left = back
    ? h('button', { class: 'icon', 'aria-label': 'Back', onclick: back }, svg(I.back))
    : h('div', { class: 'brand' }, h('img', { src: 'icons/icon.svg', alt: '' }), 'Kinfilm');
  return h('div', { class: 'bar' }, left, right ?? h('span'));
}
// About how long is left, in seconds, once there is enough to tell. `p` is how far along, 0 to 1.
function timeLeft(started, p0, p) {
  const seconds = (Date.now() - started) / 1000;
  return p - p0 > 0.04 && seconds > 6 ? seconds / (p - p0) * (1 - p) : null;
}
const byMonth = items => {
  const groups = new Map();
  for (const x of items) {
    const k = month(x.t);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(x);
  }
  return groups;
};
const child = () => ({ birth: S.child.birth && S.child.birth + 'T12:00', name: S.child.name });

// --- home

async function home() {
  S.back = null;
  S.seconds = null;
  const problem = await engine.check();
  if (problem) return cannotRun(problem);
  const movies = await engine.movies();
  const birthday = h('button', { class: 'pill', onclick: settings }, S.child.name || 'Add a birthday');
  const movieTile = m => h('button', { class: 'movie', onclick: () => watch(m) }, h('img', { src: url(m.poster), alt: '' }), h('span', {}, m.title, h('small', {}, howLong(m.seconds))));
  const top = movies.length
    ? h('div', { class: 'stack' }, h('h1', {}, 'Your movies'), h('div', { class: 'movies' }, movies.map(movieTile)))
    : h('div', { class: 'stack mid' },
      h('div', { class: 'gap' }),
      h('img', { class: 'hero', src: 'icons/hero.svg', alt: '' }),
      h('h1', {}, 'All those videos, one lovely movie'),
      h('p', { class: 'soft' }, 'Kinfilm finds the faces, giggles and little voices in your videos and puts the best bits together.'));
  show(bar(null, birthday), top, h('div', { class: 'grow gap' }),
    h('div', { class: 'stack foot' },
      h('button', { class: 'btn main', onclick: start }, movies.length ? 'Make a new movie' : 'Make a movie'),
      tryFolder && h('button', { class: 'btn', onclick: () => start(true) }, 'Choose a folder'),
      !engine.canScan && h('p', { class: 'soft small mid' }, `Start with 10 or 20 videos and add more while it works. Your ${device} copies them before the gallery closes. Nothing is uploaded.`),
      toHomeScreen(),
      lock()));
}

function cannotRun(problem) {
  const old = problem === 'old';
  show(bar(), h('div', { class: 'grow stack mid' },
    h('div', { class: 'gap' }),
    h('h1', {}, old ? `This ${device} needs an update first` : 'Please open the secure link'),
    h('p', { class: 'soft' }, old
      ? 'On an iPhone or iPad, open Settings, then General, then Software Update, and install version 26 or later. Then come back here.'
      : 'The address should start with https.')));
}

// iPhones and iPads keep an app's movies safe only once it is on the Home Screen,
// and what was made in Safari doesn't move there, so it's offered from the start.
function toHomeScreen() {
  if (navigator.standalone || !(ipad || /iPhone/.test(navigator.userAgent))) return null;
  const steps = () => popup('Add to Home Screen', [
    h('h2', {}, 'Add Kinfilm to your Home Screen'),
    h('p', { class: 'soft' }, 'It opens like any other app and keeps your movies in one place.'),
    h('ol', { class: 'steps' },
      h('li', {}, h('span', {}, 'Tap Share ', svg(I.share), ' in Safari. If you don’t see it, tap the three dots first.')),
      h('li', {}, h('span', {}, 'Scroll down and choose Add to Home Screen.')),
      h('li', {}, h('span', {}, 'From then on, open Kinfilm from its new icon.'))),
    h('p', { class: 'soft small' }, 'Movies you’ve already made here stay in Safari, so save those to Photos first.'),
    h('button', { class: 'btn', onclick: closeSheet }, 'Got it'),
  ]);
  return h('button', { class: 'btn plain', onclick: steps }, svg(I.plus), 'Add to Home Screen');
}

function settings() {
  const name = h('input', { type: 'text', value: S.child.name ?? '', autocomplete: 'off', maxLength: 24 });
  const birth = h('input', { type: 'date', value: S.child.birth ?? '' });
  const save = async () => {
    S.child = { name: name.value.trim(), birth: birth.value };
    await put('prefs', 'child', S.child);
    toast('Saved');
    home();
  };
  show(bar(home), h('div', { class: 'stack' },
    h('h1', {}, 'Show their age'),
    h('p', { class: 'soft' }, 'Optional. Add a child’s birthday and the movie will say how old they are as the months go by.'),
    h('label', { class: 'field' }, 'Name', name),
    h('label', { class: 'field' }, 'Birthday', birth),
    h('div', {}),
    h('button', { class: 'btn main', onclick: save }, 'Save'),
    lock()),
  h('div', { class: 'grow gap' }),
  h('button', { class: 'btn plain', onclick: credits }, 'Credits'));
}

// The free components and models Kinfilm is built from, and their licences.
async function credits() {
  const text = await fetch('credits.txt').then(r => r.ok ? r.text() : '', () => '');
  show(bar(settings), h('div', { class: 'stack' },
    h('h1', {}, 'Credits'),
    h('pre', { class: 'credits' }, text || 'The list couldn’t be opened.')));
}

// --- gathering the videos

async function start(folder) {
  navigator.storage?.persist?.();
  if (engine.canScan) return engine.choose({ h, show, bar, home, go: gather, lock, toast });
  const files = await engine.pick(folder === true);
  if (files.length) gather(await engine.adopt(files));
  else if (folder === true) toast('No videos found in that folder.');
}

// More videos on top of the ones already here. iPhones hand a batch over only when
// every video in it is ready, so small batches get the work started sooner.
async function addMore() {
  const have = new Set(S.clips.map(c => c.id)), more = (await engine.adopt(await engine.pick())).filter(c => !have.has(c.id));
  S.clips = [...S.clips, ...more];
  return more.filter(c => !c.rec && !c.bad);
}

async function gather(clips) {
  S.clips = clips;
  const todo = clips.filter(c => !c.rec && !c.bad);
  if (todo.length) await watching(todo);
  if (S.clips.some(c => c.rec)) review();
  else {
    if (!S.paused) toast(`Those files didn’t have any video this ${device} can open.`);
    home();
  }
  S.paused = false;
}

// The analyzing screen, while `todo` are watched (and any added meanwhile).
async function watching(todo) {
  const stopper = new AbortController(), started = Date.now(), R = 97, C = 2 * Math.PI * R;
  const ring = h('div', { class: 'ring' }), face = h('img', { alt: '', src: '' }), title = h('h1', {}, 'Analyzing your videos');
  const line = h('p', { class: 'soft' }, 'Getting ready…'), left = h('p', { class: 'soft small' }, '\u00a0');
  const aloud = h('p', { class: 'unseen', 'aria-live': 'polite' });   // for screen readers, now and then
  ring.innerHTML = `<svg viewBox="0 0 208 208"><circle cx="104" cy="104" r="${R}"/><circle cx="104" cy="104" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C}"/></svg>`;
  ring.append(h('div', { class: 'face' }, face));
  const arc = ring.querySelectorAll('circle')[1];
  let pictured = false, p0 = null, smiles = 0, giggles = 0, adding = null, before = 0, total = todo.length, toldAloud = 0;
  const queue = [], stopped = new Promise(ok => stopper.signal.addEventListener('abort', ok, { once: true }));
  const picture = blob => {
    pictured = true;
    const was = face.src;
    face.src = url(blob);
    if (was && was !== face.src) letGo(was);
    face.style.animation = 'none';             // start the fade-in again
    void face.offsetWidth;
    face.style.animation = '';
  };
  const addWhileWorking = async () => {
    if (adding) return;
    adding = addMore().catch(() => []);
    const got = await adding;
    adding = null;
    queue.push(...got);
    total += got.length;
    if (got.length) toast(`${got.length} more added`);
  };
  const more = !engine.canScan && h('button', { class: 'btn slim', onclick: addWhileWorking }, svg(I.plus), 'Add more videos');
  const stop = () => { S.paused = true; stopper.abort(); };
  show(bar(),
    h('div', { class: 'grow stack mid' }, h('div', { class: 'gap' }), ring, h('div', {}), title, line, left, aloud),
    h('div', { class: 'stack' },
      h('p', { class: 'note mid' }, engine.background ? 'You can close the app. It will tell you when it’s ready.' : 'Please keep this screen open. If you have to stop, it will remember where it was.'),
      h('div', { class: more ? 'pair' : '' }, h('button', { class: 'btn plain', onclick: stop }, 'Stop for now'), more),
      lock()));

  const progress = batch => (q, done, n) => {
    if (engine.background) total = n;
    const p = Math.min(1, engine.background ? q : (before + q * batch.length) / total), finished = before + done;
    p0 ??= p;
    arc.setAttribute('stroke-dashoffset', C * (1 - p));
    line.textContent = `${Math.min(total, finished + 1)} of ${total}`;
    if (finished - toldAloud >= 10) { toldAloud = finished; aloud.textContent = `${finished} of ${total} done`; }
    const r = timeLeft(started, p0, p);
    if (r != null) left.textContent = r < 50 ? 'Less than a minute left' : `About ${plural(Math.max(1, Math.round(r / 60)), 'minute')} left`;
  };
  const each = c => {
    if (!c.rec) return;
    if (c.thumb) picture(c.thumb);
    if (Math.max(...c.rec.happy) > 0.6) smiles++;
    if (Math.max(...c.rec.laugh) > 0.25) giggles++;
    if (smiles + giggles) title.textContent = [smiles && plural(smiles, 'smile'), giggles && plural(giggles, 'giggle')].filter(Boolean).join(' and ') + ' so far';
  };
  await engine.awake?.(true);
  try {
    for (let batch = todo; batch.length && !S.paused; batch = queue.splice(0)) {
      const now = pictured ? null : c => pictured || picture(c.thumb);   // something to see until the first one is finished
      await engine.measure(batch, { signal: stopper.signal, now, progress: progress(batch), each });
      before += batch.length;
      if (adding && !S.paused) {
        line.textContent = 'Waiting for the videos you’re adding…';
        left.textContent = '\u00a0';
        await Promise.race([adding, stopped]);
        await 0;
      }
    }
  } finally {
    await engine.awake?.(false);
  }
  if (S.paused) S.clips = S.clips.filter(c => c.rec);
}

// --- choosing

const turnOf = c => S.turns[c.id] ?? (c.rec ? straighten(c.rec) : 0);      // quarter turns clockwise, for clips filmed sideways
const WHY = { nobody: 'No people in these', retake: 'Another take was better', short: 'Very short', edited: 'You already have an edited copy', you: 'You left these out', fit: 'Didn’t fit this length' };

// The movie as it stands: the plan, whether it should be upright, and why each clip that isn't in it is out.
function current(seconds = S.seconds) {
  const recs = S.clips.filter(c => c.rec).map(c => c.rec), by = new Map(S.clips.map(c => [c.id, c]));
  const p = makePlan(recs, { seconds, out: S.out, keep: S.keep, ...child() });
  for (const m of p.moments) m.turn = turnOf(by.get(m.id));
  const upright = m => { const r = by.get(m.id).rec; return (r.h > r.w) !== (m.turn % 2 === 1); };
  const tall = p.moments.filter(upright).length >= p.moments.length / 2;
  const used = new Set(p.moments.map(m => m.id)), left = {};
  for (const r of recs) if (!used.has(r.id)) (left[p.why.get(r.id) ?? 'fit'] ??= []).push(r.id);
  return { ...p, tall, by, left };
}

// One clip in a grid. on: it's in the movie. at: when it comes up, in seconds.
function clipTile(c, { on, at, swap, play }) {
  const when = c.rec ? new Date(c.rec.t).toLocaleString(undefined, { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
  return h('div', { class: 'tile' + (on ? '' : ' out') },
    h('button', { 'aria-label': `Play the clip from ${when}`, onclick: play }, h('img', { src: url(c.thumb), alt: '', loading: 'lazy', class: `turn${turnOf(c)}` })),
    at != null && h('span', { class: 'at' }, clock(at)),
    h('button', { class: 'flip', 'aria-label': on ? 'Leave it out' : 'Put it in the movie', onclick: swap }, h('i', {}, svg(on ? I.x : I.plus))));
}

function review() {
  const count = S.clips.filter(c => c.rec).length, y = scrollY, wasOpen = document.querySelector('details')?.open;
  const full = current(0).seconds, { fits, usual } = lengths(full);
  if (S.seconds == null) S.seconds = usual;
  if (S.seconds >= full) S.seconds = 0;
  const p = current();
  const tile = (id, m) => {
    const c = p.by.get(id), swap = () => flip(id, !m);
    return clipTile(c, { on: !!m, swap, play: () => preview(c, m, { swap, redraw: review }) });
  };

  const top = h('div', { class: 'stack' },
    h('h1', {}, p.moments.length ? `Your movie is ${howLong(p.seconds)}` : 'Nothing picked yet'),
    h('p', { class: 'soft' }, `${plural(p.moments.length, 'moment')} from ${plural(count, 'video')}. Tap a picture to watch it, or the X to leave it out.`),
    p.extra > 0 && h('p', { class: 'note' }, `There wasn’t much to choose from, so ${p.extra === 1 ? 'one clip is' : `${p.extra} clips are`} here that would usually be left out, like a second take of the same thing.`));
  const lengthNow = S.seconds && !fits.includes(S.seconds) ? `About ${plural(S.seconds / 60, 'minute')}. Change` : 'Choose another length';
  const howLongChips = fits.length > 0 && h('div', { class: 'stack' },
    h('div', { class: 'chips', role: 'group', 'aria-label': 'How long' }, [...fits, 0].map(s =>
      h('button', { 'aria-pressed': String(S.seconds === s), onclick: () => { S.seconds = s; review(); } }, s ? `${s / 60} min` : 'All the best'))),
    full >= 180 && h('button', { class: 'btn plain slim', onclick: () => chooseLength(full) }, lengthNow));
  const months = [...byMonth(p.moments)].map(([name, ms]) => [h('div', { class: 'month' }, h('h2', {}, name)), h('div', { class: 'grid' }, ms.map(m => tile(m.id, m)))]);

  // What's left out, under a heading that opens. Built only once it's open: there can be hundreds.
  const leftCount = Object.values(p.left).reduce((s, ids) => s + ids.length, 0);
  const leftOut = leftCount > 0 && h('details', { open: wasOpen }, h('summary', {}, `Left out (${leftCount})`));
  if (leftOut) {
    const groups = () => Object.entries(p.left).map(([why, ids]) => [h('div', { class: 'month' }, h('span', { class: 'soft' }, WHY[why])), h('div', { class: 'grid' }, ids.map(id => tile(id)))]);
    const fill = () => { if (leftOut.open && leftOut.childElementCount === 1) leftOut.append(...groups().flat()); };
    leftOut.addEventListener('toggle', fill);
    fill();
  }

  const addMoreHere = async () => {
    const before = S.clips.length;
    await addMore();
    if (S.clips.length > before) gather(S.clips);
  };
  show(bar(home), top, h('div', { class: 'gap' }), howLongChips, months, leftOut, h('div', { class: 'grow' }),
    h('div', { class: 'foot' },
      h('button', { class: 'btn main', disabled: !p.moments.length, onclick: () => make(p, { back: review }) }, 'Make my movie'),
      !engine.canScan && h('button', { class: 'btn plain', onclick: addMoreHere }, svg(I.plus), 'Add more videos')));
  scrollTo(0, y);
}

// Any length, in whole minutes. full: how long it would be with everything in.
function chooseLength(full) {
  const most = Math.max(2, Math.floor(full / 60)), says = h('h2', { class: 'mid', 'aria-live': 'polite' });
  const tell = () => { says.textContent = `About ${plural(+slider.value, 'minute')}`; };
  const slider = h('input', { type: 'range', min: 1, max: most, step: 1, 'aria-label': 'Minutes', oninput: tell });
  slider.value = String(Math.min(most, Math.max(1, Math.round((S.seconds || full) / 60))));
  tell();
  const use = e => { S.seconds = slider.value * 60; closeSheet(e); review(); };
  popup('Choose a length', [
    says, slider,
    h('p', { class: 'soft small mid' }, `Everything worth keeping comes to ${howLong(full)}.`),
    h('button', { class: 'btn main', onclick: use }, 'Use this length'),
    h('button', { class: 'btn plain', onclick: closeSheet }, 'Close'),
  ]);
}

// Leaves a clip out (add: false) or puts it in (add: true), and remembers that for next time.
// A clip the person had left out goes back to normal if that is enough to bring it back.
function flip(id, add) {
  const theyLeftItOut = S.out.has(id);
  S.out.delete(id);
  S.keep.delete(id);
  delete said[id];
  if (!add) { S.out.add(id); said[id] = 'out'; }
  else if (!theyLeftItOut || !current().moments.some(m => m.id === id)) { S.keep.add(id); said[id] = 'keep'; }
  put('prefs', 'said', said);
  review();
  toast(!add ? 'Left out from now on. It’s at the bottom if you change your mind.' : theyLeftItOut ? 'Put back' : 'Added');
}

// Watches one clip. m: the part that's in the movie, if it is. swap: take it out or put it in. redraw: after it has been turned.
function preview(c, m, { on = !!m, swap, redraw }) {
  const own = !!engine.playClip;                    // Android plays it full screen instead
  const src = own ? '' : engine.clipURL(c.id), a = m?.a ?? (own ? 0 : c.rec.thumbAt ?? 0), b = m?.b ?? c.rec.dur;
  const video = own
    ? h('img', { src: url(c.thumb), alt: '' })
    : h('video', { src: `${src}#t=${a.toFixed(2)}`, playsInline: true, autoplay: true, onclick: () => video.paused ? video.play() : video.pause() });
  const frame = h('div', { class: 'frame' }, video, own && h('button', { class: 'go', 'aria-label': 'Play', onclick: () => engine.playClip(c, a, b, turnOf(c)) }, h('i', {}, svg(I.play))));
  const pose = () => {                              // the frame takes the clip's shape, as turned
    const t = turnOf(c), side = t % 2, r = c.rec, w = side ? r.h : r.w, k = side ? r.w : r.h;
    frame.style.aspectRatio = `${w} / ${k}`;
    frame.style.width = `min(100%, calc(56dvh * ${(w / k).toFixed(4)}))`;
    video.className = `turn${t}`;
    video.style.width = side ? `${k / w * 100}%` : '100%';
  };
  pose();
  if (!own) video.addEventListener('timeupdate', () => { if (m && video.currentTime > b) video.currentTime = a; });   // loop the part in the movie
  let turned = false;
  const turn = async () => {
    S.turns[c.id] = (turnOf(c) + 1) % 4;
    turned = true;
    pose();
    await put('prefs', 'turns', S.turns);
  };
  const when = new Date(c.rec.t).toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  popup('Clip', [
    frame,
    h('p', { class: 'soft mid small' }, when),
    h('button', { class: 'btn' + (on ? '' : ' main'), onclick: e => { closeSheet(e); swap(); } }, on ? 'Leave this one out' : 'Put it in the movie'),
    h('div', { class: 'pair' }, h('button', { class: 'btn plain', onclick: turn }, 'Turn it'), h('button', { class: 'btn plain', onclick: closeSheet }, 'Close')),
  ], () => {
    video.pause?.();
    if (src?.startsWith('blob:')) URL.revokeObjectURL(src);
    if (turned) redraw();
  });
}

// --- making and watching

// p: the plan. old: the movie this one replaces, if any. gone: what was taken out of it. back: where to go if it can't be made.
async function make(p, { old, gone, back }) {
  const a = p.moments[0].t, z = p.moments.at(-1).t, first = month(a), last = month(z), years = new Date(a).getFullYear() !== new Date(z).getFullYear();
  const title = first === last ? first : `${new Date(a).toLocaleDateString(undefined, { month: 'long', ...(years && { year: 'numeric' }) })} to ${last}`;
  const otherCovers = new Set((await engine.movies()).filter(m => m.id !== old?.id).map(m => m.posterId));
  const best = cover(p.moments, otherCovers, old?.posterId);
  return making({ ...p, replaces: old }, { title, poster: p.by.get(best.id).thumb, posterId: best.id, count: p.moments.length, gone }, back);
}

// The screen while a movie is put together. With no plan, it is one already being made in the background.
async function making(p, meta, back = home) {
  const stopper = new AbortController(), started = Date.now(), meter = h('h1', {}, '0%'), left = h('p', { class: 'soft' }, '\u00a0');
  show(bar(),
    h('div', { class: 'grow stack mid' },
      h('div', { class: 'gap' }),
      h('div', { class: 'ring' }, h('div', { class: 'face' }, h('img', { src: meta ? url(meta.poster) : 'icons/icon.svg', alt: '' }))),
      h('p', { class: 'soft' }, 'Putting your movie together'), meter, left),
    h('div', { class: 'stack foot' },
      h('p', { class: 'note mid' }, engine.background ? 'You can close the app. It will tell you when it’s ready.' : 'Please keep this screen open until it’s done.'),
      h('button', { class: 'btn plain', onclick: () => stopper.abort() }, 'Cancel')));
  let p0 = null;
  const progress = x => {
    p0 ??= x;
    meter.textContent = `${Math.round(x * 100)}%`;
    const r = timeLeft(started, p0, x);
    if (r != null) left.textContent = r < 50 ? 'Nearly there' : `About ${Math.round(r / 60) || 1} min left`;
  };
  await engine.awake?.(true);
  try {
    watch(await engine.film(p, meta, { signal: stopper.signal, progress }), true);
  } catch (e) {
    console.warn(e, e.detail);
    back();
    toast(e.message === 'stopped' ? 'Stopped'
      : e.message === 'no-room' ? `Not enough free space on this ${device} for that movie. Try a shorter one.`
        : 'Something went wrong making the movie. Please try again.');
  } finally {
    await engine.awake?.(false);
  }
}

async function watch(m, fresh) {
  const own = !!engine.play, link = own ? '' : keepLink(await engine.movieURL(m));
  let sure = false;
  const remove = async () => {
    if (!sure) { sure = true; deleteButton.textContent = 'Tap again to delete this movie'; return; }
    await engine.remove(m);
    toast(engine.background ? 'Deleted. Your videos, and any copy you saved, are untouched.' : 'Movie deleted. Your videos are untouched.');
    home();
  };
  const deleteButton = h('button', { class: 'btn plain', onclick: remove }, 'Delete this movie');
  const shareIt = async () => { if (await engine.share(m)) toast('Done'); };

  // Android: saving to the gallery is a button of its own, which then opens the saved copy.
  const note = h('p', { class: 'soft small mid' }), keep = own && h('button', { class: 'btn main' });
  const draw = state => {
    keep.disabled = state === 'busy';
    keep.replaceChildren(svg(I.save), state === 'yes' ? 'See it in your gallery' : state === 'busy' ? 'Saving…' : 'Save to your gallery');
    note.textContent = state === 'yes' ? 'Saved in your gallery, in a folder called Kinfilm.' : 'Saving puts a copy in your gallery, in a folder called Kinfilm.';
    keep.onclick = async () => {
      if (state === 'yes') {
        if (!engine.view(m)) { draw('no'); toast('That copy isn’t there any more. You can save it again.'); }
        return;
      }
      draw('busy');
      const ok = await engine.save(m);
      draw(ok ? 'yes' : 'no');
      toast(ok ? 'Saved to your gallery' : 'It couldn’t be saved. Your phone may be low on space.');
    };
  };
  if (own) {
    const state = engine.saveState(m);
    draw(state);
    if (state === 'busy') keep.onclick();           // still saving from before: wait for it
  }

  const picture = own
    ? h('div', { class: 'frame still' + (m.tall === false ? ' wide' : '') }, h('img', { src: url(m.poster), alt: '' }),
      h('button', { class: 'go', 'aria-label': 'Play the movie', onclick: () => engine.play(m) }, h('i', {}, svg(I.play))))
    : h('video', { src: link, controls: true, playsInline: true, poster: url(m.poster) });
  const afterword = own ? note : h('p', { class: 'soft small mid' }, m.blob
    ? 'Save it before you close this page. It can’t be kept here, which usually means this is a Private tab. Choose Save Video.'
    : 'To keep it with your photos, choose Save Video.');
  show(bar(home), h('div', { class: 'stack done' },
    h('h1', {}, fresh ? 'Your movie is ready' : m.title),
    picture,
    h('p', { class: 'soft mid' }, `${fresh ? m.title + ', ' : ''}${howLong(m.seconds)}`),
    keep,
    h('button', { class: own ? 'btn' : 'btn main', onclick: shareIt }, svg(I.share), own ? 'Share' : 'Save or share'),
    engine.canChange(m) && h('button', { class: 'btn', onclick: () => change(m) }, svg(I.edit), 'Change this movie'),
    afterword,
    deleteButton));
}

// --- changing a finished movie
// Only what is taken out or put back changes. Nothing is chosen again, so the rest stays as it was.
async function change(m) {
  const by = new Map((await engine.recall(m)).filter(c => c.rec).map(c => [c.id, c]));
  const key = x => `${x.id}@${x.a}`, wasOut = new Set((m.gone ?? []).map(key)), lengthOf = x => x.len ?? x.b - x.a;
  let at = 0;
  const inMovie = m.moments.map(x => { const placed = { ...x, at }; at += lengthOf(x); return placed; });
  const lost = m.moments.filter(x => !by.has(x.id)).length;
  const items = [...inMovie, ...(m.gone ?? [])].filter(x => by.has(x.id))
    .map(x => ({ ...x, t: by.get(x.id).rec.t, value: x.value || charm(by.get(x.id).rec) }))
    .sort((x, y) => x.t - y.t || x.a - y.a);
  if (!S.edits.has(m.id)) S.edits.set(m.id, new Set(wasOut));
  const cut = S.edits.get(m.id);                    // kept until the page closes, so leaving this screen loses nothing

  const remake = (keep, gone, seconds) => {
    const moments = chapters(keep.map(({ id, t, a, b, value }) => ({ id, t, a, b, value, turn: turnOf(by.get(id)) })), child());
    const gonePlain = gone.map(({ id, a, b, value, turn, len }) => ({ id, a, b, value, turn, len }));
    make({ moments, seconds, tall: m.tall !== false, by }, { old: m, gone: gonePlain, back: () => change(m) });
  };
  const draw = () => {
    const y = scrollY, wasOpen = document.querySelector('details')?.open;
    const keep = items.filter(x => !cut.has(key(x))), gone = items.filter(x => cut.has(key(x))), seconds = keep.reduce((s, x) => s + lengthOf(x), 0);
    const unchanged = items.every(x => cut.has(key(x)) === wasOut.has(key(x)) && (cut.has(key(x)) || turnOf(by.get(x.id)) === (x.turn ?? 0)));
    const tile = x => {
      const c = by.get(x.id), on = !cut.has(key(x));
      const swap = () => {
        if (on) cut.add(key(x)); else cut.delete(key(x));
        draw();
        toast(on ? 'Taken out. It’s at the bottom if you change your mind.' : 'Put back');
      };
      return clipTile(c, { on, at: x.at, swap, play: () => preview(c, x, { on, swap, redraw: draw }) });
    };
    show(bar(() => watch(m)),
      h('div', { class: 'stack' },
        h('h1', {}, 'Change this movie'),
        h('p', { class: 'soft' }, 'Tap the X to take a clip out, or its picture to watch it. The times show where each one comes up in the movie.'),
        lost > 0 && h('p', { class: 'note' }, `${lost > 1 ? `${lost} clips are` : '1 clip is'} no longer on this ${device}, so a remake will leave ${lost > 1 ? 'them' : 'it'} out.`)),
      [...byMonth(keep)].map(([name, xs]) => [h('div', { class: 'month' }, h('h2', {}, name)), h('div', { class: 'grid' }, xs.map(tile))]),
      gone.length > 0 && h('details', { open: wasOpen }, h('summary', {}, `Taken out (${gone.length})`), h('div', { class: 'grid' }, gone.map(tile))),
      h('div', { class: 'grow' }),
      h('div', { class: 'stack foot' },
        h('button', { class: 'btn main', disabled: unchanged || !keep.length, onclick: () => remake(keep, gone, seconds) }, unchanged ? 'Nothing changed yet' : `Remake it: ${howLong(seconds)}`),
        h('p', { class: 'soft small mid' }, `This replaces the movie in Kinfilm. ${engine.background ? 'A copy in your gallery stays' : 'One you saved to Photos stays'} as it is.`)));
    scrollTo(0, y);
  };
  draw();
  scrollTo(0, 0);
}

// --- starting up

window.__yl = { S, engine, gather, review, home, current };   // for testing
if ('serviceWorker' in navigator && location.hostname !== 'localhost' && !window.KinfilmNative) navigator.serviceWorker.register('sw.js');
// Android's back button: closes a sheet, or goes back a screen. -> whether there was anywhere to go
window.goBack = () => {
  const sheet = document.querySelector('dialog');
  if (sheet) { sheet.close(); return true; }
  if (S.back) { S.back(); return true; }
  return false;
};
const again = await engine.resume?.();             // Android: work still going on in the background
if (again?.film) making(null, null);
else if (again?.clips?.length) gather(again.clips);
else home();
