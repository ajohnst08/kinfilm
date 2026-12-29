// "Will Kinfilm work here, and is the privacy lock really on?" in plain words.
import { WebEngine } from './engine.js';
const list = document.getElementById('l'), notes = [], ask = async (n, f) => { try { const r = await f(); if (!r) notes.push(`${n}: no`); return !!r; } catch (e) { notes.push(`${n}: ${e?.name ?? 'Error'}, ${String(e?.message ?? e).slice(0, 90)}`); return false; } }; let all = true;
const row = (ok, yes, no) => { all &&= ok; const li = document.createElement('li'), b = document.createElement('b'); li.className = ok ? '' : 'no'; b.textContent = ok ? 'Yes' : 'No'; li.append(b, ok ? yes : no); list.append(li); };
const e = new WebEngine();
row(await ask('video', async () => (await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 1.1e7, framerate: 30 })).supported || (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 720, height: 1280, bitrate: 6e6, framerate: 30 })).supported), 'It can make movies', 'It can’t make movies. Try updating the phone.');
row(await ask('sound', async () => (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 })).supported), 'It can make sound', 'It can’t make sound. On an iPhone, iOS 26 or later is needed.');
row(await ask('hevc', async () => (await VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L123.B0' })).supported), 'It can read iPhone videos', 'It can’t read iPhone videos (HEVC)');
const folder = await ask('folder', async () => { await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true }); return true; });
row(folder, 'It can save movies here', 'It can’t keep movies here after you close it. Is this a Private tab? You can still make one and save it to Photos.');
const pageLocked = await fetch('data:text/plain,open').then(() => false, () => true);
row(pageLocked, 'The page is locked: this browser refuses to send anything out', 'The page’s privacy lock isn’t working in this browser');
let w = {}; const ran = await ask('worker', async () => (w = await e.lockCheck())); if (e.why) notes.push(`locked start: ${e.why}`); if (ran && !w.browser) notes.push('worker lock: open'); row(ran && w.browser, 'The part that handles videos is locked too', ran ? 'The browser’s lock doesn’t cover the part that handles videos' : 'The part that handles videos couldn’t start');
if (ran) row(w.tools, 'Its tools for connecting are switched off as well', 'Its tools for connecting are still there');
document.getElementById('t').textContent = all ? 'This phone is ready' : 'Something needs attention'; document.getElementById('v').textContent = [...notes, navigator.userAgent].join(' • '); window.__checked = [...list.children].map(x => x.textContent);
