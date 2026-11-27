// Vite appends the manifest for this exact client build.
export function installShoppingShell(cacheName, assetPaths) {
  self.addEventListener('install', event => {
    event.waitUntil(
      caches.open(cacheName).then(cache => cache.addAll(assetPaths)),
    );
  });

  self.addEventListener('activate', event => {
    event.waitUntil(
      caches
        .keys()
        .then(names =>
          Promise.all(
            names
              .filter(
                name =>
                  name.startsWith('shopping-shell:') && name !== cacheName,
              )
              .map(name => caches.delete(name)),
          ),
        ),
    );
  });

  self.addEventListener('fetch', event => {
    const { request } = event;
    const url = new URL(request.url);
    if (request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (
      request.mode === 'navigate' &&
      (url.pathname === '/' || /^\/products\/[^/]+\/?$/.test(url.pathname))
    ) {
      event.respondWith(
        fetch(request).catch(async () => {
          const shell = await (
            await caches.open(cacheName)
          ).match('/_shell.html');
          return shell ?? Response.error();
        }),
      );
    } else if (assetPaths.includes(url.pathname) && !url.search) {
      event.respondWith(
        caches
          .open(cacheName)
          .then(async cache => (await cache.match(request)) ?? fetch(request)),
      );
    }
  });
}
