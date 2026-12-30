// check.html: "Will Kinfilm work here, and is the privacy lock really on?" in plain words.
// First it makes sure this device isn't holding an older copy of Kinfilm.
const VERSION = '889527e93f';                        // tools/build_web.py stamps the real one
const CODE = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'engine.worker.js', 'guard.js', 'planner.js', 'dates.js', 'store.js', 'measure.js', 'sense.js', 'film.js'];
const ipad = /iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);   // iPads say they are Macs
const device = ipad ? 'iPad' : 'phone', heading = document.getElementById('t'), list = document.getElementById('l'), notes = [];
document.title = `Check this ${device}`;
heading.textContent = `Checking this ${device}…`;

// An older copy? Clear it, fetch the files afresh, and start again on the new one.
let live = null;
try {
  live = (await (await fetch('sw.js', { cache: 'no-store' })).text()).match(/VERSION = '([^']+)'/)?.[1];
  const old = (await caches.keys().catch(() => [])).filter(k => k !== live);
  if (live && old.length) {
    await Promise.all(old.map(k => caches.delete(k)));
    notes.push('cleared an older copy');
    navigator.serviceWorker?.getRegistration().then(r => r?.update()).catch(() => {});
  }
  await Promise.all(CODE.map(f => fetch(f, { cache: 'no-cache' })));
} catch (e) {
  notes.push(`couldn’t look for updates: ${e?.message ?? e}`);
}
if (live && live !== VERSION && !location.search) {
  location.replace(`${location.pathname}?${live}`);
  await new Promise(() => {});
}
const { WebEngine } = await import('./engine.js');

// ask: runs one check, remembering why it failed. row: shows the answer.
let allYes = true, reason = '';
async function ask(name, test) {
  reason = '';
  try {
    const yes = await test();
    if (!yes) reason = `${name}: not supported`;
    return !!yes;
  } catch (e) {
    reason = `${name}: ${e?.name ?? 'Error'}, ${String(e?.message ?? e).slice(0, 140)}`;
    return false;
  }
}
function row(yes, saysYes, saysNo) {
  allYes &&= yes;
  const li = document.createElement('li'), answer = document.createElement('b'), text = document.createElement('span');
  li.className = yes ? '' : 'no';
  answer.textContent = yes ? 'Yes' : 'No';
  text.textContent = yes ? saysYes : saysNo;
  if (!yes && reason) {
    const small = document.createElement('small');
    small.textContent = `Reason: ${reason}`;
    text.append(small);
  }
  li.append(answer, text);
  list.append(li);
  reason = '';
}

const canEncode = config => VideoEncoder.isConfigSupported(config).then(r => r.supported);
row(await ask('video', async () => await canEncode({ codec: 'avc1.640028', width: 1080, height: 1920, bitrate: 1.1e7, framerate: 30 }) || await canEncode({ codec: 'avc1.42001f', width: 720, height: 1280, bitrate: 6e6, framerate: 30 })),
  'It can make movies', 'It can’t make movies. Try updating it.');
row(await ask('sound', async () => (await AudioEncoder.isConfigSupported({ codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 160000 })).supported),
  'It can make sound', 'It can’t make sound. An iPhone or iPad needs version 26 or later.');
row(await ask('hevc', async () => (await VideoDecoder.isConfigSupported({ codec: 'hvc1.1.6.L123.B0' })).supported),
  'It can read iPhone videos', 'It can’t read iPhone videos (HEVC)');
row(await ask('folder', async () => { await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true }); return true; }),
  'It can save movies here', 'It can’t keep movies here after you close it. Is this a Private tab? You can still make one and save it to Photos.');
// The lock forbids anything but the app's own files, even a "data:" address, which is only text held here.
row(await fetch('data:text/plain,open').then(() => false, () => true),
  'The page is locked: this browser refuses to send anything out', 'The page’s privacy lock isn’t working in this browser');
const engine = new WebEngine();
let worker = {};
const started = await ask('worker', async () => (worker = await engine.lockCheck()));
if (started && !worker.browser) reason = `lock: ${engine.whyUnlocked || 'started, but open'}`;
row(started && worker.browser, 'The part that handles videos is locked too',
  started ? 'The browser’s lock doesn’t cover the part that handles videos' : 'The part that handles videos couldn’t start');
if (started) {
  row(worker.tools, 'Its tools for connecting are switched off as well', 'Its tools for connecting are still there');
  notes.push(worker.proven ? 'lock test proven' : 'lock test unproven');
}
heading.textContent = allYes ? `This ${device} is ready` : 'Something needs attention';
document.getElementById('v').textContent = [`Version ${VERSION}`, ...notes, navigator.userAgent].join(' • ');
window.__checked = [...list.children].map(x => x.textContent);   // for testing
