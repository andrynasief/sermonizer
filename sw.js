// Cache only the public interface. Authentication, audio and transcripts stay out of the cache.
const cacheName = "sermonizer-shell-v1";
const paths = ["/", "/audio-capture.js", "/favicon.svg"];

self.addEventListener("install", event => {
  event.waitUntil(caches.open(cacheName).then(cache => cache.addAll(paths)));
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || !paths.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(cacheName);
    let response;
    try {
      response = await fetch(event.request);
    } catch (error) {
      const saved = await cache.match(url.pathname);
      if (saved) return saved;
      throw error;
    }
    if (response.ok && !response.redirected && !url.search) {
      await cache.put(url.pathname, response.clone()).catch(() => {});
    }
    return response;
  })());
});
