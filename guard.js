// Loaded first, before anything that touches a video. The page's lock already
// makes the browser refuse outside connections; this takes the tools away too,
// so that nothing in here could send a video out even if that lock failed.
const home = new URL('./', import.meta.url), realFetch = self.fetch.bind(self);

const ours = target => {
  try {
    const address = new URL(typeof target === 'object' && 'url' in target ? target.url : target, home);
    return address.protocol === 'blob:' || address.protocol === 'data:' || address.origin === home.origin;
  } catch {
    return false;
  }
};
self.fetch = (target, options) => ours(target) ? realFetch(target, options) : Promise.reject(new TypeError('Kinfilm does not use the internet'));

for (const tool of ['XMLHttpRequest', 'WebSocket', 'WebSocketStream', 'WebTransport', 'EventSource', 'RTCPeerConnection', 'importScripts']) {
  try { Object.defineProperty(self, tool, { value: undefined, configurable: false, writable: false }); } catch {}
}

// Is the browser's own lock on? The lock forbids connecting to anything but the
// app's own files, and that includes a "data:" address, which is only text held
// on this device. So this contacts nobody: it works only when there is no lock.
export const browserLocked = () => realFetch('data:text/plain,open').then(() => false, () => true);
