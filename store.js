// What the app remembers, kept in this browser on this device: the numbers for
// each video (so nothing is ever watched twice), settings, and finished movies.
const open = new Promise((ok, no) => { const r = indexedDB.open('kinfilm', 1); r.onupgradeneeded = () => { for (const s of ['seen', 'movies', 'prefs']) r.result.createObjectStore(s); }; r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
open.catch(() => {});
const disk = async (store, mode, fn) => { const d = await open; return new Promise((ok, no) => { const t = d.transaction(store, mode), q = fn(t.objectStore(store)); t.oncomplete = () => ok(q?.result); t.onerror = t.onabort = () => no(t.error); }); };
// If the browser won't store anything, remember it until the page is closed.
const mem = { seen: new Map(), movies: new Map(), prefs: new Map() };
export const get = (s, k) => mem[s].has(k) ? Promise.resolve(mem[s].get(k)) : disk(s, 'readonly', o => o.get(k)).catch(() => undefined);
export const put = (s, k, v) => disk(s, 'readwrite', o => o.put(v, k)).then(() => { mem[s].delete(k); }, () => { mem[s].set(k, v); });
export const del = (s, k) => { mem[s].delete(k); return disk(s, 'readwrite', o => o.delete(k)).catch(() => {}); };
export const all = async s => [...await disk(s, 'readonly', o => o.getAll()).catch(() => []), ...mem[s].values()];
export const keyOf = f => `${f.name}|${f.size}`;
const dir = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('movies', { create: true });
export const movieFile = async m => m.blob ?? (await (await dir()).getFileHandle(m.file)).getFile();
export const dropMovie = async m => { await del('movies', m.id); if (!m.blob) await dir().then(d => d.removeEntry(m.file)).catch(() => {}); };
export const room = async () => { const e = await navigator.storage?.estimate?.().catch(() => null) ?? {}; return (e.quota ?? 0) - (e.usage ?? 0); };
