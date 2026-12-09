const SHELL = '/v2';
const SHELL_PREFIX = '/v2/';
const SHELL_CACHE = 'narou-v2-shell-v2';
const ASSET_CACHE = 'narou-v2-assets-v1';
const FONT_CACHE = 'narou-v2-fonts-v1';
const OWN_CACHES = new Set([SHELL_CACHE, ASSET_CACHE, FONT_CACHE]);

function isAsset(path) {
  return path.startsWith('/v2/assets/');
}

async function cacheResource(cache, request) {
  const response = await fetch(request);
  if (
    response.ok &&
    response.status === 200 &&
    response.type === 'basic' &&
    !response.headers.get('Content-Type')?.includes('text/html')
  ) {
    await cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function refreshShell() {
  const response = await fetch(SHELL, { cache: 'reload' });
  if (response.status !== 200 || !response.headers.get('Content-Type')?.includes('text/html')) {
    throw new Error('The v2 app shell is unavailable');
  }

  const html = await response.clone().text();
  const entryPaths = new Set(
    Array.from(
      html.matchAll(/\b(?:src|href)=["'](\/v2\/assets\/[^"'\s]+)["']/g),
      ([, path]) => path
    )
  );
  // A production shell always references a built entry. Ignore development or proxy HTML.
  if (![...entryPaths].some((path) => path.endsWith('.js'))) {
    throw new Error('The v2 production entry is unavailable');
  }

  const assets = await caches.open(ASSET_CACHE);
  async function requireAsset(path) {
    const cached = await assets.match(path);
    if (cached) return cached;
    const entry = await cacheResource(assets, path);
    if (!entry.ok || !(await assets.match(path))) {
      throw new Error('A required v2 asset is unavailable');
    }
    return entry;
  }

  const linked = new Set();
  await Promise.all(
    [...entryPaths].map(async (path) => {
      const entry = await requireAsset(path);
      if (!path.endsWith('.js')) return;
      const script = await entry.text();
      // Vite emits hashed lazy route URLs in its module-preload dependency list.
      for (const [, dependency] of script.matchAll(
        /["']assets\/([\w.-]+-[\w-]{8,}\.(?:js|css))["']/g
      )) {
        const assetPath = `/v2/assets/${dependency}`;
        if (!entryPaths.has(assetPath)) linked.add(assetPath);
      }
    })
  );
  await Promise.all([...linked].map(requireAsset));

  const cleanShell = new Response(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' },
  });
  const cache = await caches.open(SHELL_CACHE);
  await cache.put(SHELL, cleanShell.clone());
  return cleanShell;
}

let refreshingShell;
function refreshShellOnce() {
  refreshingShell ??= refreshShell().finally(() => {
    refreshingShell = undefined;
  });
  return refreshingShell.then((response) => response.clone());
}

self.addEventListener('install', (event) => {
  event.waitUntil(refreshShellOnce());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith('narou-v2-') && !OWN_CACHES.has(key))
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName).catch(() => null);
  if (!cache) return fetch(request);
  const hit = await cache.match(request).catch(() => undefined);
  return hit ?? cacheResource(cache, request);
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Let the browser handle network requests for APIs, including mutations and SSE.
  if (
    request.method !== 'GET' ||
    url.origin !== self.location.origin ||
    url.pathname.startsWith('/api/') ||
    request.headers.has('Range')
  )
    return;

  if (
    request.mode === 'navigate' &&
    (url.pathname === SHELL || url.pathname.startsWith(SHELL_PREFIX))
  ) {
    const refresh = refreshShellOnce();
    event.waitUntil(refresh.catch(() => {}));
    event.respondWith(
      (async () => {
        const cached = await caches.match(SHELL, { cacheName: SHELL_CACHE }).catch(() => undefined);
        if (cached) return cached;
        return refresh.catch(() => fetch(request));
      })()
    );
  } else if (isAsset(url.pathname)) {
    event.respondWith(cacheFirst(request, ASSET_CACHE));
  } else if (url.pathname.startsWith('/fonts/')) {
    event.respondWith(cacheFirst(request, FONT_CACHE));
  }
});
