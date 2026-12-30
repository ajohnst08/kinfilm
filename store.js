// What the app remembers, kept in this browser on this device: the numbers for
// each video (so nothing is ever watched twice), settings, and finished movies.
const STORES = ['seen', 'movies', 'prefs'];
const open = new Promise((ok, no) => {
  const request = indexedDB.open('kinfilm', 1);
  request.onupgradeneeded = () => { for (const s of STORES) request.result.createObjectStore(s); };
  request.onsuccess = () => ok(request.result);
  request.onerror = () => no(request.error);
});
open.catch(() => {});

// Runs `work` on one store and resolves with its result once the change is safely written.
async function disk(store, mode, work) {
  const db = await open;
  return new Promise((ok, no) => {
    const t = db.transaction(store, mode), request = work(t.objectStore(store));
    t.oncomplete = () => ok(request?.result);
    t.onerror = t.onabort = () => no(t.error);
  });
}

// If the browser won't store anything, remember it until the page is closed.
const memory = Object.fromEntries(STORES.map(s => [s, new Map()]));

export const get = (store, key) => memory[store].has(key)
  ? Promise.resolve(memory[store].get(key))
  : disk(store, 'readonly', s => s.get(key)).catch(() => undefined);
export const put = (store, key, value) => disk(store, 'readwrite', s => s.put(value, key))
  .then(() => { memory[store].delete(key); }, () => { memory[store].set(key, value); });
export const del = (store, key) => {
  memory[store].delete(key);
  return disk(store, 'readwrite', s => s.delete(key)).catch(() => {});
};
export const all = async store => [...await disk(store, 'readonly', s => s.getAll()).catch(() => []), ...memory[store].values()];

// A picked file's name and size identify it: browsers give nothing steadier.
export const keyOf = file => `${file.name}|${file.size}`;

const folder = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true });
export const movieFile = async movie => movie.blob ?? (await (await folder()).getFileHandle(movie.file)).getFile();
export async function dropMovie(movie) {
  await del('movies', movie.id);
  if (!movie.blob) await folder().then(d => d.removeEntry(movie.file)).catch(() => {});
}
// Free space for this site, in bytes, or 0 if the browser won't say.
export async function room() {
  const e = await navigator.storage?.estimate?.().catch(() => null) ?? {};
  return (e.quota ?? 0) - (e.usage ?? 0);
}
