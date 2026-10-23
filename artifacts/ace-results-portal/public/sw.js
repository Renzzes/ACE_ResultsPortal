/* Minimal service worker so Chromium can offer install (PWA).
 * It caches nothing, so it must not intercept fetches: proxying navigations or
 * aborted requests surfaces "FetchEvent ... network error response" in the console. */
self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});
