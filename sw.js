const APP_VERSION = "1.2.7";
const CACHE_NAME = `konvoilink_${APP_VERSION}`;
const APP_SHELL = [
  "./",
  "./index.html",
  "./src/styles/index.css",
  "./src/js/main.js",
  "./src/js/app.js",
  "./src/js/audio.js",
  "./src/js/flash-signal.js",
  "./src/js/broadcast.js",
  "./src/js/config.js",
  "./src/js/lifecycle.js",
  "./src/js/livekit.js",
  "./src/js/local-mesh.js",
  "./src/js/maintenance.js",
  "./src/js/peers.js",
  "./src/js/route.js",
  "./src/js/session.js",
  "./src/js/signaling.js",
  "./src/js/state.js",
  "./src/js/ui.js",
  "./src/js/utils.js",
  "./src/js/wakelock.js",
  "./src/pwa.js",
  "./vendor/alpine.min.js",
  "./vendor/livekit-client.umd.js",
  "./vendor/peerjs.min.js",
  "./vendor/tailwind.css",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

async function safeCachePut(key, response) {
  try {
    if (!response || !(response.ok || response.type === "opaque")) return;

    const cache = await caches.open(CACHE_NAME);

    await cache.put(key, response);
  } catch (error) {
    console.warn("[KonvoiLink SW] Cache write dilewati:", error);
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  let url;
  try {
    url = new URL(request.url);
  } catch (error) {
    return;
  }

  // Extension, data, blob, and other non-web schemes are not Cache API requests.
  if (url.protocol !== "http:" && url.protocol !== "https:") return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          event.waitUntil(safeCachePut("./index.html", response.clone()));
          return response;
        })
        .catch(
          async () => (await caches.match("./index.html")) || Response.error(),
        ),
    );
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(
      caches.match(request).then((cached) => {
        const fresh = fetch(request)
          .then((response) => {
            if (response.ok) {
              event.waitUntil(safeCachePut(request, response.clone()));
            }
            return response;
          })
          .catch(() => cached);
        return cached || fresh;
      }),
    );
    return;
  }

  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((response) => {
          if (response && (response.ok || response.type === "opaque")) {
            event.waitUntil(safeCachePut(request, response.clone()));
          }
          return response;
        }),
    ),
  );
});
