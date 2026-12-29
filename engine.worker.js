// All heavy lifting happens here, off the screen's thread.
import { browserLocked } from './guard.js';      // must stay first
import { measure } from './measure.js';
import { film } from './film.js';
const stopped = new Set();
onmessage = async ({ data: q }) => {
  if (q.do === 'stop') { stopped.add(q.id); return; }
  const say = m => postMessage({ id: q.id, ...m }), stop = () => stopped.has(q.id); let last = 0;
  const progress = p => { const t = performance.now(); if (t - last > 120 || p >= 1) { last = t; say({ progress: p }); } };
  try {
    if (q.do === 'check') say({ done: { browser: await browserLocked(), tools: await fetch('https://lock-test.invalid/').then(() => false, e => /Kinfilm/.test(e.message)) && !self.XMLHttpRequest && !self.WebSocket } });
    else if (q.do === 'measure') say({ done: await measure(q.file, { stop, progress }) });
    else if (q.do === 'film') {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true }), fh = await dir.getFileHandle(q.name, { create: true }), h = await fh.createSyncAccessHandle();
      let r; try { h.truncate(0); r = await film(q.moments, { write: (d, at) => h.write(d, { at }) }, { ...q.options, stop, progress }); h.flush(); } finally { h.close(); if (!r || r.error) await dir.removeEntry(q.name).catch(() => {}); }
      say({ done: r });
    }
  } catch (e) { say({ failed: String(e?.message ?? e), stack: String(e?.stack ?? '').slice(0, 600) }); } finally { stopped.delete(q.id); }
};
postMessage({ ready: true });
