// The engine for browsers (iPhones, or any phone without the Android app).
// The Android app supplies its own with the same methods; see native.js.
import { all, del, dropMovie, get, keyOf, movieFile, put, room } from './store.js';

// What a movie is made of, kept with it so it can be changed later. `lens`: how long each part really came out.
const recipe = (moments, lens) => moments.map((m, i) => ({ id: m.id, a: m.a, b: m.b, value: m.value, turn: m.turn ?? 0, len: lens?.[i] ?? m.b - m.a }));

export class WebEngine {
  background = false; canScan = false; #n = 0; #jobs = new Map(); #pool = []; #files = new Map();

  async check() {
    if (!window.isSecureContext) return 'insecure';
    const old = !('VideoDecoder' in window) || !('AudioDecoder' in window) || !('AudioEncoder' in window) || !('OffscreenCanvas' in window);
    return old ? 'old' : null;
  }
  // --- choosing videos
  // folder: a whole folder from Files. Safari opens those where they are, while
  // videos from the gallery are each prepared and copied before it lets go of them.
  pick(folder = false) {
    return new Promise(ok => {
      const i = document.createElement('input'); i.type = 'file'; i.accept = 'video/*'; i.multiple = true; i.webkitdirectory = folder; i.hidden = true; document.body.append(i);
      i.onchange = () => { ok([...i.files]); i.remove(); }; i.oncancel = () => { ok([]); i.remove(); }; i.click();
    }).then(fs => fs.filter(f => f.type.startsWith('video/') || /\.(mp4|mov|m4v|3gp|webm|mkv)$/i.test(f.name)).filter(f => !f.name.startsWith('.')));
  }
  async adopt(files) {                          // -> [{ id, name, rec?, thumb? }]
    const out = [];
    for (const f of files) { const id = keyOf(f); if (this.#files.has(id) && out.some(o => o.id === id)) continue; this.#files.set(id, f); const s = await get('seen', id); out.push({ id, name: f.name, rec: s?.rec && { ...s.rec, id }, thumb: s?.thumb, bad: s?.bad }); }
    return out;
  }
  has(id) { return this.#files.has(id); }
  clipURL(id) { const f = this.#files.get(id); return f ? URL.createObjectURL(f) : null; }

  // --- workers
  // Started from a blob so it inherits this page's lock: a worker loaded from an
  // address of its own would not be covered by it.
  #start(locked) {
    const at = new URL('./engine.worker.js', import.meta.url).href, blob = locked && URL.createObjectURL(new Blob([`import ${JSON.stringify(at)};`], { type: 'text/javascript' }));
    return new Promise((ok, no) => {
      const w = new Worker(blob || at, { type: 'module' }), late = setTimeout(() => { w.terminate(); no(new Error('worker-slow')); }, 20000);
      w.onerror = e => { e.preventDefault?.(); clearTimeout(late); w.terminate(); no(new Error(`worker-start ${e.message ?? ''}`.trim())); }; w.onmessage = ({ data }) => { if (data.ready) { clearTimeout(late); if (blob) URL.revokeObjectURL(blob); ok(w); } };
    });
  }
  async #worker() {
    let w; try { w = await this.#start(true); this.locked = true; } catch (e) { this.why = e.message; console.warn('Starting without the inherited lock', e); w = await this.#start(false); this.locked = false; }   // guard.js still applies
    w.busy = 0;
    w.onmessage = ({ data: m }) => { const j = this.#jobs.get(m.id); if (!j) return; if ('progress' in m) return j.progress?.(m.progress); if ('peek' in m) return j.peek?.(m.peek); this.#jobs.delete(m.id); w.busy = 0; m.failed ? j.no(Object.assign(new Error(m.failed), { detail: m.stack })) : j.ok(m.done); };
    w.onerror = e => { e.preventDefault?.(); for (const [id, j] of this.#jobs) if (j.w === w) { this.#jobs.delete(id); j.no(new Error('worker-died')); } w.terminate(); this.#pool = this.#pool.filter(x => x !== w); };
    this.#pool.push(w); return w;
  }
  // `proven`: the same question put to a worker started without the lock has to
  // come back "open", or a "locked" answer would mean nothing on this browser.
  async lockCheck() {
    const w = this.#pool.find(x => !x.busy) ?? await this.#worker(), r = await this.#run(w, { do: 'check' }); w.busy = 0;
    try { const c = await this.#start(false); r.proven = await new Promise(ok => { c.onmessage = ({ data }) => ok(data.done?.browser === false); setTimeout(ok, 5000, false); c.postMessage({ do: 'check', id: 0 }); }); c.terminate(); } catch { r.proven = false; }
    return r;
  }
  #run(w, msg, progress, signal, peek) {
    return new Promise((ok, no) => { const id = ++this.#n; w.busy = id; this.#jobs.set(id, { ok, no, progress, peek, w }); signal?.addEventListener('abort', () => w.postMessage({ do: 'stop', id }), { once: true }); w.postMessage({ ...msg, id }); });
  }
  // Watches every clip that hasn't been seen, two at a time where the phone can.
  async measure(clips, { each, now, progress, signal }) {
    const todo = clips.filter(c => !c.rec && !c.bad), total = todo.length, part = new Map(); let done = 0, first = !!now;
    const tell = () => progress?.((done + [...part.values()].reduce((a, b) => a + b, 0)) / Math.max(1, total), done, total);
    const lane = async () => {
      let w = this.#pool.find(x => !x.busy) ?? await this.#worker(); w.busy = -1;
      while (todo.length && !signal?.aborted) {
        const c = todo.shift(), peek = first; let r; first = false;
        try { r = await this.#run(w, { do: 'measure', file: this.#files.get(c.id), peek }, p => { part.set(c.id, p); tell(); }, signal, b => now({ id: c.id, thumb: b })); }
        catch (e) { r = { error: e.message }; if (e.message === 'worker-died') w = await this.#worker(); console.warn(c.name, e.message, e.detail); }
        part.delete(c.id); if (r.error === 'stopped') break;
        if (r.rec) { c.rec = { ...r.rec, id: c.id }; c.thumb = r.thumb; await put('seen', c.id, { rec: r.rec, thumb: r.thumb }); }
        else { c.bad = r.error; if (r.error === 'no-video' || r.error === 'cannot-play') await put('seen', c.id, { bad: r.error }); }
        done++; tell(); await each?.(c);
      }
      w.busy = 0;
    };
    await Promise.all(Array.from({ length: Math.min(total, (navigator.hardwareConcurrency ?? 4) >= 6 ? 2 : 1) }, lane));
  }
  async film(plan, meta, { progress, signal }) {
    const id = `m${Date.now()}`, name = `${id}.mp4`, need = plan.seconds * 1.6e6, free = await room(); if (free && free < need * 0.6) throw new Error('no-room');
    while (this.#pool.length > 1) this.#pool.pop().terminate(); const w = this.#pool.find(x => !x.busy) ?? await this.#worker();
    const r = await this.#run(w, { do: 'film', name, memory: this.memoryOnly, moments: plan.moments.map(m => ({ id: m.id, file: this.#files.get(m.id), a: m.a, b: m.b, turn: m.turn ?? 0, title: m.title, sub: m.sub })), options: { tall: plan.tall, best: free && free < need * 1.3 ? 720 : 1080 } }, progress, signal);
    if (r.error) throw new Error(r.error);
    const m = { id, file: name, made: Date.now(), seconds: r.seconds, ...meta, tall: plan.tall, moments: recipe(plan.moments, r.lens), ...(r.blob && { blob: r.blob }) }; await put('movies', id, m);
    if (plan.replaces) await dropMovie(plan.replaces); return m;             // only once the new one is safely kept
  }
  async movies() { return (await all('movies')).sort((a, b) => b.made - a.made); }
  // The videos a movie was made from. Browsers forget them when the page closes, so a movie can be changed only until then.
  canChange(m) { return !!m.moments?.length && m.moments.every(x => this.#files.has(x.id)); }
  async recall(m) {
    const ids = new Set([...m.moments, ...(m.gone ?? [])].map(x => x.id).filter(id => this.#files.has(id)));
    return Promise.all([...ids].map(async id => { const s = await get('seen', id); return { id, name: this.#files.get(id).name, rec: s?.rec && { ...s.rec, id }, thumb: s?.thumb }; }));
  }
  async movieURL(m) { return URL.createObjectURL(await movieFile(m)); }
  async share(m) {
    const f = await movieFile(m), nice = new File([f], `${m.title.replace(/[^\w ,–-]/g, '')}.mp4`, { type: 'video/mp4' });
    if (navigator.canShare?.({ files: [nice] })) { try { await navigator.share({ files: [nice] }); return true; } catch (e) { if (e.name === 'AbortError') return false; } }
    const a = document.createElement('a'); a.href = URL.createObjectURL(nice); a.download = nice.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 6e4); return true;
  }
  remove = dropMovie;
  forget = id => del('seen', id);
  async awake(on) { try { if (on) this.lock ??= await navigator.wakeLock?.request('screen'); else { await this.lock?.release(); this.lock = null; } } catch { this.lock = null; } }
}
