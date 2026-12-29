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
    else if (q.do === 'measure') say({ done: await measure(q.file, { stop, progress, peek: q.peek && (b => say({ peek: b })) }) });
    else if (q.do === 'film') {
      let dir, h; try { if (q.memory) throw 0; dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true }); h = await (await dir.getFileHandle(q.name, { create: true })).createSyncAccessHandle(); } catch { h = null; }
      if (!h) {                                 // no private folder here (a Private tab, say): build it in memory instead
        const parts = []; let size = 0; const r = await film(q.moments, { write: (d, at) => { parts.push([at, d.slice()]); size = Math.max(size, at + d.length); } }, { ...q.options, stop, progress });
        if (!r.error) { const all = new Uint8Array(size); for (const [at, d] of parts.splice(0)) all.set(d, at); r.blob = new Blob([all], { type: 'video/mp4' }); } return say({ done: r });
      }
      let r; try { h.truncate(0); r = await film(q.moments, { write: (d, at) => h.write(d, { at }) }, { ...q.options, stop, progress }); h.flush(); } finally { h.close(); if (!r || r.error) await dir.removeEntry(q.name).catch(() => {}); }
      say({ done: r });
    }
  } catch (e) { say({ failed: String(e?.message ?? e), stack: String(e?.stack ?? '').slice(0, 600) }); } finally { stopped.delete(q.id); }
};
postMessage({ ready: true });
