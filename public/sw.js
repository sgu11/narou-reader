// Shosetu Reader service worker — profile-partitioned explicit downloads.
// Reader payloads and library pages contain profile-dependent data, so this
// worker caches only static assets passively. Explicit reader downloads are
// namespaced by the active profile; the last active household profile key is
// persisted in Cache Storage so cold-launch offline reading survives SW idle
// restarts, while an explicit mid-switch CLEAR_OFFLINE_PROFILE still fails closed.

importScripts('/offline-build.js');
const VERSION = self.SHOSETU_OFFLINE_BUILD;
const SHELL_ASSETS = [
  '/offline-shell.html',
  '/offline-shell.js',
  '/offline-shell.css',
  '/offline-reader.js',
  '/offline-reader.css',
];
const NAVIGATION_TIMEOUT_MS = 2500;
const API_TIMEOUT_MS = 5000;
const OFFLINE_PROFILE_HEADER = 'X-Shosetu-Offline-Profile';
const STATIC_CACHE_PREFIX = 'static-v';
const STATIC_CACHE = `${STATIC_CACHE_PREFIX}${VERSION}`;
const FONT_CACHE = 'reader-fonts-v1';
const OFFLINE_META_CACHE = 'shosetu-offline-meta';
const OFFLINE_META_PROFILE_PATH = '/__offline_meta/active-profile';
const OFFLINE_META_CLIENT_PATH = '/__offline_meta/clients/';
const CLEARED_PROFILE_SENTINEL = '__cleared__';
const READER_PAGE_DOWNLOAD_PREFIX = 'reader-page-download:';
const DOWNLOAD_INTENT_PREFIX = 'reader-download-intents:';
const READER_API_DOWNLOAD_PREFIX = 'reader-api-download:';
const GUEST_PROFILE_KEY = 'guest';
const PROFILE_KEY_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// A service worker is shared by every tab. Keep the partition attached to a
// client ID, never in a single mutable global: profile A and B can be open
// simultaneously in separate tabs.
const profileKeyByClient = new Map();
// Clients that explicitly cleared their partition during an active profile
// switch must fail closed until SET_OFFLINE_PROFILE arrives for the new profile.
const clearedClients = new Set();
// Monotonic per-client generation incremented on every SET/CLEAR message so a
// stale async read of persisted `__cleared__` cannot clobber a newer SET.
const clientProfileGen = new Map();
function bumpClientProfileGen(clientId) {
  if (!clientId) return;
  clientProfileGen.set(clientId, (clientProfileGen.get(clientId) ?? 0) + 1);
}
// A profile switch must abort in-flight explicit downloads as well as clear
// the fallback cache mapping. Otherwise a request that began for A could
// finish after B's cookie is active and populate A's cache with B data.
const downloadControllersByClient = new Map();

function normalizeProfileKey(value) {
  if (typeof value !== 'string' || !PROFILE_KEY_PATTERN.test(value)) {
    return GUEST_PROFILE_KEY;
  }
  return value.toLowerCase();
}

function pageDownloadCacheName(profileKey) {
  return `${READER_PAGE_DOWNLOAD_PREFIX}${profileKey}`;
}

function apiDownloadCacheName(profileKey) {
  return `${READER_API_DOWNLOAD_PREFIX}${profileKey}`;
}

function isAllowedCacheName(name) {
  return (
    name.startsWith(STATIC_CACHE_PREFIX) ||
    name === FONT_CACHE ||
    name === OFFLINE_META_CACHE ||
    name.startsWith(READER_PAGE_DOWNLOAD_PREFIX) ||
    name.startsWith(READER_API_DOWNLOAD_PREFIX) ||
    name.startsWith(DOWNLOAD_INTENT_PREFIX)
  );
}

function isFontAssetPath(path) {
  return path.startsWith('/fonts/') && path.endsWith('.woff2');
}

function isValidFontResponse(res) {
  if (!res || !res.ok || res.redirected || res.type === 'opaqueredirect') return false;
  const contentType = (res.headers?.get('content-type') || '').toLowerCase();
  return !contentType.includes('text/html') && !contentType.includes('text/plain');
}

function profileMetaRequest(clientId) {
  const path = clientId
    ? OFFLINE_META_CLIENT_PATH + encodeURIComponent(clientId)
    : OFFLINE_META_PROFILE_PATH;
  return new Request(new URL(path, self.location.origin).toString());
}

// Preserve the SET/CLEAR order even if opening Cache Storage is slow.
let profileMetaWrites = Promise.resolve();
function persistOfflineProfile(clientId, profileKey, updateLastProfile = false) {
  profileMetaWrites = profileMetaWrites
    .then(async () => {
      const cache = await caches.open(OFFLINE_META_CACHE);
      if (profileKey === CLEARED_PROFILE_SENTINEL) {
        // Persist cleared state across SW restarts so an in-flight profile switch
        // still fails closed instead of falling back to the previous profile.
        await cache.delete(profileMetaRequest());
        if (clientId && typeof cache.put === 'function') {
          await cache.put(profileMetaRequest(clientId), new Response(CLEARED_PROFILE_SENTINEL));
        } else if (clientId) {
          await cache.delete(profileMetaRequest(clientId));
        }
        return;
      }
      if (profileKey) await cache.put(profileMetaRequest(clientId), new Response(profileKey));
      else await cache.delete(profileMetaRequest(clientId));
      if (updateLastProfile && clientId) {
        await cache.put(profileMetaRequest(), new Response(profileKey));

        // Expired document ids cannot be reused. Keep the metadata bounded
        // without deleting the records of other open tabs.
        const keys = await cache.keys();
        if (keys.length > 32) {
          const clients = await self.clients.matchAll({ includeUncontrolled: true });
          const activeKeys = new Set(clients.map((client) => profileMetaRequest(client.id).url));
          await Promise.all(
            keys
              .filter(
                (key) =>
                  pathname(key.url).startsWith(OFFLINE_META_CLIENT_PATH) && !activeKeys.has(key.url)
              )
              .map((key) => cache.delete(key))
          );
        }
      }
    })
    .catch(() => {});
  return profileMetaWrites;
}

async function readPersistedOfflineProfile(clientId) {
  try {
    await profileMetaWrites;
    const cache = await caches.open(OFFLINE_META_CACHE);
    const res = await cache.match(profileMetaRequest(clientId));
    if (!res) return null;
    const text = (await res.text()).trim();
    if (!text) return null;
    if (text === CLEARED_PROFILE_SENTINEL) return CLEARED_PROFILE_SENTINEL;
    return normalizeProfileKey(text);
  } catch {
    return null;
  }
}

// ── Lifecycle ─────────────────────────────────────────────────────────────

async function cacheOfflineShell() {
  const cache = await caches.open(STATIC_CACHE);
  const requests = SHELL_ASSETS.map(
    (path) =>
      new Request(new URL(path, self.location.origin), {
        cache: 'reload',
        redirect: 'error',
      })
  );
  const cached = await Promise.all(requests.map((request) => cache.match(request)));
  if (cached.some((response) => !response)) await cache.addAll(requests);
}

self.addEventListener('install', (event) => {
  event.waitUntil(cacheOfflineShell());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then(async (keys) => {
        // Pre-profile downloads have no ownership information. Preserve them
        // only in the guest partition, never in a selected profile.
        const legacyPageDownloads = keys.filter((k) => /^reader-page-download(?:-v.*)?$/.test(k));
        const legacyApiDownloads = keys.filter((k) => /^reader-api-download(?:-v.*)?$/.test(k));
        await Promise.all([
          migrateCache(legacyPageDownloads, pageDownloadCacheName(GUEST_PROFILE_KEY)),
          migrateCache(legacyApiDownloads, apiDownloadCacheName(GUEST_PROFILE_KEY)),
        ]);
        // Drop legacy shells and unpartitioned downloads after the guest copy.
        await Promise.all(keys.filter((k) => !isAllowedCacheName(k)).map((k) => caches.delete(k)));
        // Migrate fonts into the shared font cache and prune unreferenced old static caches.
        await pruneUnreferencedStaticCaches(keys);
      })
      .then(() => self.clients.claim())
  );
});

async function pruneUnreferencedStaticCaches(keys) {
  const oldStaticNames = keys.filter(
    (k) => k !== STATIC_CACHE && k.startsWith(STATIC_CACHE_PREFIX)
  );
  if (oldStaticNames.length === 0) return;

  const pageCacheNames = keys.filter((k) => k.startsWith(READER_PAGE_DOWNLOAD_PREFIX));
  const referenced = new Set();
  for (const name of pageCacheNames) {
    const cache = await caches.open(name);
    if (!cache || typeof cache.keys !== 'function' || typeof cache.match !== 'function') {
      // Incomplete cache environment (e.g. partial test mock): fail safe and preserve old caches.
      return;
    }
    const entries = await cache.keys();
    for (const req of entries) {
      const res = await cache.match(req);
      if (!res) continue;
      const html = await res.text();
      for (const assetUrl of readerHtmlAssets(html, req.url)) {
        referenced.add(assetUrl);
      }
    }
  }

  const fontCache = await caches.open(FONT_CACHE);
  for (const oldName of oldStaticNames) {
    const oldCache = await caches.open(oldName);
    if (!oldCache || typeof oldCache.keys !== 'function' || typeof oldCache.delete !== 'function') {
      continue;
    }
    const entries = await oldCache.keys();
    let remaining = entries.length;
    for (const req of entries) {
      const path = pathname(req.url);
      if (isFontAssetPath(path)) {
        let shouldDeleteOld = false;
        if (
          fontCache &&
          typeof fontCache.match === 'function' &&
          typeof fontCache.put === 'function'
        ) {
          const existing = await fontCache.match(req);
          if (existing && isValidFontResponse(existing)) {
            shouldDeleteOld = true;
          } else if (typeof oldCache.match === 'function') {
            const res = await oldCache.match(req);
            if (res && !isValidFontResponse(res)) {
              // Drop previously poisoned (e.g. HTML) font entries without migrating them.
              shouldDeleteOld = true;
            } else if (res) {
              try {
                await fontCache.put(req, res);
                shouldDeleteOld = true;
              } catch {
                // Keep the source font entry when migration fails.
              }
            }
          }
        }
        if (shouldDeleteOld && (await oldCache.delete(req))) remaining -= 1;
        continue;
      }
      if (SHELL_ASSETS.includes(path) || !referenced.has(req.url)) {
        if (await oldCache.delete(req)) remaining -= 1;
      }
    }
    if (remaining <= 0) {
      await caches.delete(oldName);
    }
  }
}

async function migrateCache(legacyNames, targetName) {
  if (legacyNames.length === 0) return;
  const target = await caches.open(targetName);
  for (const name of legacyNames) {
    const src = await caches.open(name);
    const requests = await src.keys();
    for (const req of requests) {
      const profileKey = GUEST_PROFILE_KEY;
      const targetReq = cacheRequestForProfile(req, profileKey);
      const existing = await target.match(targetReq);
      if (existing) continue; // don't overwrite newer entries
      const res = await src.match(req);
      if (res) await target.put(targetReq, res);
    }
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────

function pathname(url) {
  try {
    return new URL(url).pathname;
  } catch {
    return '';
  }
}

function cacheRequestForProfile(req, profileKey) {
  const url = new URL(req.url);
  url.searchParams.set('__offline_profile', profileKey);
  return new Request(url.toString(), { method: 'GET' });
}

function requestForUrl(url) {
  return new Request(new URL(url, self.location.origin).toString(), {
    credentials: 'same-origin',
  });
}

function readerHtmlBelongsToProfile(html, profileKey) {
  const root = /^\s*(?:<!doctype html>\s*)?<html\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/i.exec(html);
  if (!root) return false;
  const attributes = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>]+)))?/g;
  for (const [, name, quoted, singleQuoted, unquoted] of root[1].matchAll(attributes)) {
    if (name.toLowerCase() === 'data-offline-profile') {
      return (quoted ?? singleQuoted ?? unquoted) === profileKey;
    }
  }
  return false;
}

function readerStaticUrl(value, baseUrl) {
  try {
    const url = new URL(value.replaceAll('&amp;', '&'), baseUrl);
    if (
      url.origin !== self.location.origin ||
      !/^\/(?:_next\/static|fonts)\//.test(url.pathname) ||
      !/\.(?:css|woff2)$/.test(url.pathname)
    )
      return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function readerHtmlAssets(html, baseUrl) {
  const urls = new Set();
  // Consume inline scripts and comments without treating their contents as HTML.
  const tags =
    /<!--[^]*?-->|<script\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>[^]*?<\/script\s*>|<link\b((?:[^"'<>]|"[^"]*"|'[^']*')*)>/gi;
  for (const [, script, link] of html.matchAll(tags)) {
    if (script === undefined && link === undefined) continue;
    const wanted = script === undefined ? 'href' : 'src';
    const attributes = /([^\s=/"'<>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>\x60]+)))?/g;
    for (const [, name, quoted, singleQuoted, unquoted] of (script ?? link).matchAll(attributes)) {
      if (name.toLowerCase() !== wanted) continue;
      const url = readerStaticUrl(quoted ?? singleQuoted ?? unquoted ?? '', baseUrl);
      if (url) urls.add(url);
      break;
    }
  }
  return urls;
}

async function precacheReaderAssets(html, baseUrl, signal, assertActiveProfile) {
  const urls = readerHtmlAssets(html, baseUrl);
  if (urls.size === 0) return;
  const staticCache = await caches.open(STATIC_CACHE);
  let fontCachePromise = null;
  const getFontCache = () => (fontCachePromise ??= caches.open(FONT_CACHE));
  const fonts = new Set();

  async function matchExistingFont(req, fontCache) {
    if (fontCache && typeof fontCache.match === 'function') {
      const hit = await fontCache.match(req);
      if (hit) return { response: hit, inFontCache: true };
    }
    if (staticCache && typeof staticCache.match === 'function') {
      const hit = await staticCache.match(req);
      if (hit) return { response: hit, inFontCache: false };
    }
    return { response: undefined, inFontCache: false };
  }

  async function ensureCached(url, collectFonts = false) {
    assertActiveProfile();
    const isFont = isFontAssetPath(pathname(url));
    const fontCache = isFont ? await getFontCache() : null;
    const targetCache = isFont && fontCache ? fontCache : staticCache;
    const req = new Request(url, { credentials: 'same-origin', redirect: 'error' });
    let cached;
    let alreadyInTarget = false;
    if (isFont) {
      const found = await matchExistingFont(req, fontCache);
      cached = found.response;
      alreadyInTarget = found.inFontCache;
    } else {
      cached = await staticCache.match(req);
      alreadyInTarget = Boolean(cached);
    }
    assertActiveProfile();
    const response = cached ?? (await fetch(req, { signal }));
    assertActiveProfile();
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
      throw new Error(`Static asset fetch failed (${response.status}): ${pathname(url)}`);
    }

    if (collectFonts && pathname(url).endsWith('.css')) {
      // Self-hosted font faces are referenced by the stylesheet, rather than
      // by the HTML. Include them even when the stylesheet is already cached.
      const css = await response.clone().text();
      for (const [, , value] of css.matchAll(/url\(\s*(["']?)([^"')\s]+)\1\s*\)/gi)) {
        const font = readerStaticUrl(value, url);
        if (font && pathname(font).endsWith('.woff2') && !urls.has(font)) fonts.add(font);
      }
    }
    assertActiveProfile();
    if (!alreadyInTarget) await targetCache.put(req, response);
  }

  await Promise.all([...urls].map((url) => ensureCached(url, true)));
  await Promise.all([...fonts].map((url) => ensureCached(url)));
}

function profileKeyForClient(clientId) {
  return clientId ? (profileKeyByClient.get(clientId) ?? null) : null;
}

function registerDownloadController(clientId, controller) {
  let controllers = downloadControllersByClient.get(clientId);
  if (!controllers) {
    controllers = new Set();
    downloadControllersByClient.set(clientId, controllers);
  }
  controllers.add(controller);
}

function unregisterDownloadController(clientId, controller) {
  const controllers = downloadControllersByClient.get(clientId);
  if (!controllers) return;
  controllers.delete(controller);
  if (controllers.size === 0) downloadControllersByClient.delete(clientId);
}

function abortClientDownloads(clientId) {
  const controllers = downloadControllersByClient.get(clientId);
  if (!controllers) return;
  for (const controller of controllers) controller.abort();
  downloadControllersByClient.delete(clientId);
}

function hasActiveDownloadProfile(clientId, profileKey) {
  return Boolean(clientId) && profileKeyForClient(clientId) === profileKey;
}

// This lock orders cache work even if the sending document closes before
// receiving its reply. The document's separate metadata lock spans the reply
// and IndexedDB commit, so recovery cannot scan a still-committing download.
function withDownloadCacheLock(profileKey, run, ifAvailable = false) {
  const locks = self.navigator?.locks;
  return locks
    ? locks.request(`shosetu:offline-cache:${profileKey}`, { ifAvailable }, (lock) => lock && run())
    : run();
}

function episodeCacheKeys(profileKey, episodeId) {
  return {
    api: cacheRequestForProfile(requestForUrl(`/api/reader/episodes/${episodeId}`), profileKey),
    page: cacheRequestForProfile(requestForUrl(`/reader/${episodeId}`), profileKey),
  };
}

function canonicalEpisodeId(url) {
  const match = /^\/reader\/([a-zA-Z0-9_-]+)$/.exec(pathname(new URL(url, self.location.origin)));
  return match?.[1] ?? null;
}

function previousKeys(episodeId) {
  return {
    api: requestForUrl('/__offline_previous/api/' + episodeId),
    page: requestForUrl('/__offline_previous/page/' + episodeId),
  };
}

// A replacement keeps the previous complete pair in the intent cache until the
// document commits its new metadata. An interrupted refresh is still readable.
async function settleReplacement(profileKey, episodeId, token, committed) {
  const keys = episodeCacheKeys(profileKey, episodeId);
  const previous = previousKeys(episodeId);
  const intents = await caches.open(DOWNLOAD_INTENT_PREFIX + profileKey);
  const receipt = await (await intents.match(keys.page))?.text();
  if (receipt !== 'replacing:' + token && receipt !== 'prepared:' + token) return;
  if (!committed || receipt !== 'prepared:' + token) {
    const [oldApi, oldPage] = await Promise.all([
      intents.match(previous.api),
      intents.match(previous.page),
    ]);
    if (!oldApi || !oldPage) throw new Error('Incomplete replacement backup');
    const api = await caches.open(apiDownloadCacheName(profileKey));
    const pages = await caches.open(pageDownloadCacheName(profileKey));
    await api.put(keys.api, oldApi);
    await pages.put(keys.page, oldPage);
  }
  await intents.delete(keys.page);
  await Promise.all([intents.delete(previous.api), intents.delete(previous.page)]);
}

// ── Fetch routing ─────────────────────────────────────────────────────────

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  let url;
  try {
    url = new URL(req.url);
  } catch {
    return;
  }
  if (url.origin !== self.location.origin) return;

  const path = url.pathname;
  if (!path) return;
  if (
    path.startsWith('/_next/static/') ||
    path.endsWith('.woff2') ||
    path.endsWith('.css') ||
    SHELL_ASSETS.includes(path)
  ) {
    event.respondWith(cacheFirst(req));
    return;
  }

  const navigation = req.mode === 'navigate';
  const savedEntry = /^\/offline(?:\/(?:novels|reader)\/[a-zA-Z0-9_-]+)?\/?$/.test(path);
  const shelfEntry = path === '/' || path === '/library' || /^\/novels\/[a-zA-Z0-9_-]+$/.test(path);
  const readerEntry = /^\/reader\/[a-zA-Z0-9_-]+$/.test(path);
  const episodeApi = /^\/api\/reader\/episodes\/[a-zA-Z0-9_-]+$/.test(path);
  if ((navigation && (savedEntry || shelfEntry || readerEntry)) || episodeApi) {
    event.respondWith(serveReaderRequest(event, navigation, savedEntry));
  }
});

async function cacheFirst(req) {
  const path = pathname(req.url);
  const isFont = isFontAssetPath(path);
  const primaryCache = await caches.open(isFont ? FONT_CACHE : STATIC_CACHE);
  const cached = await primaryCache.match(req);
  if (cached) {
    if (!isFont || isValidFontResponse(cached)) return cached;
    if (typeof primaryCache.delete === 'function') await primaryCache.delete(req).catch(() => {});
  }
  if (isFont) {
    const staticCache = await caches.open(STATIC_CACHE);
    const staticHit = await staticCache.match(req);
    if (staticHit && isValidFontResponse(staticHit)) return staticHit;
  }
  // Older downloaded HTML can reference immutable assets from a prior release.
  // Consult these before touching a network that may be stalled or disconnected.
  if (!SHELL_ASSETS.includes(path)) {
    for (const oldName of await caches.keys()) {
      if (oldName === STATIC_CACHE || !oldName.startsWith(STATIC_CACHE_PREFIX)) continue;
      const oldCache = await caches.open(oldName);
      const savedAsset = await oldCache.match(req);
      if (savedAsset && (!isFont || isValidFontResponse(savedAsset))) return savedAsset;
    }
  }
  try {
    const res = await fetch(req);
    const contentType = (res.headers?.get('content-type') || '').toLowerCase();
    const cacheable = isFont
      ? isValidFontResponse(res)
      : res.ok &&
        !res.redirected &&
        res.type !== 'opaqueredirect' &&
        (SHELL_ASSETS.includes(path) || !contentType.includes('text/html'));
    if (cacheable) await primaryCache.put(req, res.clone()).catch(() => {});
    return res;
  } catch {
    return Response.error();
  }
}

function offlinePath(url) {
  const path = pathname(url).replace(/\/$/, '');
  if (path === '/offline' || path.startsWith('/offline/')) return path;
  if (path.startsWith('/reader/') || path.startsWith('/novels/')) return '/offline' + path;
  return '/offline';
}

// Apply the user's current theme and reader-prefs cookies before the first layout
// of a saved document to prevent theme flash or font-size/width layout jumps.
const APPLY_LOCAL_PREFS =
  '<script>(()=>{try{const d=document.documentElement,c=document.cookie;const t=c.match(/(?:^|; *)theme=(paper|night|sepia|system)(?:;|$)/);d.dataset.theme=t?t[1]:"sepia";const m=c.match(/(?:^|; *)reader-prefs=([^;]+)/);if(!m)return;const r=decodeURIComponent(m[1]);const p=JSON.parse(r.trimStart().startsWith("{")?r:decodeURIComponent(r));const sizes={small:"15px",medium:"17px",large:"19px",xlarge:"21px"};const sz=typeof p.fontSize==="string"&&/^(1[5-9]|2[0-2])$/.test(p.fontSize)?p.fontSize+"px":Object.hasOwn(sizes,p.fontSize)?sizes[p.fontSize]:"17px";const wt={normal:"400",bold:"700",extrabold:p.fontFamily==="maruburi"?"700":"800"}[p.fontWeight];const ff={maruburi:"\'MaruBuri\', \'Noto Serif KR\', \'Noto Serif JP\', serif","nanum-barun":"\'Reader Nanum Barun Gothic\', \'NanumBarunGothic\', \'Nanum Barun Gothic\', \'Noto Sans KR\', system-ui, sans-serif","pretendard-jp":"\'Reader Pretendard JP\', \'Pretendard Variable\', \'Pretendard JP Variable\', \'Pretendard\', \'Pretendard JP\', system-ui, sans-serif"}[p.fontFamily];if(sz)d.style.setProperty("--reader-font-size",sz);if(["1.6","1.8","2.0","2.2"].includes(p.lineHeight))d.style.setProperty("--reader-line-height",p.lineHeight);if(["0","0.5","1.0","1.5","2.0"].includes(p.paragraphSpacing))d.style.setProperty("--reader-paragraph-spacing",p.paragraphSpacing+"em");if(["560","680","800"].includes(p.contentWidth))d.style.setProperty("--reader-content-width",p.contentWidth+"px");if(wt)d.style.setProperty("--reader-font-weight",wt);if(ff)d.style.setProperty("--reader-font-family",ff);}catch{}})()</script>';

function htmlResponse(body, source, offlineReader = false) {
  const headers = new Headers(source.headers);
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.delete('Content-Length');
  headers.delete('Content-Encoding');
  if (offlineReader) {
    headers.set('X-Shosetu-Offline-Reader', '1');
    headers.delete('Link');
    // External font stylesheets in current and legacy HTML must not hold up first paint.
    headers.append(
      'Content-Security-Policy',
      "style-src 'self' 'unsafe-inline'; font-src 'self' data:"
    );
  }
  return new Response(body, { headers });
}

function escapeHtmlAttr(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('"', '&quot;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');
}

async function offlineShell(path, profileKey, fallback = false) {
  const cache = await caches.open(STATIC_CACHE);
  const shell = await cache.match(requestForUrl('/offline-shell.html'));
  if (!shell) return Response.error();
  const safeProfile = escapeHtmlAttr(profileKey || '');
  const safePath = escapeHtmlAttr(path);
  const html = (await shell.text()).replace(/<html\b[^>]*>/i, (tag) => {
    let next = tag
      .replace('data-offline-profile=""', () => 'data-offline-profile="' + safeProfile + '"')
      .replace('data-offline-path=""', () => 'data-offline-path="' + safePath + '"');
    if (fallback && !/\bdata-offline-fallback=/.test(next)) {
      next = next.replace('<html', () => '<html data-offline-fallback="true"');
    }
    return next;
  });
  return htmlResponse(html, shell);
}

// The cached body paints immediately. Every edition then uses the installed
// offline runtime, independently of which Next build originally saved it.
async function savedReaderDocument(saved, api, profileKey, episodeId) {
  if (!api) return null;
  let payload;
  try {
    payload = await api.json();
  } catch {
    return null;
  }
  if (payload?.episode?.id !== episodeId || !payload.episode.sourceTextJa?.trim()) return null;
  let html = (await saved.text()).replace(/<html\b([^>]*)>/i, (_whole, attrs) => {
    const profile = /\bdata-offline-profile=/.test(attrs)
      ? ''
      : ' data-offline-profile="' + profileKey + '"';
    return '<html data-offline-reader="true"' + profile + attrs + '>';
  });
  html = html.replace(
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script\s*>|<link\b[^>]*>/gi,
    (tag) => {
      if (/^<script\b/i.test(tag)) return '';
      if (
        /^<link\b/i.test(tag) &&
        (/\bas=["']script["']/i.test(tag) ||
          /\brel=["'](?:modulepreload|prefetch|preconnect|dns-prefetch)["']/i.test(tag) ||
          /\bhref=["'](?:https?:)?\/\//i.test(tag))
      )
        return '';
      return tag;
    }
  );
  const serialized = JSON.stringify(payload).replaceAll('<', '\\u003c');
  const bootstrap =
    '<script type="application/json" id="offline-payload">' +
    serialized +
    '</script><script defer src="/offline-reader.js"></script>';
  html = html
    .replace(/<head\b[^>]*>/i, (head) => head + APPLY_LOCAL_PREFS)
    .replace(
      /<\/head>/i,
      '<link rel="stylesheet" href="/offline-reader.css"><style>#saved-before-mount :is(nav,footer,.site-masthead){display:none}</style></head>'
    )
    .replace(/<body\b[^>]*>/i, (body) => body + '<div id="saved-before-mount" inert>')
    .replace(/<\/body>/i, () => '</div>' + bootstrap + '</body>');
  return htmlResponse(html, saved, true);
}

// Called only in the short window between a replacement being fully written
// and its acknowledgement. A tab can close just after its IDB commit.
async function metadataHasReplacement(profileKey, episodeId, token) {
  try {
    return await new Promise((resolve) => {
      const open = indexedDB.open('shosetu-offline');
      open.onupgradeneeded = () => open.transaction.abort();
      open.onerror = open.onblocked = () => resolve(false);
      open.onsuccess = () => {
        const db = open.result;
        if (!db.objectStoreNames.contains('offline_episodes_v2')) {
          db.close();
          resolve(false);
          return;
        }
        const read = db
          .transaction('offline_episodes_v2')
          .objectStore('offline_episodes_v2')
          .get(profileKey + ':' + episodeId);
        read.onsuccess = () => {
          db.close();
          resolve(read.result?.replacementToken === token);
        };
        read.onerror = () => {
          db.close();
          resolve(false);
        };
      };
    });
  } catch {
    return false;
  }
}

function isCaptivePortalResponse(response, navigation) {
  // Browser navigation fetches use redirect:'manual' and return opaqueredirect
  // for legitimate same-origin redirects (such as / -> /library).
  if (!navigation && response.type === 'opaqueredirect') return true;
  if (response.redirected) {
    try {
      if (new URL(response.url).origin !== self.location.origin) return true;
    } catch {
      return true;
    }
  }
  const contentType = (response.headers?.get('content-type') || '').toLowerCase();
  // Captive portals frequently answer JSON API requests with an HTML login page.
  if (!navigation && response.ok && contentType.includes('text/html')) return true;
  return false;
}

async function serveReaderRequest(event, navigation, localOnly) {
  const { request: req, clientId, resultingClientId } = event;
  const initialProfile = profileKeyForClient(clientId);
  const path = offlinePath(req.url);
  let networkError = null;

  if (!localOnly && self.navigator?.onLine !== false) {
    const controller = new AbortController();
    const timeoutMs = navigation ? NAVIGATION_TIMEOUT_MS : API_TIMEOUT_MS;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(req, { signal: controller.signal });
      if (navigation && response.type === 'opaqueredirect') return response;
      // Captive portals hijack requests with cross-origin redirects or HTML on API routes.
      // Never retain a captive-portal 200 HTML response as networkError for API cache misses.
      if (!isCaptivePortalResponse(response, navigation)) {
        // Authentication and permanent errors retain their server-side meaning.
        if (response.status < 500 && response.status !== 408) return response;
        networkError = response;
      }
    } catch {
      // Offline, stalled network, or a transient gateway error.
    } finally {
      clearTimeout(timer);
    }
  }

  const startGen = clientId ? (clientProfileGen.get(clientId) ?? 0) : 0;
  let profileKey = initialProfile;
  if (!profileKey) {
    if (clientId) {
      const persisted = await readPersistedOfflineProfile(clientId);
      const unchanged = (clientProfileGen.get(clientId) ?? 0) === startGen;
      if (persisted === CLEARED_PROFILE_SENTINEL) {
        if (unchanged && !profileKeyByClient.has(clientId)) {
          clearedClients.add(clientId);
        } else {
          profileKey = profileKeyForClient(clientId);
        }
      } else if (unchanged) {
        profileKey = persisted;
      } else {
        profileKey = profileKeyForClient(clientId);
      }
    }
    // API requests must never use the global device fallback (including empty clientId).
    // Navigations may recover the device profile only when the client was not cleared.
    if (!profileKey && navigation && !(clientId && clearedClients.has(clientId))) {
      const deviceProfile = await readPersistedOfflineProfile('');
      if (deviceProfile && deviceProfile !== CLEARED_PROFILE_SENTINEL) {
        profileKey = deviceProfile;
      }
    }
  }
  const current = () => {
    if (!profileKey || (clientId && clearedClients.has(clientId))) return false;
    const active = profileKeyForClient(clientId);
    return active ? active === profileKey : !initialProfile;
  };
  const unavailable = () => networkError || Response.error();
  const empty = () => (navigation ? offlineShell(path, null, !localOnly) : unavailable());

  if (!current()) return empty();
  let response;
  const episodeId = navigation
    ? /^\/offline\/reader\/([a-zA-Z0-9_-]+)$/.exec(path)?.[1]
    : pathname(req.url).split('/').pop();

  if (episodeId) {
    const keys = episodeCacheKeys(profileKey, episodeId);
    const intents = await caches.open(DOWNLOAD_INTENT_PREFIX + profileKey);
    const receipt = await intents.match(keys.page);
    const intent = await receipt?.text();
    if (intent !== 'download' && intent !== 'remove' && current()) {
      const replacing =
        intent?.startsWith('replacing:') ||
        (intent?.startsWith('prepared:') &&
          !(await metadataHasReplacement(profileKey, episodeId, intent.slice('prepared:'.length))));
      const source = replacing ? previousKeys(episodeId) : keys;
      const cache = replacing
        ? intents
        : await caches.open(
            navigation ? pageDownloadCacheName(profileKey) : apiDownloadCacheName(profileKey)
          );
      const saved = await cache.match(navigation ? source.page : source.api);
      if (saved && navigation) {
        const apiCache = replacing ? intents : await caches.open(apiDownloadCacheName(profileKey));
        response = await savedReaderDocument(
          saved,
          await apiCache.match(source.api),
          profileKey,
          episodeId
        );
      } else {
        response = saved;
      }
    }
  }
  if (!current()) return empty();
  if (!response) {
    if (!navigation) return unavailable();
    response = await offlineShell(path, profileKey, !localOnly);
  }
  if (!current()) return empty();
  if (resultingClientId && navigation) {
    profileKeyByClient.set(resultingClientId, profileKey);
    await persistOfflineProfile(resultingClientId, profileKey);
  }
  return current() ? response : empty();
}

// ── Message channel ───────────────────────────────────────────────────────

self.addEventListener('message', (event) => {
  const data = event.data;
  if (data?.type === 'SKIP_WAITING') {
    self.skipWaiting();
    event.ports?.[0]?.postMessage({ success: true });
    return;
  }
  if (data?.type === 'SET_OFFLINE_PROFILE') {
    const sourceClientId = event.source?.id;
    const nextProfileKey = normalizeProfileKey(data.profileKey);
    if (sourceClientId) {
      bumpClientProfileGen(sourceClientId);
      clearedClients.delete(sourceClientId);
      if (profileKeyForClient(sourceClientId) !== nextProfileKey) {
        abortClientDownloads(sourceClientId);
      }
      profileKeyByClient.set(sourceClientId, nextProfileKey);
    }
    event.waitUntil(persistOfflineProfile(sourceClientId, nextProfileKey, true));
    return;
  }
  if (data?.type === 'CLEAR_OFFLINE_PROFILE') {
    const sourceClientId = event.source?.id;
    if (sourceClientId) {
      bumpClientProfileGen(sourceClientId);
      clearedClients.add(sourceClientId);
      abortClientDownloads(sourceClientId);
      profileKeyByClient.delete(sourceClientId);
      event.waitUntil(persistOfflineProfile(sourceClientId, CLEARED_PROFILE_SENTINEL));
    }
    return;
  }

  const port = event.ports?.[0];
  if (!port) return;

  const clientId = event.source?.id;
  const profileKey = normalizeProfileKey(data?.profileKey);
  const runCacheMutation = (handler) =>
    event.waitUntil(withDownloadCacheLock(profileKey, () => handler(data, port, clientId)));

  switch (data?.type) {
    case 'DOWNLOAD_EPISODE': // Old open tabs can still save after the worker updates.
    case 'DOWNLOAD_READER_SNAPSHOT':
      runCacheMutation(handleDownloadEpisode);
      break;
    case 'SETTLE_REPLACEMENT':
      event.waitUntil(
        withDownloadCacheLock(profileKey, async () => {
          try {
            if (!hasActiveDownloadProfile(clientId, profileKey)) throw new Error('Profile changed');
            await settleReplacement(
              profileKey,
              data.episodeId,
              data.token,
              data.committed === true
            );
            port.postMessage({ success: true });
          } catch {
            port.postMessage({ success: false });
          }
        })
      );
      break;
    case 'REMOVE_EPISODES':
      runCacheMutation(handleRemoveEpisodes);
      break;
    case 'RECONCILE_DOWNLOADS':
      runCacheMutation(handleReconcileDownloads);
      break;
    case 'HAS_DOWNLOAD':
      event.waitUntil(handleHasDownload(data, port, event.source?.id));
      break;
    case 'CLEAR_PROFILE_CACHE': {
      // Abort active downloads for the deleted profile BEFORE waiting on the cache lock.
      const rawKey = data?.profileKey;
      if (typeof rawKey === 'string' && PROFILE_KEY_PATTERN.test(rawKey)) {
        const targetProfile = rawKey.toLowerCase();
        for (const [cid, activeKey] of profileKeyByClient.entries()) {
          if (activeKey === targetProfile) abortClientDownloads(cid);
        }
      }
      runCacheMutation(handleClearProfileCache);
      break;
    }
    default:
      port.postMessage({ success: false, error: 'Unknown message type' });
  }
});

async function handleClearProfileCache(data, port) {
  const rawKey = data?.profileKey;
  if (typeof rawKey !== 'string' || !PROFILE_KEY_PATTERN.test(rawKey)) {
    port.postMessage({ success: false, error: 'Invalid profile key' });
    return;
  }
  const profileKey = rawKey.toLowerCase();
  // Abort any in-flight downloads for clients still pinned to the deleted profile.
  for (const [cid, activeKey] of profileKeyByClient.entries()) {
    if (activeKey === profileKey) abortClientDownloads(cid);
  }
  try {
    await Promise.all([
      caches.delete(pageDownloadCacheName(profileKey)),
      caches.delete(apiDownloadCacheName(profileKey)),
      caches.delete(DOWNLOAD_INTENT_PREFIX + profileKey),
    ]);
    port.postMessage({ success: true });
  } catch (err) {
    port.postMessage({
      success: false,
      error: err instanceof Error ? err.message : 'Cache cleanup failed',
    });
  }
}

async function handleDownloadEpisode(data, port, clientId) {
  const { episodeId, apiUrl, readerUrl, primaryTranslationId, originalOnly } = data;
  const profileKey = normalizeProfileKey(data.profileKey);
  if (
    typeof episodeId !== 'string' ||
    !/^[a-zA-Z0-9_-]+$/.test(episodeId) ||
    apiUrl !== '/api/reader/episodes/' + episodeId ||
    readerUrl !== '/reader/' + episodeId ||
    (primaryTranslationId != null && !PROFILE_KEY_PATTERN.test(primaryTranslationId))
  ) {
    port.postMessage({ success: false, error: 'Missing fields: episodeId, apiUrl, readerUrl' });
    return;
  }
  if (!hasActiveDownloadProfile(clientId, profileKey)) {
    port.postMessage({
      success: false,
      error: 'Offline profile is not active for this client',
      apiSizeBytes: 0,
      pageSizeBytes: 0,
      apiOk: false,
      pageOk: false,
    });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 45_000);
  registerDownloadController(clientId, controller);
  const assertActiveProfile = () => {
    if (controller.signal.aborted || !hasActiveDownloadProfile(clientId, profileKey)) {
      throw new Error('Offline download aborted or profile changed');
    }
  };
  let apiCache;
  let pageCache;
  let apiCacheKey;
  let pageCacheKey;
  let mutationStarted = false;
  let replacementToken = null;

  try {
    assertActiveProfile();
    const keys = episodeCacheKeys(profileKey, episodeId);
    apiCacheKey = keys.api;
    pageCacheKey = keys.page;

    // First resolve the chosen translation. Pin the subsequent HTML request to
    // that version even when the user saved from the catalog's default view.
    const apiReq = requestForUrl(
      apiUrl +
        (originalOnly === true
          ? '?snapshot=original'
          : primaryTranslationId
            ? '?primary=' + primaryTranslationId
            : '')
    );
    const apiRes = await fetch(apiReq, { signal: controller.signal });
    if (!apiRes.ok) throw new Error(`API fetch failed: ${apiRes.status}`);
    if (apiRes.headers.get(OFFLINE_PROFILE_HEADER) !== profileKey) {
      throw new Error('Profile changed; reopen the reader before downloading');
    }
    const payload = await apiRes.clone().json();
    if (payload?.episode?.id !== episodeId || !payload.episode.sourceTextJa?.trim()) {
      throw new Error('Episode text is not available');
    }
    const translation =
      payload.translation?.status === 'available' && payload.translation?.translatedText?.trim()
        ? payload.translation
        : null;
    if (originalOnly === true && translation) throw new Error('Original-only snapshot unavailable');
    if (primaryTranslationId && translation?.id !== primaryTranslationId) {
      throw new Error('The selected translation is no longer available');
    }
    const translationId = translation?.id ?? null;
    const pageReq = requestForUrl(
      readerUrl +
        (originalOnly === true
          ? '?snapshot=original'
          : translationId
            ? '?primary=' + encodeURIComponent(translationId)
            : '')
    );
    assertActiveProfile();
    const pageRes = await fetch(pageReq, { signal: controller.signal });
    if (!pageRes.ok) throw new Error(`Page fetch failed: ${pageRes.status}`);
    assertActiveProfile();
    const [apiBlob, pageBlob] = await Promise.all([apiRes.clone().blob(), pageRes.clone().blob()]);
    const pageHtml = await pageBlob.text();
    if (!readerHtmlBelongsToProfile(pageHtml, profileKey)) {
      throw new Error('Profile changed; reopen the reader before downloading');
    }
    const identity = /<div\b[^>]*\bdata-reader-episode-id="([^"]+)"[^>]*>/i.exec(pageHtml);
    if (
      !identity ||
      identity[1] !== episodeId ||
      !identity[0].includes('data-reader-translation-id="' + (translationId || '') + '"')
    ) {
      throw new Error('The reader version changed; retry the download');
    }
    await precacheReaderAssets(
      pageHtml,
      pageRes.url || pageReq.url,
      controller.signal,
      assertActiveProfile
    );
    assertActiveProfile();

    await cacheOfflineShell();
    assertActiveProfile();
    const intents = await caches.open(DOWNLOAD_INTENT_PREFIX + profileKey);
    const canonicalId = canonicalEpisodeId(readerUrl);
    const coordinated = data.coordinated && episodeId === canonicalId;
    [apiCache, pageCache] = await Promise.all([
      caches.open(apiDownloadCacheName(profileKey)),
      caches.open(pageDownloadCacheName(profileKey)),
    ]);
    assertActiveProfile();
    // Old open tabs do not know the replacement acknowledgement protocol.
    if (data.type === 'DOWNLOAD_READER_SNAPSHOT') {
      const receipt = await (await intents.match(pageCacheKey))?.text();
      if (receipt?.startsWith('replacing:') || receipt?.startsWith('prepared:')) {
        const token = receipt.split(':')[1];
        await settleReplacement(profileKey, episodeId, token, data.previousToken === token);
      }
      const [oldApi, oldPage] = await Promise.all([
        apiCache.match(apiCacheKey),
        pageCache.match(pageCacheKey),
      ]);
      if (oldApi && oldPage) {
        const previous = previousKeys(episodeId);
        const token = crypto.randomUUID();
        try {
          await intents.put(previous.api, oldApi);
          await intents.put(previous.page, oldPage);
          await intents.put(pageCacheKey, new Response('replacing:' + token));
        } catch (error) {
          await Promise.allSettled([intents.delete(previous.api), intents.delete(previous.page)]);
          throw error;
        }
        replacementToken = token;
      }
    }
    if (coordinated && !replacementToken) await intents.put(pageCacheKey, new Response('download'));
    assertActiveProfile();

    mutationStarted = true;
    await apiCache.put(apiCacheKey, apiRes);
    assertActiveProfile();
    await pageCache.put(pageCacheKey, pageRes);
    assertActiveProfile();
    if (replacementToken)
      await intents.put(pageCacheKey, new Response('prepared:' + replacementToken));
    else if (coordinated) await intents.put(pageCacheKey, new Response('download-complete'));
    else await intents.delete(pageCacheKey);
    assertActiveProfile();

    const apiSizeBytes = apiBlob.size;
    const pageSizeBytes = pageBlob.size;
    port.postMessage({
      success: true,
      apiSizeBytes,
      pageSizeBytes,
      translationId,
      replacementToken,
      novelTitleJa: payload.novel?.titleJa ?? null,
      novelTitleKo: payload.novel?.titleKo ?? null,
      apiOk: true,
      pageOk: true,
    });
  } catch (err) {
    controller.abort();
    // A switch may occur while Cache.put is resolving. Remove any partial A
    // entry so a B-authenticated response can never survive in A's partition.
    if (replacementToken) {
      await settleReplacement(profileKey, episodeId, replacementToken, false).catch(() => {});
    } else if (mutationStarted && !hasActiveDownloadProfile(clientId, profileKey)) {
      await Promise.allSettled([
        apiCache && apiCacheKey ? apiCache.delete(apiCacheKey) : undefined,
        pageCache && pageCacheKey ? pageCache.delete(pageCacheKey) : undefined,
      ]);
    }
    port.postMessage({
      success: false,
      error: err instanceof Error ? err.message : 'Download failed',
      apiSizeBytes: 0,
      pageSizeBytes: 0,
      apiOk: false,
      pageOk: false,
    });
  } finally {
    clearTimeout(timeout);
    unregisterDownloadController(clientId, controller);
  }
}

async function handleRemoveEpisodes(data, port, clientId) {
  const episodes = data?.episodes;
  const profileKey = normalizeProfileKey(data?.profileKey);
  if (!Array.isArray(episodes) || episodes.length === 0) {
    port.postMessage({ success: false, error: 'Missing or empty episodes array', removedCount: 0 });
    return;
  }
  if (!hasActiveDownloadProfile(clientId, profileKey)) {
    port.postMessage({
      success: false,
      error: 'Offline profile is not active for this client',
      removedCount: 0,
    });
    return;
  }

  try {
    const apiCache = await caches.open(apiDownloadCacheName(profileKey));
    const pageCache = await caches.open(pageDownloadCacheName(profileKey));
    if (!hasActiveDownloadProfile(clientId, profileKey)) {
      port.postMessage({
        success: false,
        error: 'Offline profile changed during removal',
        removedCount: 0,
      });
      return;
    }
    const intents = await caches.open(DOWNLOAD_INTENT_PREFIX + profileKey);
    if (data.coordinated) {
      for (const { readerUrl } of episodes) {
        if (!readerUrl || !canonicalEpisodeId(readerUrl)) continue;
        if (!hasActiveDownloadProfile(clientId, profileKey)) break;
        await intents.put(
          cacheRequestForProfile(requestForUrl(readerUrl), profileKey),
          new Response('remove')
        );
      }
    }
    let removedCount = 0;

    for (const ep of episodes) {
      if (ep.apiUrl) {
        if (!hasActiveDownloadProfile(clientId, profileKey)) {
          port.postMessage({
            success: false,
            error: 'Offline profile changed during removal',
            removedCount,
          });
          return;
        }
        const apiDeleted = await apiCache.delete(
          cacheRequestForProfile(requestForUrl(ep.apiUrl), profileKey)
        );
        if (!hasActiveDownloadProfile(clientId, profileKey)) {
          port.postMessage({
            success: false,
            error: 'Offline profile changed during removal',
            removedCount,
          });
          return;
        }
        if (apiDeleted) removedCount++;
      }
      if (ep.readerUrl) {
        const id = canonicalEpisodeId(ep.readerUrl);
        if (id) {
          const previous = previousKeys(id);
          await Promise.all([intents.delete(previous.api), intents.delete(previous.page)]);
        }
        if (!hasActiveDownloadProfile(clientId, profileKey)) {
          port.postMessage({
            success: false,
            error: 'Offline profile changed during removal',
            removedCount,
          });
          return;
        }
        const pageDeleted = await pageCache.delete(
          cacheRequestForProfile(requestForUrl(ep.readerUrl), profileKey)
        );
        if (data.coordinated && id) {
          await intents
            .delete(cacheRequestForProfile(requestForUrl(ep.readerUrl), profileKey))
            .catch(() => {});
        }
        if (!hasActiveDownloadProfile(clientId, profileKey)) {
          port.postMessage({
            success: false,
            error: 'Offline profile changed during removal',
            removedCount,
          });
          return;
        }
        if (pageDeleted) removedCount++;
      }
    }

    port.postMessage({ success: true, removedCount });
  } catch (err) {
    port.postMessage({
      success: false,
      error: err instanceof Error ? err.message : 'Remove failed',
      removedCount: 0,
    });
  }
}

async function handleReconcileDownloads(data, port, clientId) {
  const profileKey = normalizeProfileKey(data.profileKey);
  const active = () => hasActiveDownloadProfile(clientId, profileKey);
  if (!Array.isArray(data.episodeIds) || !active()) {
    port.postMessage({ success: false });
    return;
  }

  try {
    const [apiCache, pageCache, intents] = await Promise.all([
      caches.open(apiDownloadCacheName(profileKey)),
      caches.open(pageDownloadCacheName(profileKey)),
      caches.open(DOWNLOAD_INTENT_PREFIX + profileKey),
    ]);
    const [apiKeys, pageKeys, intentKeys] = await Promise.all([
      apiCache.keys(),
      pageCache.keys(),
      intents.keys(),
    ]);
    const existingApi = new Set(apiKeys.map(({ url }) => url));
    const existingPages = new Set(pageKeys.map(({ url }) => url));
    const knownIds = new Set(data.episodeIds);
    const pending = new Map();
    for (const key of intentKeys) {
      const id = canonicalEpisodeId(key.url);
      const intent = await intents.match(key);
      if (id && intent) pending.set(id, await intent.text());
    }

    const missingEpisodeIds = [];
    for (const id of new Set([...knownIds, ...pending.keys()])) {
      if (!active()) {
        port.postMessage({ success: false });
        return;
      }
      if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(id)) continue;
      const { api, page } = episodeCacheKeys(profileKey, id);
      const intent = pending.get(id);
      if (intent?.startsWith('replacing:') || intent?.startsWith('prepared:')) {
        if (!data.replacementTokens) continue; // Older client cannot authorize a replacement.
        const token = intent.split(':')[1];
        await settleReplacement(profileKey, id, token, data.replacementTokens[id] === token);
        if (knownIds.has(id)) continue;
      }
      const complete =
        knownIds.has(id) &&
        existingApi.has(api.url) &&
        existingPages.has(page.url) &&
        intent !== 'download' &&
        intent !== 'remove';
      if (!complete) {
        await Promise.all([apiCache.delete(api), pageCache.delete(page)]);
        if (knownIds.has(id)) missingEpisodeIds.push(id);
      }
      if (intent) await intents.delete(page);
    }
    port.postMessage(active() ? { success: true, missingEpisodeIds } : { success: false });
  } catch {
    port.postMessage({ success: false });
  }
}

async function handleHasDownload(data, port, clientId) {
  const { apiUrl, readerUrl } = data;
  const profileKey = normalizeProfileKey(data?.profileKey);
  if (!apiUrl || !readerUrl) {
    port.postMessage({ exists: false });
    return;
  }
  if (!hasActiveDownloadProfile(clientId, profileKey)) {
    port.postMessage({ exists: false });
    return;
  }

  try {
    const apiCache = await caches.open(apiDownloadCacheName(profileKey));
    const pageCache = await caches.open(pageDownloadCacheName(profileKey));
    if (!hasActiveDownloadProfile(clientId, profileKey)) {
      port.postMessage({ exists: false });
      return;
    }
    const [apiMatch, pageMatch] = await Promise.all([
      apiCache.match(cacheRequestForProfile(requestForUrl(apiUrl), profileKey)),
      pageCache.match(cacheRequestForProfile(requestForUrl(readerUrl), profileKey)),
    ]);
    if (!hasActiveDownloadProfile(clientId, profileKey)) {
      port.postMessage({ exists: false });
      return;
    }
    port.postMessage({ exists: !!(apiMatch && pageMatch) });
  } catch {
    port.postMessage({ exists: false });
  }
}
