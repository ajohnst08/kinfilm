// Loaded first, before anything that touches a video. The page's lock already
// makes the browser refuse outside connections; this takes the tools away too,
// so that nothing in here could send a video out even if that lock failed.
const home = new URL('./', import.meta.url), real = self.fetch.bind(self);
const ours = u => { try { const x = new URL(typeof u === 'object' && 'url' in u ? u.url : u, home); return x.protocol === 'blob:' || x.protocol === 'data:' || x.origin === home.origin; } catch { return false; } };
self.fetch = (u, o) => ours(u) ? real(u, o) : Promise.reject(new TypeError('Kinfilm does not use the internet'));
for (const k of ['XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'RTCPeerConnection', 'importScripts']) try { Object.defineProperty(self, k, { value: undefined, configurable: false, writable: false }); } catch {}

// Is the browser's own lock on? The lock forbids connecting to anything but the
// app's own files, and that includes a "data:" address, which is only text held
// on this device. So this contacts nobody: it works only when there is no lock.
export const browserLocked = () => real('data:text/plain,open').then(() => false, () => true);
