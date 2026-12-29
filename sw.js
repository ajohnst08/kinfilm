// Keeps a copy of the app on the phone, so it opens instantly and works with
// no signal at all. Only the app's own files; never anyone's videos.
// 'no-cache' asks the site whether each file changed, so an update can't be
// put together from old files the browser still had lying around.
const VERSION = 'a3550ed105', FILES = ['./', 'index.html', 'style.css', 'app.js', 'engine.js', 'engine.worker.js', 'guard.js', 'check.html', 'ready.js', 'planner.js', 'dates.js', 'store.js', 'measure.js', 'sense.js', 'film.js', 'manifest.webmanifest', 'icons/icon.svg', 'icons/hero.svg', 'icons/icon-180.png', 'icons/icon-192.png',
  'vendor/mediabunny.mjs', 'vendor/ort/ort.wasm.min.mjs', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort-wasm-simd-threaded.wasm', 'vendor/models/yunet_320.onnx', 'vendor/models/fer.onnx', 'vendor/models/yamnet.onnx'];
self.addEventListener('install', e => e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', e => { const u = new URL(e.request.url); if (e.request.method !== 'GET' || u.origin !== location.origin) return; e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(r => r ?? fetch(e.request))); });
