// All heavy lifting happens here, off the screen's thread.
import { browserLocked } from './guard.js';      // must stay first
import { measure } from './measure.js';
import { MemoryFile, film } from './film.js';

const stopped = new Set();

onmessage = async ({ data: job }) => {
  if (job.do === 'stop') { stopped.add(job.id); return; }
  const say = message => postMessage({ id: job.id, ...message }), stop = () => stopped.has(job.id);
  let last = 0;
  const progress = p => {                         // no more than about eight times a second
    const now = performance.now();
    if (now - last > 120 || p >= 1) { last = now; say({ progress: p }); }
  };
  try {
    if (job.do === 'check') say({ done: await check() });
    else if (job.do === 'measure') say({ done: await measure(job.file, { stop, progress, peek: job.peek && (picture => say({ peek: picture })) }) });
    else if (job.do === 'film') say({ done: await makeMovie(job, { stop, progress }) });
  } catch (e) {
    say({ failed: String(e?.message ?? e), stack: String(e?.stack ?? '').slice(0, 600) });
  } finally {
    stopped.delete(job.id);
  }
};

// Is this worker sealed off? The browser's own lock, and no tools left for connecting.
async function check() {
  const browser = await browserLocked();
  const refused = await fetch('https://lock-test.invalid/').then(() => false, e => /Kinfilm/.test(e.message));
  return { browser, tools: refused && !self.XMLHttpRequest && !self.WebSocket };
}

// Writes the movie into this site's private folder, or into memory where there isn't one.
async function makeMovie(job, { stop, progress }) {
  const options = { ...job.options, stop, progress }, folder = !job.memory && await openFolder(job.name);
  if (!folder) {
    const file = new MemoryFile(), result = await film(job.moments, file, options);
    if (!result.error) result.blob = file.blob();
    return result;
  }
  const { dir, handle } = folder;
  let result;
  try {
    handle.truncate(0);
    result = await film(job.moments, { write: (data, at) => handle.write(data, { at }) }, options);
    handle.flush();
  } finally {
    handle.close();
    if (!result || result.error) await dir.removeEntry(job.name).catch(() => {});
  }
  return result;
}

async function openFolder(name) {
  try {
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true });
    return { dir, handle: await (await dir.getFileHandle(name, { create: true })).createSyncAccessHandle() };
  } catch {
    return null;                                  // a Private tab, say
  }
}

postMessage({ ready: true });
