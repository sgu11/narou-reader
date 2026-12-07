// The service worker supplies an explicitly saved payload and the original SSR
// body for first paint. Mount shared controls without starting the Next router.
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { LocaleProvider } from '@/components/locale-provider';
import { OfflineBadge } from '@/components/offline-badge';
import { OfflineProgressSync } from '@/components/offline-progress-sync';
import { ProgressTracker } from '@/components/progress-tracker';
import { ChapterHeading } from '@/components/reader/chapter-heading';
import {
  ReaderFooterContent,
  ReaderToolbarContent,
  SavedReaderNavigation,
} from '@/components/reader/offline-controls';
import { ReaderModeProvider } from '@/components/reader/reader-mode';
import { ReaderText } from '@/components/reader/reader-text';
import { PacingBar } from '@/components/reader/pacing-bar';
import { StickyToolbar } from '@/components/reader/sticky-toolbar';
import { applyReaderPrefs, readReaderPrefsCookie } from '@/lib/reader-prefs';
import { readReadingSession } from '@/lib/offline/reading-session';
import type { ReaderPayload } from '@/modules/reader/api/schemas';
import { normalizeNewlines } from '@/modules/translation/domain/line-structure';
import '@/app/globals.css';

function renderSavedReader(payload: ReaderPayload) {
  const { episode, novel, navigation, translation, progress } = payload;
  const root = document.documentElement;
  const profile = root.dataset.offlineProfile;
  if (!profile || !episode?.sourceTextJa || !novel?.id) return;
  if ('serviceWorker' in navigator) {
    const publishProfile = () => {
      navigator.serviceWorker.controller?.postMessage({
        type: 'SET_OFFLINE_PROFILE',
        profileKey: profile,
      });
    };
    publishProfile();
    navigator.serviceWorker.addEventListener('controllerchange', publishProfile);
  }
  let locale: 'ko' | 'en' = root.lang === 'en' ? 'en' : 'ko';
  try {
    const savedLocale = localStorage.getItem('shosetu:offline-locale:' + profile);
    if (savedLocale === 'en' || savedLocale === 'ko') locale = savedLocale;
  } catch {
    /* Cached document language remains available. */
  }
  root.lang = locale;
  const theme = document.cookie
    .split('; ')
    .find((part) => part.startsWith('theme='))
    ?.slice(6);
  if (theme && ['paper', 'sepia', 'night', 'system'].includes(theme)) root.dataset.theme = theme;
  applyReaderPrefs(readReaderPrefsCookie());
  const translated =
    translation?.translatedText && translation.status === 'available'
      ? {
          id: translation.id,
          modelName: translation.modelName ?? '',
          translatedText: normalizeNewlines(translation.translatedText),
          translatedPreface: translation.translatedPreface
            ? normalizeNewlines(translation.translatedPreface)
            : null,
          translatedAfterword: translation.translatedAfterword
            ? normalizeNewlines(translation.translatedAfterword)
            : null,
        }
      : null;
  const saved = readReadingSession(profile, episode.id);
  const mode = translated
    ? saved?.translationId === translated.id
      ? saved.mode
      : (progress?.currentLanguage ?? (locale === 'ko' ? 'ko' : 'ja'))
    : 'ja';
  const title = (locale === 'ko' && novel.titleKo) || novel.titleJa;
  const lines = (s: string | null) => (s ? normalizeNewlines(s).split('\n') : []);
  const mount = document.createElement('div');
  mount.className = 'frame-paper paper-grain flex min-h-screen flex-col';
  mount.dataset.readerEpisodeId = episode.id;
  mount.dataset.readerTranslationId = translated?.id ?? '';
  document.body.replaceChildren(mount);
  flushSync(() =>
    createRoot(mount).render(
      <LocaleProvider locale={locale}>
        <OfflineProgressSync />
        <OfflineBadge savedReader />
        <PacingBar />
        <ReaderModeProvider
          episodeId={episode.id}
          initialMode={mode}
          initialTranslation={translated}
          lastReadAt={progress?.lastReadAt ?? null}
        >
          <SavedReaderNavigation
            episodeId={episode.id}
            novelId={novel.id}
            episodeNumber={episode.episodeNumber}
            previousId={navigation?.prevEpisodeId ?? null}
            nextId={navigation?.nextEpisodeId ?? null}
          >
            <StickyToolbar>
              <ReaderToolbarContent
                novelId={novel.id}
                episodeNumber={episode.episodeNumber}
                novelTitle={title}
              >
                {null}
              </ReaderToolbarContent>
            </StickyToolbar>
            <div
              data-reader-grid
              className="mx-auto grid w-full max-w-6xl flex-1 gap-8 px-5 py-7 sm:px-6 sm:py-10 lg:px-12"
            >
              <main className="reader-area mx-auto w-full">
                <ChapterHeading
                  episodeNumber={episode.episodeNumber}
                  titleJa={episode.titleJa}
                  titleKo={episode.titleKo}
                  locale={locale}
                  charCount={episode.sourceTextJa?.length}
                />
                <ReaderText
                  episodeId={episode.id}
                  paragraphs={lines(episode.sourceTextJa)}
                  sourceEmphasis={episode.sourceEmphasisJa}
                  legacySourceDotCounts={episode.legacySourceDotCounts}
                  preface={lines(episode.prefaceJa)}
                  afterword={lines(episode.afterwordJa)}
                />
                <ReaderFooterContent novelId={novel.id} episodeNumber={episode.episodeNumber}>
                  {null}
                </ReaderFooterContent>
              </main>
            </div>
            <ProgressTracker
              episodeId={episode.id}
              initialLanguage={mode === 'ja' ? 'ja' : 'ko'}
              lastReadAt={progress?.lastReadAt ?? null}
              initialTranslationId={translated?.id}
              initialScrollAnchor={progress?.scrollAnchor}
              initialProgressPercent={progress?.progressPercent}
            />
          </SavedReaderNavigation>
        </ReaderModeProvider>
      </LocaleProvider>
    )
  );
}

const bootstrap = document.getElementById('offline-payload');
if (bootstrap?.textContent) renderSavedReader(JSON.parse(bootstrap.textContent));
