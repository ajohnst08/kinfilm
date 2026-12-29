// What the app remembers, kept in this browser on this device: the numbers for
// each video (so nothing is ever watched twice), settings, and finished movies.
const open = new Promise((ok, no) => { const r = indexedDB.open('kinfilm', 1); r.onupgradeneeded = () => { for (const s of ['seen', 'movies', 'prefs']) r.result.createObjectStore(s); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const tx = async (store, mode, fn) => { const d = await open; return new Promise((ok, no) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error); }); };
export const get = (s, k) => tx(s, 'readonly', o => o.get(k));
export const put = (s, k, v) => tx(s, 'readwrite', o => o.put(v, k));
export const del = (s, k) => tx(s, 'readwrite', o => o.delete(k));
export const all = s => tx(s, 'readonly', o => o.getAll());
export const keyOf = f => `${f.name}|${f.size}`;
const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true });
export const movieFile = async name => (await (await dir()).getFileHandle(name)).getFile();
export const dropMovie = async m => { await del('movies', m.id); await (await dir()).removeEntry(m.file).catch(() => {}); };
export const room = async () => { const e = await navigator.storage?.estimate?.() ?? {}; return (e.quota ?? 0) - (e.usage ?? 0); };
