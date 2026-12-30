// "Will Kinfilm work here, and is the privacy lock really on?" in plain words.
// First it makes sure this device isn't holding an older copy of Kinfilm.
const VERSION = '9da9da76c1', CODE = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'engine.worker.js', 'guard.js', 'planner.js', 'dates.js', 'store.js', 'measure.js', 'sense.js', 'film.js'];
const device = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ? 'iPad' : 'phone', notes = []; document.title = `Check this ${device}`; document.getElementById('t').textContent = `Checking this ${device}…`; let all = true, live = null;
try {
  live = (await (await fetch('sw.js', { cache: 'no-store' })).text()).match(/VERSION = '([^']+)'/)?.[1];
  const old = (await caches.keys().catch(() => [])).filter(k => k !== live); if (live && old.length) { await Promise.all(old.map(k => caches.delete(k))); notes.push('cleared an older copy'); navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {}); }
  await Promise.all(CODE.map(f => fetch(f, { cache: 'no-cache' })));
} catch (e) { notes.push(`couldn’t look for updates: ${e?.message ?? e}`); }
if (live && live !== VERSION && !location.search) { location.replace(`${location.pathname}?${live}`); await new Promise(() => {}); }
const { WebEngine } = await import('./engine.js');

const list = document.getElementById('l'); let why = '';
const ask = async (n, f) => { why = ''; try { const r = await f(); if (!r) why = `${n}: not supported`; return !!r; } catch (e) { why = `${n}: ${e?.name ?? 'Error'}, ${String(e?.message ?? e).slice(0, 140)}`; return false; } };
const row = (ok, yes, no) => { all &&= ok; const li = document.createElement('li'), b = document.createElement('b'), t = document.createElement('span'); li.className = ok ? '' : 'no'; b.textContent = ok ? 'Yes' : 'No'; t.textContent = ok ? yes : no; if (!ok && why) { const s = document.createElement('small'); s.textContent = `Reason: ${why}`; t.append(s); } li.append(b, t); list.append(li); why = ''; };
const e = new WebEngine();
row(await ask('video', async () => (await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 1.1e7, framerate: 30 })).supported || (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 720, height: 1280, bitrate: 6e6, framerate: 30 })).supported), 'It can make movies', 'It can’t make movies. Try updating it.');
row(await ask('sound', async () => (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 })).supported), 'It can make sound', 'It can’t make sound. An iPhone or iPad needs version 26 or later.');
row(await ask('hevc', async () => (await VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L123.B0' })).supported), 'It can read iPhone videos', 'It can’t read iPhone videos (HEVC)');
const folder = await ask('folder', async () => { await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true }); return true; });
row(folder, 'It can save movies here', 'It can’t keep movies here after you close it. Is this a Private tab? You can still make one and save it to Photos.');
const pageLocked = await fetch('data:text/plain,open').then(() => false, () => true);
row(pageLocked, 'The page is locked: this browser refuses to send anything out', 'The page’s privacy lock isn’t working in this browser');
let w = {}; const ran = await ask('worker', async () => (w = await e.lockCheck())); if (ran && !w.browser) why = `lock: ${e.why ?? 'started, but open'}`;
row(ran && w.browser, 'The part that handles videos is locked too', ran ? 'The browser’s lock doesn’t cover the part that handles videos' : 'The part that handles videos couldn’t start');
if (ran) { row(w.tools, 'Its tools for connecting are switched off as well', 'Its tools for connecting are still there'); notes.push(w.proven ? 'lock test proven' : 'lock test unproven'); }
document.getElementById('t').textContent = all ? `This ${device} is ready` : 'Something needs attention'; document.getElementById('v').textContent = [`Version ${VERSION}`, ...notes, navigator.userAgent].join(' • '); window.__checked = [...list.children].map(x => x.textContent);
