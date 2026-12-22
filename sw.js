const CACHE_NAME = "nexus-09-shell-v13";
const SHELL_FILES = [
  "./",
  "./index.html",
  "./styles.css",
  "./config.js",
  "./app.js",
  "./install.js",
  "./demo.js",
  "./real-app.js",
  "./community-features.js",
  "./chat-replies.js",
  "./call-client.js",
  "./manifest.webmanifest",
  "./icons/nexus-09.svg",
  "./icons/nexus-09-192.png",
  "./icons/nexus-09-512.png",
  "./icons/nexus-09-maskable-512.png"
];
const SHELL_PATHS = new Set(SHELL_FILES.map((file) => new URL(file, self.location.href).pathname));

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => cache.addAll(
        SHELL_FILES.map((file) => new Request(file, { cache: "reload" }))
      ))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((cacheNames) => Promise.all(
        cacheNames
          .filter((cacheName) => cacheName.startsWith("nexus-09-shell-") && cacheName !== CACHE_NAME)
          .map((cacheName) => caches.delete(cacheName))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  const requestUrl = new URL(request.url);
  if (request.method !== "GET" || requestUrl.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .catch(() => caches.match("./index.html"))
    );
    return;
  }

  if (!SHELL_PATHS.has(requestUrl.pathname)) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response.ok) {
          const copy = response.clone();
          event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.put(request, copy)));
        }
        return response;
      })
      .catch(async () => {
        const cachedResponse = await caches.match(request);
        if (cachedResponse) return cachedResponse;
        throw new Error(`Offline and no cached app resource exists for ${requestUrl.pathname}.`);
      })
  );
});
