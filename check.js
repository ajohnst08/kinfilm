// "Will Kinfilm work here, and is the privacy lock really on?" in plain words.
import { WebEngine } from './engine.js';
const list = document.getElementById('l'), ask = async f => { try { return !!await f(); } catch { return false; } }; let all = true;
const row = (ok, yes, no) => { all &&= ok; const li = document.createElement('li'), b = document.createElement('b'); li.className = ok ? '' : 'no'; b.textContent = ok ? 'Yes' : 'No'; li.append(b, ok ? yes : no); list.append(li); };
const e = new WebEngine();
row(await ask(async () => (await VideoEncoder.isConfigSupported({ codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 1.1e7, framerate: 30 })).supported || (await VideoEncoder.isConfigSupported({ codec: 'avc1.42001f', width: 720, height: 1280, bitrate: 6e6, framerate: 30 })).supported), 'It can make movies', 'It can’t make movies. Try updating the phone.');
row(await ask(async () => (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 })).supported), 'It can make sound', 'It can’t make sound. On an iPhone, iOS 26 or later is needed.');
row(await ask(async () => (await VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L123.B0' })).supported), 'It can read iPhone videos', 'It can’t read iPhone videos (HEVC)');
row(await ask(async () => { await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true }); return true; }), 'It can save movies here', 'It can’t save movies. Private Browsing can cause this.');
const pageLocked = await new Promise(ok => { const t = setTimeout(() => ok(false), 4000); document.addEventListener('securitypolicyviolation', () => { clearTimeout(t); ok(true); }, { once: true }); fetch('https://lock-test.invalid/', { mode: 'no-cors' }).catch(() => {}); });
row(pageLocked, 'The page is locked: this browser refuses to send anything out', 'The page’s privacy lock isn’t working in this browser');
let w = {}; const ran = await ask(async () => (w = await e.lockCheck())); row(ran && w.browser, 'The part that handles videos is locked too', ran ? 'The browser’s lock doesn’t cover the part that handles videos' : 'The part that handles videos couldn’t start');
if (ran) row(w.tools, 'Its tools for connecting are switched off as well', 'Its tools for connecting are still there');
document.getElementById('t').textContent = all ? 'This phone is ready' : 'Something needs attention'; document.getElementById('v').textContent = navigator.userAgent; window.__checked = [...list.children].map(x => x.textContent);
