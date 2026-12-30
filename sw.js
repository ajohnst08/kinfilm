// Keeps a copy of the app on the phone, so it opens instantly and works with
// no signal at all. Only the app's own files; never anyone's videos.
// 'no-cache' asks the site whether each file changed, so an update can't be
// put together from old files the browser still had lying around.
const VERSION = '889527e93f';                        // tools/build_web.py stamps the real one
const FILES = [
  './', 'index.html', 'style.css', 'manifest.webmanifest', 'credits.txt', 'check.html', 'ready.js',
  'app.js', 'engine.js', 'engine.worker.js', 'guard.js', 'planner.js', 'dates.js', 'store.js', 'measure.js', 'sense.js', 'film.js',
  'icons/icon.svg', 'icons/hero.svg', 'icons/icon-180.png', 'icons/icon-192.png',
  'vendor/mediabunny.mjs', 'vendor/ort/ort.wasm.min.mjs', 'vendor/ort/ort-wasm-simd-threaded.mjs', 'vendor/ort/ort-wasm-simd-threaded.wasm',
  'vendor/models/yunet_320.onnx', 'vendor/models/fer.onnx', 'vendor/models/yamnet.onnx',
];

self.addEventListener('install', e => e.waitUntil(
  caches.open(VERSION)
    .then(cache => cache.addAll(FILES.map(f => new Request(f, { cache: 'no-cache' }))))
    .then(() => self.skipWaiting())));

self.addEventListener('activate', e => e.waitUntil(
  caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k))))
    .then(() => self.clients.claim())));

self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(caches.match(e.request, { ignoreSearch: true }).then(hit => hit ?? fetch(e.request)));
});
