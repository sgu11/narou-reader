// This document also runs after an offline cold launch, before any Next.js runtime exists.
(() => {
  'use strict';
  const root = document.documentElement;
  const profile = root.dataset.offlineProfile;
  const path = root.dataset.offlinePath || location.pathname;
  const isFallback =
    root.dataset.offlineFallback === 'true' || !location.pathname.startsWith('/offline');
  const novelId = /^\/offline\/novels\/([\w-]+)$/.exec(path)?.[1];
  const missingEpisode = /^\/offline\/reader\/([\w-]+)$/.exec(path)?.[1];
  const $ = (id) => document.getElementById(id);
  const read = (storage, key) => {
    try {
      return window[storage].getItem(key);
    } catch {
      return null;
    }
  };
  const cookie = (name) =>
    document.cookie
      .split('; ')
      .find((part) => part.startsWith(name + '='))
      ?.split('=')[1];
  const en =
    (root.dataset.locale ||
      read('localStorage', 'shosetu:offline-locale:' + profile) ||
      cookie('locale')) === 'en';
  root.lang = en ? 'en' : 'ko';
  const rawTheme = cookie('theme');
  root.dataset.theme = ['paper', 'sepia', 'night', 'system'].includes(rawTheme)
    ? rawTheme
    : 'sepia';
  const str = (ko, english) => (en ? english : ko);
  const shelfTitle = str('오프라인 서재', 'Offline library');
  const noTitle = str('제목 없는 작품', 'Untitled book');
  const storageKey = 'shosetu:offline-view:' + profile + ':' + path;
  const sessionPrefix = 'shosetu:reader-session:' + profile + ':';
  const syncAckPrefix = 'shosetu:reader-synced:' + profile + ':';
  const tabId =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : String(Date.now()) + '-' + Math.random().toString(36).slice(2);
  let broadcastChannel = null;
  const pageSize = 50;
  let view;
  try {
    view = JSON.parse(read('sessionStorage', storageKey)) || {};
  } catch {
    view = {};
  }
  let shown = Math.max(pageSize, Number(view.shown) || 0);
  let books = [];
  let book = null;
  let episodes = [];
  let syncing = false;
  let listBound = false;

  function make(tag, text, cls) {
    const node = document.createElement(tag);
    if (text !== null) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function request(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function formatBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '';
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }
  async function openDbReadonly() {
    const open = indexedDB.open('shosetu-offline');
    let fresh = false;
    open.onupgradeneeded = () => {
      fresh = true;
      open.transaction.abort(); // Leave schema creation and upgrades to the app.
    };
    try {
      return await request(open);
    } catch (err) {
      if (fresh) return null;
      throw err;
    }
  }
  async function catalog() {
    const db = await openDbReadonly();
    if (!db) return [[], []];
    try {
      const v2 = db.objectStoreNames.contains('offline_episodes_v2');
      if (!v2 && profile !== 'guest') return [[], []];
      const names = v2
        ? ['offline_episodes_v2', 'offline_novels_v2']
        : ['offline_episodes', 'offline_novels'];
      if (!db.objectStoreNames.contains(names[0])) return [[], []];
      const tx = db.transaction(names);
      return await Promise.all(
        names.map((name) => {
          const store = tx.objectStore(name);
          return request(v2 ? store.index('profileKey').getAll(profile) : store.getAll());
        })
      );
    } finally {
      db.close();
    }
  }
  function title(row) {
    return (en ? row.titleJa || row.titleKo : row.titleKo || row.titleJa) || '';
  }
  function episodeTitle(ep) {
    const n = en ? 'Ep. ' + ep.episodeNumber : ep.episodeNumber + '화';
    const text = title(ep);
    return text && text !== String(ep.episodeNumber) ? n + ' · ' + text : n;
  }
  function session(ep) {
    try {
      const raw = read('localStorage', sessionPrefix + ep.episodeId);
      const value = JSON.parse(raw);
      return Number.isFinite(value?.updatedAt) ? value : null;
    } catch {
      return null;
    }
  }
  function recency(episode) {
    return episode?.session?.lastOpenedAt ?? episode?.session?.updatedAt ?? 0;
  }
  function latest(rows) {
    return rows.reduce(
      (best, ep) => (ep.session && (!best || recency(best) < recency(ep)) ? ep : best),
      null
    );
  }
  function epUrl(id) {
    return '/offline/reader/' + encodeURIComponent(id);
  }
  function bookUrl(id) {
    return '/offline/novels/' + encodeURIComponent(id);
  }
  function bookCount(n) {
    return en ? n + (n === 1 ? ' book' : ' books') : '작품 ' + n + '개';
  }
  function episodeCount(n) {
    return en ? n + (n === 1 ? ' saved episode' : ' saved episodes') : '저장한 회차 ' + n + '개';
  }
  function formats(ep) {
    return ep.hasTranslation ? str('한국어 · 원문', 'Korean · Original') : str('원문', 'Original');
  }
  function progress(ep) {
    const n = ep.session?.progressPercent ?? ep.savedProgressPercent;
    return Number.isFinite(n) ? Math.round(Math.min(100, Math.max(0, n))) + '%' : '';
  }

  function updateNavControls() {
    const online = navigator.onLine;
    const backLink = $('back');
    const liveLink = $('live-link');
    const retryBtn = $('retry-btn');

    if (novelId || missingEpisode) {
      backLink.href = '/offline';
      backLink.textContent = '← ' + shelfTitle;
      backLink.hidden = false;
    } else if (online) {
      backLink.href = '/library';
      backLink.textContent = '← ' + str('전체 서재', 'Full library');
      backLink.hidden = false;
    } else {
      backLink.hidden = true;
    }

    if (isFallback) {
      retryBtn.textContent = str('온라인으로 다시 시도', 'Retry online');
      retryBtn.hidden = !online;
      liveLink.hidden = true;
    } else if (online && novelId) {
      liveLink.href = '/novels/' + encodeURIComponent(novelId);
      liveLink.textContent = str('온라인에서 열기', 'Open online');
      liveLink.hidden = false;
      retryBtn.hidden = true;
    } else {
      liveLink.hidden = true;
      retryBtn.hidden = true;
    }
  }

  function showEmptyState(message, ctaHref, ctaLabel) {
    $('empty-state').hidden = false;
    $('status').textContent = message;
    const cta = $('empty-cta');
    const retry = $('empty-retry');
    if (ctaHref && ctaLabel) {
      cta.href = ctaHref;
      cta.textContent = ctaLabel;
      cta.hidden = false;
    } else {
      cta.hidden = true;
    }
    if (isFallback) {
      retry.textContent = str('온라인으로 다시 시도', 'Retry online');
      retry.hidden = false;
    } else {
      retry.hidden = true;
    }
  }

  function hideEmptyState() {
    $('empty-state').hidden = true;
    $('status').textContent = '';
    $('empty-cta').hidden = true;
    $('empty-retry').hidden = true;
  }

  // ── Pending progress sync (IDB + unsynced localStorage sessions) ────────
  function readSyncAck(episodeId) {
    try {
      const parsed = JSON.parse(localStorage.getItem(syncAckPrefix + episodeId) || 'null');
      return Number.isFinite(parsed?.updatedAt) ? parsed : null;
    } catch {
      return null;
    }
  }

  function isLocalSessionUnsynced(episodeId, session) {
    if (
      !session ||
      session.needsSync !== true ||
      !Number.isFinite(session.updatedAt) ||
      session.updatedAt <= 0
    ) {
      return false;
    }
    const ack = readSyncAck(episodeId);
    if (!ack) return true;
    if (ack.updatedAt > session.updatedAt) return false;
    if (ack.updatedAt < session.updatedAt) return true;
    if (typeof session.syncToken === 'string') {
      return !Array.isArray(ack.tokens) || !ack.tokens.includes(session.syncToken);
    }
    return false;
  }

  function unsyncedLocalSessions() {
    const found = [];
    try {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (!key || !key.startsWith(sessionPrefix)) continue;
        const episodeId = key.slice(sessionPrefix.length);
        if (!episodeId) continue;
        const parsed = JSON.parse(localStorage.getItem(key) || 'null');
        if (isLocalSessionUnsynced(episodeId, parsed)) {
          found.push({
            episodeId,
            language: parsed.mode === 'ja' ? 'ja' : 'ko',
            scrollAnchor: typeof parsed.scrollAnchor === 'string' ? parsed.scrollAnchor : null,
            progressPercent: Number.isFinite(parsed.progressPercent)
              ? Math.round(Math.min(100, Math.max(0, parsed.progressPercent)))
              : null,
            updatedAt: parsed.updatedAt,
            syncToken: typeof parsed.syncToken === 'string' ? parsed.syncToken : undefined,
          });
        }
      }
    } catch {
      /* Storage unavailable */
    }
    return found;
  }

  function recordLocalSyncAck(episodeId, updatedAt, syncToken) {
    if (!Number.isFinite(updatedAt) || updatedAt <= 0) return;
    try {
      const prev = readSyncAck(episodeId);
      let next;
      if (!prev || updatedAt > prev.updatedAt) {
        next = syncToken ? { updatedAt, tokens: [syncToken] } : { updatedAt };
      } else if (updatedAt === prev.updatedAt) {
        if (syncToken) {
          const tokens = new Set(Array.isArray(prev.tokens) ? prev.tokens : []);
          tokens.add(syncToken);
          next = { updatedAt, tokens: [...tokens].slice(-8) };
        } else {
          next = prev;
        }
      } else {
        return;
      }
      localStorage.setItem(syncAckPrefix + episodeId, JSON.stringify(next));
    } catch {
      /* Non-fatal */
    }
  }

  async function isConfirmedProgressAck(res) {
    if (!res.ok) return false;
    if (res.redirected || res.type === 'opaqueredirect') return false;
    if (res.status === 204) return true;
    const contentType = (res.headers.get('content-type') || '').toLowerCase();
    if (contentType.includes('text/html')) return false;
    try {
      const body = await res.clone().json();
      return body !== null && typeof body === 'object' && body.ok === true;
    } catch {
      return false;
    }
  }

  async function loadPendingProgressRows() {
    const byEpisode = new Map();
    const db = await openDbReadonly();
    if (db) {
      try {
        if (db.objectStoreNames.contains('pending_progress_v2')) {
          const store = db.transaction('pending_progress_v2').objectStore('pending_progress_v2');
          const rows = await request(
            store
              .index('profileUpdatedAt')
              .getAll(IDBKeyRange.bound([profile, 0], [profile, Number.MAX_SAFE_INTEGER]))
          );
          for (const row of rows) byEpisode.set(row.episodeId, row);
        }
      } finally {
        db.close();
      }
    }
    for (const local of unsyncedLocalSessions()) {
      const existing = byEpisode.get(local.episodeId);
      if (!existing || existing.updatedAt < local.updatedAt) {
        byEpisode.set(local.episodeId, local);
      }
    }
    return [...byEpisode.values()].sort((a, b) => a.updatedAt - b.updatedAt);
  }

  async function deletePendingRow(episodeId, expectedUpdatedAt) {
    const db = await openDbReadonly();
    if (!db) return;
    try {
      if (!db.objectStoreNames.contains('pending_progress_v2')) return;
      const tx = db.transaction('pending_progress_v2', 'readwrite');
      const store = tx.objectStore('pending_progress_v2');
      const key = profile + ':' + episodeId;
      const existing = await request(store.get(key));
      if (existing && existing.updatedAt === expectedUpdatedAt) {
        await request(store.delete(key));
      }
    } finally {
      db.close();
    }
  }

  async function renderSyncBar() {
    if (!profile) return;
    const rows = await loadPendingProgressRows().catch(() => []);
    const bar = $('sync-bar');
    const text = $('sync-text');
    const btn = $('sync-btn');
    if (!rows.length) {
      bar.hidden = true;
      return;
    }
    bar.hidden = false;
    text.textContent = syncing
      ? str('읽기 기록을 동기화하는 중…', 'Syncing reading progress…')
      : navigator.onLine
        ? str(
            '동기화 대기 중인 읽기 기록 ' + rows.length + '건',
            'Reading progress updates pending: ' + rows.length
          )
        : str(
            '오프라인 읽기 기록 ' + rows.length + '건 · 연결되면 동기화됩니다',
            rows.length + ' reading updates queued · will sync when online'
          );
    btn.textContent = syncing ? str('동기화 중…', 'Syncing…') : str('지금 동기화', 'Sync now');
    btn.disabled = syncing;
    btn.hidden = !navigator.onLine;
  }

  async function syncPendingProgress() {
    if (!profile || !navigator.onLine || syncing) return;
    const rows = await loadPendingProgressRows().catch(() => []);
    if (!rows.length) {
      await renderSyncBar();
      return;
    }
    syncing = true;
    await renderSyncBar();
    try {
      for (const row of rows) {
        if (!navigator.onLine) break;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 15_000);
        try {
          const res = await fetch('/api/progress', {
            method: 'PUT',
            headers: {
              'Content-Type': 'application/json',
              'X-Shosetu-Offline-Profile': profile,
            },
            signal: controller.signal,
            body: JSON.stringify({
              episodeId: row.episodeId,
              language: row.language,
              scrollAnchor: row.scrollAnchor ?? null,
              progressPercent: row.progressPercent ?? null,
              clientUpdatedAt: new Date(row.updatedAt).toISOString(),
            }),
          });
          const contentType = (res.headers.get('content-type') || '').toLowerCase();
          const portalError =
            res.redirected || res.type === 'opaqueredirect' || contentType.includes('text/html');
          if (res.ok) {
            if (!(await isConfirmedProgressAck(res))) break;
            await deletePendingRow(row.episodeId, row.updatedAt).catch(() => {});
            recordLocalSyncAck(row.episodeId, row.updatedAt, row.syncToken);
          } else if (
            res.status >= 400 &&
            res.status < 500 &&
            res.status !== 408 &&
            res.status !== 409 &&
            res.status !== 429 &&
            !portalError
          ) {
            await deletePendingRow(row.episodeId, row.updatedAt).catch(() => {});
            recordLocalSyncAck(row.episodeId, row.updatedAt, row.syncToken);
          } else {
            break;
          }
        } catch {
          break;
        } finally {
          clearTimeout(timer);
        }
      }
    } finally {
      syncing = false;
      await renderSyncBar();
    }
  }

  // ── Direct download removal from /offline ───────────────────────────────
  function withProfileMetadataLock(run) {
    const locks = navigator.locks;
    return locks ? locks.request('shosetu:offline-metadata:' + profile, run) : run();
  }

  async function removeCachedEpisodes(targetEpisodes) {
    if (!targetEpisodes.length) return false;
    return withProfileMetadataLock(async () => {
      const sw = navigator.serviceWorker?.controller;
      // Distinguish explicit SW refusal (`rejected`) from missing/timed-out SW (`unavailable`).
      let swState = 'unavailable';
      if (sw) {
        swState = await new Promise((resolve) => {
          const channel = new MessageChannel();
          const timer = setTimeout(() => {
            channel.port1.close();
            resolve('unavailable');
          }, 10_000);
          channel.port1.onmessage = (event) => {
            clearTimeout(timer);
            channel.port1.close();
            resolve(event.data?.success === true ? 'removed' : 'rejected');
          };
          sw.postMessage(
            {
              type: 'REMOVE_EPISODES',
              profileKey: profile,
              coordinated: Boolean(navigator.locks),
              episodes: targetEpisodes.map((ep) => ({
                apiUrl: ep.apiUrl || '/api/reader/episodes/' + ep.episodeId,
                readerUrl: ep.readerUrl || '/reader/' + ep.episodeId,
              })),
            },
            [channel.port2]
          );
        });
      }
      if (swState === 'rejected') {
        return false;
      }
      if (swState === 'unavailable') {
        if (typeof caches === 'undefined') return false;
        try {
          const [apiCache, pageCache, intents] = await Promise.all([
            caches.open('reader-api-download:' + profile),
            caches.open('reader-page-download:' + profile),
            caches.open('reader-download-intents:' + profile),
          ]);
          for (const ep of targetEpisodes) {
            const apiUrl = new URL(
              ep.apiUrl || '/api/reader/episodes/' + ep.episodeId,
              location.origin
            );
            apiUrl.searchParams.set('__offline_profile', profile);
            const pageUrl = new URL(ep.readerUrl || '/reader/' + ep.episodeId, location.origin);
            pageUrl.searchParams.set('__offline_profile', profile);
            await Promise.all([
              apiCache.delete(new Request(apiUrl.toString())),
              pageCache.delete(new Request(pageUrl.toString())),
              intents.delete(new Request(pageUrl.toString())),
            ]);
          }
        } catch {
          return false;
        }
      }

      const db = await openDbReadonly();
      if (!db) return true;
      try {
        const v2 = db.objectStoreNames.contains('offline_episodes_v2');
        const epStoreName = v2 ? 'offline_episodes_v2' : 'offline_episodes';
        const novelStoreName = v2 ? 'offline_novels_v2' : 'offline_novels';
        const tx = db.transaction([epStoreName, novelStoreName], 'readwrite');
        const completed = new Promise((resolve, reject) => {
          tx.oncomplete = () => resolve();
          tx.onabort = () => reject(tx.error || new Error('Transaction aborted'));
          tx.onerror = () => reject(tx.error || new Error('Transaction failed'));
        });
        const epStore = tx.objectStore(epStoreName);
        const novelStore = tx.objectStore(novelStoreName);
        const affectedNovels = new Set();
        for (const ep of targetEpisodes) {
          affectedNovels.add(ep.novelId);
          await request(epStore.delete(v2 ? profile + ':' + ep.episodeId : ep.episodeId));
        }
        for (const affectedId of affectedNovels) {
          const remaining = await request(
            v2
              ? epStore.index('profileNovel').getAll(IDBKeyRange.only([profile, affectedId]))
              : epStore.getAll()
          );
          const forNovel = v2 ? remaining : remaining.filter((r) => r.novelId === affectedId);
          const novelKey = v2 ? profile + ':' + affectedId : affectedId;
          if (!forNovel.length) {
            await request(novelStore.delete(novelKey));
          } else {
            const titled = forNovel.find((r) => r.novelTitleJa || r.novelTitleKo);
            const nextNovel = {
              novelId: affectedId,
              titleJa: titled?.novelTitleJa || '',
              titleKo: titled?.novelTitleKo || null,
              episodeCount: forNovel.length,
              totalSizeBytes: forNovel.reduce((sum, r) => sum + (r.totalSizeBytes || 0), 0),
              lastDownloadedAt: Math.max(...forNovel.map((r) => r.downloadedAt || 0)),
            };
            if (v2) {
              nextNovel.profileKey = profile;
              nextNovel.storageKey = novelKey;
            }
            await request(novelStore.put(nextNovel));
          }
        }
        await completed;
      } catch {
        return false;
      } finally {
        db.close();
      }

      try {
        const channel = new BroadcastChannel('shosetu-offline');
        channel.postMessage({ type: 'downloads-changed', senderId: tabId });
        channel.close();
      } catch {
        /* BroadcastChannel optional */
      }
      return true;
    });
  }

  async function loadBooks() {
    const [records, novels] = await catalog();
    const groups = new Map(novels.map((novel) => [novel.novelId, { ...novel, episodes: [] }]));
    for (const ep of records) {
      if (!groups.has(ep.novelId)) groups.set(ep.novelId, { novelId: ep.novelId, episodes: [] });
      ep.session = session(ep);
      groups.get(ep.novelId).episodes.push(ep);
    }
    books = [...groups.values()].filter((group) => group.episodes.length);
    let apiCache;
    for (const group of books) {
      group.episodes.sort((a, b) => a.episodeNumber - b.episodeNumber);
      group.lastRead = latest(group.episodes);
      group.downloaded = group.episodes.reduce((max, ep) => Math.max(max, ep.downloadedAt), 0);
      group.totalSizeBytes = group.episodes.reduce((sum, ep) => sum + (ep.totalSizeBytes || 0), 0);
      const named = group.episodes.find((ep) => ep.novelTitleJa || ep.novelTitleKo);
      if (named) {
        group.titleKo = named.novelTitleKo;
        group.titleJa = named.novelTitleJa;
      }
      if (!named || !group.lastRead) {
        // Recover missing legacy book title or server-side reading position captured at download time.
        try {
          apiCache ??= await caches.open('reader-api-download:' + profile);
          const probe = [...group.episodes].sort((a, b) => b.downloadedAt - a.downloadedAt);
          let bestServerReadAt = -1;
          for (const ep of probe) {
            const key = new URL('/api/reader/episodes/' + ep.episodeId, location.origin);
            key.searchParams.set('__offline_profile', profile);
            const entry = await apiCache.match(key);
            if (!entry) continue;
            const payload = await entry.json();
            if (!named && payload?.novel?.id === group.novelId) {
              group.titleJa = payload.novel.titleJa;
              group.titleKo = payload.novel.titleKo;
            }
            if (!group.lastRead && payload?.episode?.id === ep.episodeId && payload?.progress) {
              const readAt = payload.progress.lastReadAt
                ? Date.parse(payload.progress.lastReadAt)
                : NaN;
              const hasReadAt = Number.isFinite(readAt) && readAt > 0;
              const pct = payload.progress.progressPercent;
              const hasPct = Number.isFinite(pct) && pct > 0;
              if (hasPct) {
                ep.savedProgressPercent = pct;
              }
              if (hasReadAt || hasPct) {
                const score = hasReadAt ? readAt : 0;
                if (score > bestServerReadAt) {
                  bestServerReadAt = score;
                  group.serverLastRead = ep;
                  group.serverLastReadAt = score;
                }
              }
            }
          }
        } catch {
          /* Metadata still lets the reader open other saved episodes. */
        }
      }
    }
    episodes = records;
  }

  function heading(text, subtitle = '') {
    $('title').textContent = text;
    document.title = text + ' · Shosetu Reader';
    $('subtitle').textContent = subtitle;
  }
  function feature(ep, group) {
    const section = $('feature');
    section.replaceChildren();
    section.hidden = !ep;
    if (!ep) return;
    const link = make('a', null, 'feature-link');
    link.href = epUrl(ep.episodeId);
    if (!book) link.append(make('p', title(group) || noTitle, 'meta'));
    const epHeading = make('h2', episodeTitle(ep));
    const detail = [formats(ep), progress(ep)].filter(Boolean).join(' · ');
    const resuming = Boolean(ep.session || Number.isFinite(ep.savedProgressPercent));
    link.append(
      epHeading,
      make('p', detail, 'meta'),
      make(
        'span',
        resuming ? str('이어 읽기 →', 'Continue reading →') : str('읽기 →', 'Start reading →'),
        'action'
      )
    );
    section.append(link);
  }
  function norm(value) {
    return String(value ?? '')
      .normalize('NFKC')
      .toLocaleLowerCase()
      .replace(/\s+/g, '');
  }
  function item(href, name, description, current, onRemove, removeLabel) {
    const link = make('a', null, 'item');
    link.href = href;
    if (current) link.setAttribute('aria-current', 'true');
    const text = make('div', null);
    text.append(make('strong', name), make('span', description, 'detail'));
    const arrow = make('span', '→', 'arrow');
    arrow.setAttribute('aria-hidden', 'true');
    link.append(text, arrow);
    const li = make('li', null, 'item-row');
    li.append(link);
    if (onRemove) {
      const btn = make('button', str('삭제', 'Remove'), 'remove-btn');
      btn.type = 'button';
      btn.setAttribute('aria-label', removeLabel);
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        await onRemove();
      });
      li.append(btn);
    }
    return li;
  }
  function list() {
    const query = norm($('search').value);
    const rows = book ? book.episodes : books;
    const matches = rows.filter((row) =>
      [row.titleJa, row.titleKo, book ? episodeTitle(row) : ''].some((v) => norm(v).includes(query))
    );
    if (!book) {
      matches.sort((a, b) => {
        if ($('sort').value !== 'title') {
          const byRead = recency(b.lastRead) - recency(a.lastRead);
          if (byRead || b.downloaded !== a.downloaded) return byRead || b.downloaded - a.downloaded;
        }
        return title(a).localeCompare(title(b), en ? 'en' : 'ko', { numeric: true });
      });
    }
    $('count').textContent = matches.length
      ? book
        ? episodeCount(matches.length)
        : bookCount(matches.length)
      : str('검색 결과가 없습니다.', 'No matches.');
    $('count').className = query ? '' : 'sr-only';
    const fragment = document.createDocumentFragment();
    for (const row of matches.slice(0, shown)) {
      if (book) {
        const active = row === (book.lastRead || book.serverLastRead);
        const detail = [
          formats(row),
          active ? str('읽던 회차', 'Last read') : '',
          progress(row),
          formatBytes(row.totalSizeBytes),
        ]
          .filter(Boolean)
          .join(' · ');
        fragment.append(
          item(
            epUrl(row.episodeId),
            episodeTitle(row),
            detail,
            active,
            async () => {
              const removed = await removeCachedEpisodes([row]);
              if (!removed) {
                $('status').textContent = str(
                  '오프라인 저장을 삭제하지 못했습니다. 다시 시도해 주세요.',
                  'Could not remove the offline download. Try again.'
                );
                $('empty-state').hidden = false;
                list();
                return;
              }
              await renderCatalog();
            },
            str(episodeTitle(row) + ' 저장 삭제', 'Remove ' + episodeTitle(row))
          )
        );
      } else {
        const currentEp = row.lastRead || row.serverLastRead;
        const detail = [
          episodeCount(row.episodes.length),
          formatBytes(row.totalSizeBytes),
          currentEp &&
            (en
              ? 'Last read: Ep. ' + currentEp.episodeNumber
              : '읽던 회차 ' + currentEp.episodeNumber + '화'),
        ]
          .filter(Boolean)
          .join(' · ');
        const bookName = title(row) || noTitle;
        fragment.append(
          item(
            bookUrl(row.novelId),
            bookName,
            detail,
            false,
            async () => {
              const ok = window.confirm(
                str(
                  '"' +
                    bookName +
                    '"의 저장된 회차 ' +
                    row.episodes.length +
                    '개를 모두 삭제할까요?',
                  'Remove all ' + row.episodes.length + ' saved episodes of "' + bookName + '"?'
                )
              );
              if (!ok) {
                list();
                return;
              }
              const removed = await removeCachedEpisodes(row.episodes);
              if (!removed) {
                $('status').textContent = str(
                  '오프라인 저장을 삭제하지 못했습니다. 다시 시도해 주세요.',
                  'Could not remove the offline download. Try again.'
                );
                $('empty-state').hidden = false;
                list();
                return;
              }
              await renderCatalog();
            },
            str(bookName + ' 저장 삭제', 'Remove ' + bookName)
          )
        );
      }
    }
    $('items').replaceChildren(fragment);
    $('more').hidden = shown >= matches.length;
  }
  function remember() {
    try {
      sessionStorage.setItem(
        storageKey,
        JSON.stringify({
          query: $('search').value,
          sort: $('sort').value,
          shown,
          scroll: window.scrollY,
          focus: document.activeElement?.getAttribute('href') || '',
        })
      );
    } catch {
      /* Browsing works without session storage. */
    }
  }

  async function renderCatalog() {
    await loadBooks();
    book = novelId ? books.find((row) => row.novelId === novelId) : null;
    if (novelId && !book) {
      heading(str('저장한 회차가 없는 작품입니다', 'No saved episodes for this book'));
      $('feature').hidden = true;
      $('catalog').hidden = true;
      showEmptyState(
        str(
          '온라인에서 회차를 저장하면 이 기기에서 바로 열 수 있어요.',
          'Save episodes while online to read this book on this device.'
        ),
        navigator.onLine ? '/novels/' + encodeURIComponent(novelId) : '/offline',
        navigator.onLine ? str('작품 페이지로 이동', 'Open book online') : shelfTitle
      );
      return;
    }
    if (!episodes.length) {
      heading(shelfTitle);
      $('feature').hidden = true;
      $('catalog').hidden = true;
      showEmptyState(
        str(
          '온라인에서 회차의 저장 버튼을 누르면 이 기기에서 읽을 수 있어요.',
          'Save an episode while online to read it here.'
        ),
        '/library',
        str('전체 서재로 이동', 'Go to Library')
      );
      return;
    }
    hideEmptyState();
    const rows = book ? book.episodes : episodes;
    const lastRead = latest(rows);
    const serverResume = book
      ? book.serverLastRead
      : books.reduce(
          (best, row) =>
            row.serverLastRead &&
            (!best || (row.serverLastReadAt ?? 0) > (best.serverLastReadAt ?? 0))
              ? row
              : best,
          null
        )?.serverLastRead;
    const first =
      lastRead || serverResume || (book ? book.episodes[0] : rows.length === 1 ? rows[0] : null);
    if (book) heading(title(book) || noTitle, episodeCount(rows.length));
    else heading(shelfTitle, [bookCount(books.length), episodeCount(rows.length)].join(' · '));
    feature(first, book || books.find((row) => row.novelId === first?.novelId));
    $('catalog').hidden = false;
    $('list-title').textContent = book
      ? str('저장한 회차', 'Saved episodes')
      : str('저장한 작품', 'Saved books');
    const placeholder = book
      ? str('회차 번호 또는 제목 검색', 'Search by episode number or title')
      : str('작품 제목 검색', 'Search by book title');
    $('search').placeholder = placeholder;
    $('search').setAttribute('aria-label', placeholder);
    if (!listBound) {
      $('search').value = typeof view.query === 'string' ? view.query : '';
    }
    $('search').hidden = rows.length === 1 && !$('search').value;
    if (!book && books.length > 1) {
      $('sort-label').hidden = false;
      $('sort-label').firstElementChild.textContent = str('작품 정렬', 'Sort books');
      if ($('sort').options.length === 0) {
        $('sort').add(new Option(str('최근 읽은 순', 'Last read'), 'recent'));
        $('sort').add(new Option(str('제목순', 'Title'), 'title'));
        $('sort').value = view.sort === 'title' ? 'title' : 'recent';
      }
    } else {
      $('sort-label').hidden = true;
    }
    $('more').textContent = str('더 보기', 'Show more');
    if (!listBound) {
      listBound = true;
      $('search').addEventListener('input', () => {
        shown = pageSize;
        list();
      });
      $('sort').addEventListener('change', () => {
        shown = pageSize;
        list();
      });
      $('more').addEventListener('click', () => {
        const index = $('items').childElementCount;
        shown += pageSize;
        list();
        $('items').children[index]?.firstElementChild?.focus();
      });
    }
    list();
  }

  async function init() {
    heading(shelfTitle);
    updateNavControls();
    $('retry-btn').addEventListener('click', () => location.reload());
    $('empty-retry').addEventListener('click', () => location.reload());
    $('sync-btn').addEventListener('click', () => void syncPendingProgress());
    window.addEventListener('online', () => {
      updateNavControls();
      void syncPendingProgress();
    });
    window.addEventListener('offline', () => {
      updateNavControls();
      void renderSyncBar();
    });

    if (!profile) {
      showEmptyState(
        str(
          '연결되면 서재에서 프로필을 다시 열어 주세요.',
          'Reconnect and open your profile in the library.'
        ),
        '/library',
        str('전체 서재로 이동', 'Go to Library')
      );
      return;
    }
    function openBroadcastChannel() {
      if (broadcastChannel || typeof BroadcastChannel === 'undefined') return;
      try {
        broadcastChannel = new BroadcastChannel('shosetu-offline');
        broadcastChannel.onmessage = (event) => {
          if (event.data?.type === 'downloads-changed' && event.data?.senderId !== tabId) {
            if (missingEpisode) {
              location.reload();
              return;
            }
            void renderCatalog();
            void renderSyncBar();
          }
        };
      } catch {
        broadcastChannel = null;
      }
    }
    function closeBroadcastChannel() {
      if (!broadcastChannel) return;
      try {
        broadcastChannel.close();
      } catch {
        /* ignore */
      }
      broadcastChannel = null;
    }

    openBroadcastChannel();
    window.addEventListener('pagehide', () => {
      remember();
      closeBroadcastChannel();
    });
    window.addEventListener('pageshow', (event) => {
      openBroadcastChannel();
      if (!event.persisted) return;
      if (missingEpisode || !isFallback) {
        location.reload(); // The episode may now be cached or last-read card changed in the reader.
      } else {
        updateNavControls();
        void renderCatalog();
        void renderSyncBar();
      }
    });

    if (missingEpisode) {
      heading(str('이 회차를 기기에서 열 수 없어요', 'This episode is unavailable on this device'));
      showEmptyState(
        str(
          '다른 저장 회차를 읽거나, 연결된 뒤 이 회차를 다시 저장해 주세요.',
          'Open another saved episode or save this one again when connected.'
        ),
        '/offline',
        shelfTitle
      );
      await renderSyncBar();
      if (navigator.onLine) void syncPendingProgress();
      return;
    }
    await renderCatalog();
    await renderSyncBar();
    if (navigator.onLine) void syncPendingProgress();

    requestAnimationFrame(() => {
      if (view.focus)
        [...document.links]
          .find((a) => a.getAttribute('href') === view.focus)
          ?.focus({ preventScroll: true });
      if (view.scroll > 0) window.scrollTo(0, view.scroll);
    });
  }

  // Always keep the active service worker informed of this document's profile partition
  // (including SW-served offline documents after SW idle restarts or empty resultingClientId).
  if (profile && 'serviceWorker' in navigator) {
    const publish = () =>
      navigator.serviceWorker.controller?.postMessage({
        type: 'SET_OFFLINE_PROFILE',
        profileKey: profile,
      });
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      publish();
      if (missingEpisode) location.reload();
    });
    publish();
    if (root.dataset.register === 'true') {
      navigator.serviceWorker
        .register('/sw.js', { scope: '/' })
        .then(publish)
        .catch(() => {});
    }
  }
  init().catch(() => {
    showEmptyState(
      str(
        '저장 목록을 읽지 못했어요. 브라우저의 기기 저장 공간을 확인해 주세요.',
        'Could not read your downloads. Check browser storage on this device.'
      ),
      '/library',
      str('전체 서재로 이동', 'Go to Library')
    );
  });
})();
