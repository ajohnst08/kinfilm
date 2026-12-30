// The engine for browsers (iPhones, or any phone without the Android app).
// The Android app supplies its own with the same methods; see native.js.
import { all, dropMovie, get, keyOf, movieFile, put, room } from './store.js';

// What a movie is made of, kept with it so it can be changed later. `lens`: how long each part really came out.
const recipe = (moments, lens) => moments.map((m, i) => ({ id: m.id, a: m.a, b: m.b, value: m.value, turn: m.turn ?? 0, len: lens?.[i] ?? m.b - m.a }));
const VIDEO_NAME = /\.(mp4|mov|m4v|3gp|webm|mkv)$/i;

export class WebEngine {
  background = false;   // the work stops when the page is closed
  canScan = false;      // the person picks the videos
  memoryOnly = false;   // for testing: make movies in memory, as a Private tab has to
  lock = null;          // the browser's promise to keep the screen on, while it has one
  whyUnlocked = '';     // why the video worker couldn't inherit the page's lock, if it couldn't
  #jobs = new Map();    // job number -> { ok, no, progress, peek, worker }
  #lastJob = 0;
  #pool = [];           // workers; `busy` on each is its job number, or 0
  #files = new Map();   // clip id -> the file it came from, until the page is closed
  #wanted = false;      // whether the screen should stay on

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
      const input = document.createElement('input');
      Object.assign(input, { type: 'file', accept: 'video/*', multiple: true, webkitdirectory: folder, hidden: true });
      const done = files => { ok(files); input.remove(); };
      input.onchange = () => done([...input.files]);
      input.oncancel = () => done([]);
      document.body.append(input);
      input.click();
    }).then(files => files.filter(f => (f.type.startsWith('video/') || VIDEO_NAME.test(f.name)) && !f.name.startsWith('.')));
  }
  // The picked files as clips: { id, name, rec?, thumb?, bad? }, with what was learned about them before.
  async adopt(files) {
    const out = [], seen = new Set();
    for (const f of files) {
      const id = keyOf(f);
      if (seen.has(id)) continue;
      seen.add(id);
      this.#files.set(id, f);
      const known = await get('seen', id);
      out.push({ id, name: f.name, rec: known?.rec && { ...known.rec, id }, thumb: known?.thumb, bad: known?.bad });
    }
    return out;
  }
  clipURL(id) {
    const f = this.#files.get(id);
    return f ? URL.createObjectURL(f) : null;
  }

  // --- workers
  // Started from a blob so it inherits this page's lock: a worker loaded from an
  // address of its own would not be covered by it.
  #start(locked) {
    const address = new URL('./engine.worker.js', import.meta.url).href;
    const blob = locked && URL.createObjectURL(new Blob([`import ${JSON.stringify(address)};`], { type: 'text/javascript' }));
    return new Promise((ok, no) => {
      const worker = new Worker(blob || address, { type: 'module' });
      const late = setTimeout(() => { worker.terminate(); no(new Error('worker-slow')); }, 20000);
      worker.onerror = e => { e.preventDefault?.(); clearTimeout(late); worker.terminate(); no(new Error(`worker-start ${e.message ?? ''}`.trim())); };
      worker.onmessage = ({ data }) => {
        if (!data.ready) return;
        clearTimeout(late);
        if (blob) URL.revokeObjectURL(blob);
        ok(worker);
      };
    });
  }
  async #worker() {
    let worker;
    try {
      worker = await this.#start(true);
    } catch (e) {
      this.whyUnlocked = e.message;
      console.warn('Starting without the inherited lock', e);   // guard.js still applies
      worker = await this.#start(false);
    }
    worker.busy = 0;
    worker.onmessage = ({ data: m }) => {
      const job = this.#jobs.get(m.id);
      if (!job) return;
      if ('progress' in m) return job.progress?.(m.progress);
      if ('peek' in m) return job.peek?.(m.peek);
      this.#jobs.delete(m.id);
      worker.busy = 0;
      if (m.failed) job.no(Object.assign(new Error(m.failed), { detail: m.stack }));
      else job.ok(m.done);
    };
    worker.onerror = e => {
      e.preventDefault?.();
      for (const [id, job] of this.#jobs) if (job.worker === worker) { this.#jobs.delete(id); job.no(new Error('worker-died')); }
      worker.terminate();
      this.#pool = this.#pool.filter(w => w !== worker);
    };
    this.#pool.push(worker);
    return worker;
  }
  #idle() { return this.#pool.find(w => !w.busy); }
  #run(worker, message, { progress, peek, signal } = {}) {
    return new Promise((ok, no) => {
      const id = ++this.#lastJob, stop = () => worker.postMessage({ do: 'stop', id });
      const settle = then => value => { signal?.removeEventListener('abort', stop); then(value); };
      worker.busy = id;
      signal?.addEventListener('abort', stop, { once: true });
      this.#jobs.set(id, { ok: settle(ok), no: settle(no), progress, peek, worker });
      worker.postMessage({ ...message, id });
    });
  }
  // Is the video worker locked in? `proven`: the same question put to a worker started
  // without the lock has to come back "open", or a "locked" answer would mean nothing here.
  async lockCheck() {
    const worker = this.#idle() ?? await this.#worker(), result = await this.#run(worker, { do: 'check' });
    worker.busy = 0;
    try {
      const open = await this.#start(false);
      result.proven = await new Promise(ok => {
        open.onmessage = ({ data }) => ok(data.done?.browser === false);
        setTimeout(ok, 5000, false);
        open.postMessage({ do: 'check', id: 0 });
      });
      open.terminate();
    } catch {
      result.proven = false;
    }
    return result;
  }

  // --- the work
  // Watches every clip that hasn't been seen, two at a time where the phone can.
  async measure(clips, { each, now, progress, signal }) {
    const todo = clips.filter(c => !c.rec && !c.bad), total = todo.length, partly = new Map();
    let done = 0, first = !!now;
    const tell = () => progress?.((done + [...partly.values()].reduce((a, b) => a + b, 0)) / Math.max(1, total), done, total);
    const lane = async () => {
      let worker = this.#idle() ?? await this.#worker();
      worker.busy = -1;                            // taken, between jobs
      while (todo.length && !signal?.aborted) {
        const c = todo.shift(), peek = first;
        first = false;
        let r;
        try {
          const job = { do: 'measure', file: this.#files.get(c.id), peek };
          r = await this.#run(worker, job, { signal, progress: p => { partly.set(c.id, p); tell(); }, peek: picture => now({ id: c.id, thumb: picture }) });
        } catch (e) {
          r = { error: e.message };
          if (e.message === 'worker-died') worker = await this.#worker();
          console.warn(c.name, e.message, e.detail);
        }
        partly.delete(c.id);
        if (r.error === 'stopped') break;
        if (r.rec) {
          c.rec = { ...r.rec, id: c.id };
          c.thumb = r.thumb;
          await put('seen', c.id, { rec: r.rec, thumb: r.thumb });
        } else {
          c.bad = r.error;
          if (r.error === 'no-video' || r.error === 'cannot-play') await put('seen', c.id, { bad: r.error });
        }
        done++;
        tell();
        await each?.(c);
      }
      worker.busy = 0;
    };
    const lanes = Math.min(total, (navigator.hardwareConcurrency ?? 4) >= 6 ? 2 : 1);
    await Promise.all(Array.from({ length: lanes }, lane));
  }
  async film(plan, meta, { progress, signal }) {
    const id = `m${Date.now()}`, name = `${id}.mp4`, need = plan.seconds * 1.6e6, free = await room();
    if (free && free < need * 0.6) throw new Error('no-room');
    while (this.#pool.length > 1) this.#pool.pop().terminate();   // one worker leaves the most memory for the movie
    const worker = this.#idle() ?? await this.#worker();
    const moments = plan.moments.map(m => ({ id: m.id, file: this.#files.get(m.id), a: m.a, b: m.b, turn: m.turn ?? 0, title: m.title, sub: m.sub }));
    const options = { tall: plan.tall, best: free && free < need * 1.3 ? 720 : 1080 };
    const r = await this.#run(worker, { do: 'film', name, memory: this.memoryOnly, moments, options }, { progress, signal });
    if (r.error) throw new Error(r.error);
    const movie = { id, file: name, made: Date.now(), seconds: r.seconds, ...meta, tall: plan.tall, moments: recipe(plan.moments, r.lens), ...(r.blob && { blob: r.blob }) };
    await put('movies', id, movie);
    if (plan.replaces) await dropMovie(plan.replaces);   // only once the new one is safely kept
    return movie;
  }

  // --- finished movies
  async movies() { return (await all('movies')).sort((a, b) => b.made - a.made); }
  // The videos a movie was made from. Browsers forget them when the page closes, so a movie can be changed only until then.
  canChange(m) { return !!m.moments?.length && m.moments.every(x => this.#files.has(x.id)); }
  async recall(m) {
    const ids = new Set([...m.moments, ...(m.gone ?? [])].map(x => x.id).filter(id => this.#files.has(id)));
    return Promise.all([...ids].map(async id => {
      const known = await get('seen', id);
      return { id, name: this.#files.get(id).name, rec: known?.rec && { ...known.rec, id }, thumb: known?.thumb };
    }));
  }
  async movieURL(m) { return URL.createObjectURL(await movieFile(m)); }
  // Offers the movie to other apps (Save Video among them). -> whether it went anywhere
  async share(m) {
    const file = await movieFile(m), named = new File([file], `${m.title.replace(/[^\w ,–-]/g, '')}.mp4`, { type: 'video/mp4' });
    if (navigator.canShare?.({ files: [named] })) {
      try { await navigator.share({ files: [named] }); return true; } catch (e) { if (e.name === 'AbortError') return false; }
    }
    const link = document.createElement('a');                    // no share sheet: download it instead
    link.href = URL.createObjectURL(named);
    link.download = named.name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 6e4);
    return true;
  }
  remove = dropMovie;

  // Keeps the screen on while `on`. Browsers let go of that whenever someone
  // switches to another app, so it is asked for again when they come back.
  async awake(on) {
    this.#wanted = on;
    if (on) {
      document.addEventListener('visibilitychange', this.#again);
      if (!this.lock || this.lock.released) this.lock = await navigator.wakeLock?.request('screen').catch(() => null) ?? null;
    } else {
      document.removeEventListener('visibilitychange', this.#again);
      await this.lock?.release().catch(() => {});
      this.lock = null;
    }
  }
  #again = () => { if (this.#wanted && document.visibilityState === 'visible') this.awake(true); };
}
