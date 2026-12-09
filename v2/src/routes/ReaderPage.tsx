import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import {
  Fragment,
  Suspense,
  lazy,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { BookMarked, ChevronLeft, ChevronRight, Files, List, Type } from 'lucide-react';
import { getKoreanEmphasis } from '../../../src/modules/reader/domain/korean-emphasis';
import { isGlossaryName } from '../../../src/modules/translation/domain/glossary-entry';
import { hasMatchingLineStructure } from '../../../src/modules/translation/domain/line-structure';
import { ReaderCollection, ReaderTranslation } from '@v2/components/ReaderEpisodeActions';
import { v2Api } from '@v2/lib/api';
import { SOURCE_META, applyAmbientAura } from '@v2/lib/covers';
import { useInspector, useInspectorActions } from '@v2/lib/inspector-store';
import {
  getDownloadedEpisode,
  offlineDb,
  persistReadingProgress,
  readerEpisodeOptions,
  useLibraryIndex,
  useOfflineProfile,
  useOnline,
} from '@v2/lib/offline-db';
import { cacheOfflineReaderFonts } from '@v2/lib/offline-reader-fonts';
import { clamp, usePrefs, type V2GlossaryHighlight, type V2ReaderMode } from '@v2/lib/prefs';
import type { V2AlignedPair, V2GlossaryItem, V2ReaderEpisodeResponse } from '@v2/types/api';

const ReaderQuality = lazy(() =>
  import('@v2/components/ReaderQuality').then((module) => ({ default: module.ReaderQuality }))
);
const ReaderQualityLine = lazy(() =>
  import('@v2/components/ReaderQuality').then((module) => ({ default: module.ReaderQualityLine }))
);

const modes = [
  { id: 'ko', label: 'KO', name: '한국어' },
  { id: 'margin', label: 'JA·KO', name: '일본어와 한국어' },
  { id: 'ja', label: 'JA', name: '일본어 원문' },
] as const;

type EmphasisRange = { start: number; end: number; skipTo?: number };
type ReaderEpisode = V2ReaderEpisodeResponse['episode'] & {
  sourceEmphasisJa?: Record<string, EmphasisRange[]>;
  legacySourceDotCounts?: Record<string, number>;
};

const sectionNames = { preface: '머리말', body: '', afterword: '후기' };

export function ReaderEntry() {
  const library = useLibraryIndex();
  const current = library.data?.continueReading?.currentEpisodeId;
  if (current) return <Navigate to="/reader/$episodeId" params={{ episodeId: current }} replace />;

  return (
    <section className="empty-state reader-picker">
      <h1 className="page-h1">읽을 작품을 골라 주세요</h1>
      {library.isPending ? <p role="status">서재를 불러오는 중…</p> : null}
      {library.error && !library.data ? <p role="alert">{library.error.message}</p> : null}
      {library.data?.items.length ? (
        <div className="toc-list">
          {library.data.items.map((novel) => (
            <Link
              key={novel.novelId}
              className="toc-item"
              to="/novels/$novelId"
              params={{ novelId: novel.novelId }}
            >
              <span>{novel.titleKo || novel.titleJa}</span>
              <span aria-hidden="true">→</span>
            </Link>
          ))}
        </div>
      ) : (
        <Link className="v2-btn-soft" to="/">
          서재 열기
        </Link>
      )}
    </section>
  );
}

export function ReaderPage() {
  const { episodeId } = useParams({ from: '/reader/$episodeId' });
  const { primary } = useSearch({ from: '/reader/$episodeId' });
  const profileId = useOfflineProfile();
  const episode = useQuery({
    ...readerEpisodeOptions(profileId, episodeId, primary),
    placeholderData: (previous, query) =>
      query?.queryKey[2] === profileId && previous?.episode.id === episodeId ? previous : undefined,
    refetchInterval: (query) =>
      !query.state.data?.fromOffline && query.state.data?.episode.fetchStatus === 'fetching'
        ? 3_000
        : false,
  });

  if (episode.data && profileId) {
    return (
      <ReaderContent
        key={`${profileId}:${episodeId}`}
        data={episode.data}
        profileId={profileId}
        primary={primary}
        changingEdition={episode.isPlaceholderData}
        fromOffline={episode.data.fromOffline === true}
      />
    );
  }

  return (
    <section className="empty-state">
      {episode.isPending ? (
        <p role="status">회차를 불러오는 중…</p>
      ) : (
        <>
          <h1 className="page-h1">회차를 열 수 없습니다</h1>
          <p role="alert">{episode.error?.message}</p>
          {primary ? (
            <Link className="v2-btn-soft" to="/reader/$episodeId" params={{ episodeId }}>
              기본 번역판 열기
            </Link>
          ) : (
            <button className="v2-btn-soft" onClick={() => void episode.refetch()}>
              다시 시도
            </button>
          )}
          <Link className="v2-btn-soft" to="/">
            서재 열기
          </Link>
        </>
      )}
    </section>
  );
}

function alignedParagraphs({
  alignedPairs,
  episode,
  translation,
}: Pick<V2ReaderEpisodeResponse, 'alignedPairs' | 'episode' | 'translation'>): V2AlignedPair[] {
  if (alignedPairs.length) return alignedPairs;
  const sections = [
    ['preface', episode.prefaceJa, translation?.translatedPreface],
    ['body', episode.sourceTextJa, translation?.translatedText],
    ['afterword', episode.afterwordJa, translation?.translatedAfterword],
  ] as const;

  return sections.flatMap(([section, ja, ko]) => {
    const source = ja?.split(/\r?\n/) ?? [];
    const korean = translation?.status === 'available' ? (ko?.split(/\r?\n/) ?? []) : [];
    return Array.from({ length: Math.max(source.length, korean.length) }, (_, lineIndex) => ({
      id: `${section}-${lineIndex}`,
      section,
      lineIndex,
      ja: source[lineIndex] ?? '',
      ko: korean[lineIndex] ?? '',
    })).filter((pair) => pair.ja.trim() || pair.ko.trim());
  });
}

function glossaryMatcher(
  items: V2GlossaryItem[],
  field: 'termJa' | 'termKo',
  highlight: V2GlossaryHighlight
) {
  const terms = new Map<string, V2GlossaryItem>();
  if (highlight === 'off') return { terms, pattern: null };
  for (const item of items) {
    const term = item[field].trim();
    if (item.status === 'rejected' || !term) continue;
    const managed = isGlossaryName(item);
    if (highlight === 'suggested' && (item.status !== 'suggested' || !managed)) continue;
    const previous = terms.get(term);
    if (
      !previous ||
      (managed && !isGlossaryName(previous)) ||
      (item.status === 'confirmed' &&
        previous.status !== 'confirmed' &&
        managed === isGlossaryName(previous))
    ) {
      terms.set(term, item);
    }
  }
  const alternatives = [...terms.keys()]
    .sort((a, b) => b.length - a.length)
    .map((term) => term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return {
    terms,
    pattern: alternatives.length ? new RegExp(`(${alternatives.join('|')})`, 'gu') : null,
  };
}

function markedText(
  text: string,
  matcher: ReturnType<typeof glossaryMatcher> | null,
  selectedTermId: string | null,
  onTerm: (id: string) => void
): ReactNode {
  if (!matcher?.pattern) return text;
  return text.split(matcher.pattern).map((fragment, index) => {
    if (index % 2 === 0) return fragment;
    const term = matcher.terms.get(fragment)!;
    const suggested = term.status === 'suggested' && isGlossaryName(term);
    const className = [
      'g-term',
      suggested ? 'suggested' : '',
      selectedTermId === term.id ? 'selected' : '',
    ]
      .filter(Boolean)
      .join(' ');
    return (
      <mark
        className={className}
        key={index}
        role="link"
        tabIndex={0}
        aria-label={`${fragment} · ${suggested ? '미확정 용어' : '용어집'}`}
        onClick={(event) => {
          event.stopPropagation();
          onTerm(term.id);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            event.stopPropagation();
            onTerm(term.id);
          }
        }}
      >
        {fragment}
      </mark>
    );
  });
}

function renderProse(text: string, mark: (text: string) => ReactNode, emphasis?: EmphasisRange[]) {
  if (emphasis?.length) {
    const result: ReactNode[] = [];
    let cursor = 0;
    for (const { start, end, skipTo = end } of emphasis) {
      if (start < cursor || end <= start || skipTo < end || skipTo > text.length) return mark(text);
      result.push(
        <Fragment key={start}>
          {mark(text.slice(cursor, start))}
          <span className="em-dot">{mark(text.slice(start, end))}</span>
        </Fragment>
      );
      cursor = skipTo;
    }
    result.push(<Fragment key={text.length}>{mark(text.slice(cursor))}</Fragment>);
    return result;
  }

  if (!text.includes('<span class="em-dot">')) return mark(text);
  return text.split(/<span class="em-dot">([^<>]+)<\/span>/g).map((part, index) =>
    index % 2 ? (
      <span className="em-dot" key={index}>
        {mark(part)}
      </span>
    ) : (
      <Fragment key={index}>{mark(part)}</Fragment>
    )
  );
}

function visibleAnchor(prose: HTMLElement | null) {
  const paragraphs = prose?.querySelectorAll<HTMLElement>('[data-reader-anchor]');
  return (
    Array.from(paragraphs ?? []).find(
      (paragraph) => paragraph.getBoundingClientRect().bottom > 82
    ) ?? paragraphs?.[paragraphs.length - 1]
  );
}

function useReadingProgress({
  data,
  prose,
  profileId,
  mode,
  active,
}: {
  data: V2ReaderEpisodeResponse;
  prose: RefObject<HTMLDivElement | null>;
  profileId: string;
  mode: V2ReaderMode;
  active: boolean;
}) {
  const client = useQueryClient();
  const initial = useRef(data.progress);
  const language = useRef<'ko' | 'ja'>(mode === 'ja' ? 'ja' : 'ko');
  const capture = useRef<() => void>(() => {});
  const {
    id: episodeId,
    episodeNumber,
    titleKo: episodeTitleKo,
    titleJa: episodeTitleJa,
  } = data.episode;
  const { id: novelId } = data.novel;

  useLayoutEffect(() => {
    language.current = mode === 'ja' ? 'ja' : 'ko';
    capture.current();
  }, [mode]);

  useLayoutEffect(() => {
    if (!active) return;
    let cancelled = false;
    let ready = false;
    let timer: number | undefined;
    let lastPosition: string | undefined;
    let pending = false;
    let inFlight: Promise<void> | undefined;

    function save() {
      if (!ready || !pending) return;
      pending = false;
      window.clearTimeout(timer);
      const anchor = visibleAnchor(prose.current);
      if (!anchor) return;
      const scrollAnchor = anchor.dataset.legacyAnchor ?? anchor.dataset.readerAnchor ?? null;
      const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
      const progressPercent =
        maxScroll > 0 ? Math.round(clamp((window.scrollY / maxScroll) * 100, 0, 100)) : 0;
      const position = `${language.current}:${scrollAnchor}:${progressPercent}`;
      if (position === lastPosition) return;
      lastPosition = position;
      const clientUpdatedAt = new Date().toISOString();
      const currentLanguage = language.current;
      inFlight = persistReadingProgress({
        profileId,
        novelId,
        episodeId,
        episodeNumber,
        episodeTitleKo,
        episodeTitleJa,
        language: currentLanguage,
        scrollAnchor,
        progressPercent,
        clientUpdatedAt,
      })
        .then(() => {
          client.setQueriesData<V2ReaderEpisodeResponse>(
            { queryKey: ['v2', 'reader-episode', profileId, episodeId] },
            (previous) => {
              if (
                !previous ||
                (previous.progress?.lastReadAt && previous.progress.lastReadAt > clientUpdatedAt)
              )
                return previous;
              return {
                ...previous,
                progress: {
                  currentLanguage,
                  scrollAnchor,
                  progressPercent,
                  lastReadAt: clientUpdatedAt,
                },
              };
            }
          );
        })
        .catch(() => {
          if (lastPosition === position) lastPosition = undefined;
        });
    }

    function schedule() {
      if (!ready) return;
      pending = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(save, 550);
    }

    function flushVisibility() {
      if (document.visibilityState === 'hidden') save();
    }

    void offlineDb.pendingProgress
      .get([profileId, novelId])
      .catch(() => undefined)
      .then((local) => {
        if (cancelled) return;
        const progress =
          local?.episodeId === episodeId &&
          local.clientUpdatedAt > (initial.current?.lastReadAt ?? '')
            ? local
            : initial.current;
        const anchorId = progress?.scrollAnchor;
        if (anchorId) {
          const rows = Array.from(
            prose.current?.querySelectorAll<HTMLElement>('[data-reader-anchor]') ?? []
          );
          const anchor = rows.find(
            (row) => row.dataset.readerAnchor === anchorId || row.dataset.legacyAnchor === anchorId
          );
          if (anchor) anchor.scrollIntoView({ block: 'start' });
          else if (progress?.progressPercent) {
            window.scrollTo(
              0,
              ((document.documentElement.scrollHeight - window.innerHeight) *
                progress.progressPercent) /
                100
            );
          }
        } else if (progress?.progressPercent) {
          window.scrollTo(
            0,
            ((document.documentElement.scrollHeight - window.innerHeight) *
              progress.progressPercent) /
              100
          );
        }
        ready = true;
        capture.current = schedule;
        if (!initial.current?.lastReadAt && local?.episodeId !== episodeId) schedule();
        window.addEventListener('scroll', schedule, { passive: true });
        window.addEventListener('pagehide', save);
        document.addEventListener('visibilitychange', flushVisibility);
      });

    return () => {
      cancelled = true;
      save();
      window.clearTimeout(timer);
      capture.current = () => {};
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('pagehide', save);
      document.removeEventListener('visibilitychange', flushVisibility);
      if (inFlight)
        void inFlight.then(() =>
          client.invalidateQueries({
            predicate: ({ queryKey }) =>
              queryKey[0] === 'v2' && /^library/.test(String(queryKey[1])),
          })
        );
    };
  }, [
    active,
    client,
    episodeId,
    episodeNumber,
    episodeTitleJa,
    episodeTitleKo,
    novelId,
    profileId,
    prose,
  ]);
}

function ReaderContent({
  data,
  profileId,
  primary,
  changingEdition,
  fromOffline,
}: {
  data: V2ReaderEpisodeResponse;
  profileId: string;
  primary?: string;
  changingEdition: boolean;
  fromOffline: boolean;
}) {
  const { episode, novel, navigation, translation, translations, v2Glossary } = data;
  const client = useQueryClient();
  const navigate = useNavigate();
  const online = useOnline();
  const { review, section, line } = useSearch({ from: '/reader/$episodeId' });
  const qualityReview = review === 'quality';
  const {
    readerFont,
    readerMode,
    setReaderMode,
    glossaryHighlight,
    showGlossaryMarks,
    setShowGlossaryMarks,
  } = usePrefs();
  const { setNovelContext, openInspector, closeInspector } = useInspectorActions();
  const { selectedTermId, activeTab, inspectorOpen } = useInspector();
  const [peeked, setPeeked] = useState<Set<string>>(() => new Set());
  const [tocOpen, setTocOpen] = useState(false);
  const prose = useRef<HTMLDivElement>(null);
  const modeAnchor = useRef<{ node: HTMLElement; top: number } | null>(null);

  const downloadKey = ['v2', 'downloaded-episode', profileId, episode.id, primary] as const;
  const saved = useQuery({
    queryKey: downloadKey,
    queryFn: async () => (await getDownloadedEpisode(profileId, episode.id, primary)) ?? null,
    staleTime: 0,
    networkMode: 'always',
  });
  const isSaved = Boolean(saved.data);
  const offline = useMutation({
    networkMode: 'always',
    mutationFn: async () => {
      if (saved.data) {
        await offlineDb.downloadedEpisodes.delete([profileId, episode.id, saved.data.edition]);
        return;
      }
      await offlineDb.downloadedEpisodes.put({
        profileId,
        episodeId: episode.id,
        novelId: novel.id,
        edition: primary ?? 'default',
        savedAt: Date.now(),
        data,
      });
      void cacheOfflineReaderFonts(readerFont);
    },
    onSuccess: () =>
      client.invalidateQueries({ queryKey: ['v2', 'downloaded-episode', profileId, episode.id] }),
  });

  useEffect(() => {
    applyAmbientAura(novel.id, data.sourceType);
    return () => {
      document.documentElement.style.removeProperty('--aura-1');
      document.documentElement.style.removeProperty('--aura-2');
    };
  }, [novel.id, data.sourceType]);
  useEffect(() => () => setNovelContext(null), [setNovelContext]);
  useEffect(() => setNovelContext(novel.id, v2Glossary), [novel.id, setNovelContext, v2Glossary]);

  const { nextEpisodeId, prevEpisodeId } = navigation;
  useEffect(() => {
    if (!online) return;
    const ids = [nextEpisodeId, prevEpisodeId];
    for (const id of ids) if (id) void client.prefetchQuery(readerEpisodeOptions(profileId, id));
  }, [client, nextEpisodeId, online, prevEpisodeId, profileId]);

  const { sourceEmphasisJa, legacySourceDotCounts } = episode as ReaderEpisode;
  const sourceText = episode.sourceTextJa;
  const translatedText = translation?.translatedText;
  const alignedEmphasis = useMemo(
    () =>
      Boolean(
        (sourceEmphasisJa || legacySourceDotCounts) &&
        sourceText &&
        translatedText &&
        hasMatchingLineStructure(sourceText, translatedText)
      ),
    [sourceEmphasisJa, legacySourceDotCounts, sourceText, translatedText]
  );
  const { alignedPairs } = data;
  const pairs = useMemo(
    () => alignedParagraphs({ alignedPairs, episode, translation }),
    [alignedPairs, episode, translation]
  );
  const matchers = useMemo(
    () => ({
      ja: glossaryMatcher(v2Glossary, 'termJa', glossaryHighlight),
      ko: glossaryMatcher(v2Glossary, 'termKo', glossaryHighlight),
    }),
    [glossaryHighlight, v2Glossary]
  );
  const hasTranslation = pairs.some((pair) => pair.ko);
  const mode = hasTranslation ? (qualityReview ? 'margin' : readerMode) : 'ja';
  const modeIndex = modes.findIndex((option) => option.id === mode);
  const currentMode = modes[modeIndex];
  const nextMode = modes[(modeIndex + 1) % modes.length];
  const readable = pairs.some((pair) => pair.ja || pair.ko);
  useReadingProgress({ data, prose, profileId, mode, active: readable && !qualityReview });

  useLayoutEffect(() => {
    const anchor = modeAnchor.current;
    if (!anchor) return;
    if (anchor.node.isConnected)
      window.scrollBy(0, anchor.node.getBoundingClientRect().top - anchor.top);
    modeAnchor.current = null;
  }, [mode]);

  function changeMode(next: V2ReaderMode) {
    if (next === mode) return;
    const node = visibleAnchor(prose.current);
    if (node) modeAnchor.current = { node, top: node.getBoundingClientRect().top };
    setReaderMode(next);
  }

  function openGlossary(termId: string) {
    openInspector('glossary', {
      novelId: novel.id,
      glossaryItems: v2Glossary,
      termId,
    });
  }

  function togglePeek(id: string) {
    setPeeked((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const title =
    (mode === 'ja' ? episode.titleJa : episode.titleKo || episode.titleJa) ??
    `제${episode.episodeNumber}화`;
  const meter = navigation.totalEpisodes
    ? `${episode.episodeNumber} / ${navigation.totalEpisodes}화`
    : `제${episode.episodeNumber}화`;

  return (
    <>
      <article className={mode === 'margin' ? 'reader-wrap margin-mode' : 'reader-wrap'}>
        <header className="ch-header">
          <p className="ch-kicker">
            {SOURCE_META[data.sourceType].label} · {novel.titleKo || novel.titleJa} · 제
            {episode.episodeNumber}화
          </p>
          <h1 className="ch-h1" lang={mode === 'ja' ? 'ja' : undefined}>
            {title}
          </h1>
          {mode !== 'ja' && episode.titleJa && episode.titleJa !== title ? (
            <p className="ch-ja" lang="ja">
              {episode.titleJa}
            </p>
          ) : null}
          <div className="ch-tools">
            {translations.length ? (
              <select
                className="sort-sel edition-select"
                aria-label="번역판"
                value={primary ?? ''}
                onChange={(event) => {
                  void navigate({
                    to: '/reader/$episodeId',
                    params: { episodeId: episode.id },
                    search: { primary: event.target.value || undefined, review, section, line },
                    resetScroll: false,
                  });
                }}
              >
                <option value="">기본 번역판</option>
                {translations.map((edition) => (
                  <option key={edition.id} value={edition.id}>
                    {edition.modelName}
                    {edition.isCanonical ? ' · 대표' : ''}
                    {edition.hasWarnings ? ' · 검토 필요' : ''}
                  </option>
                ))}
              </select>
            ) : null}
            <button
              className="v2-btn-soft"
              aria-pressed={isSaved}
              disabled={!readable || changingEdition || saved.isPending || offline.isPending}
              onClick={() => offline.mutate()}
            >
              {offline.isPending ? '처리 중…' : isSaved ? '✓ 오프라인 저장됨' : '↓ 오프라인 저장'}
            </button>
            {!qualityReview && episode.sourceTextJa?.trim() ? (
              <ReaderTranslation
                data={data}
                profileId={profileId}
                fromOffline={fromOffline}
                changingEdition={changingEdition}
              />
            ) : null}
            {hasTranslation && !qualityReview ? (
              <Suspense fallback={null}>
                <ReaderQuality
                  data={data}
                  profileId={profileId}
                  fromOffline={fromOffline}
                  changingEdition={changingEdition}
                />
              </Suspense>
            ) : null}
          </div>
          {!online || fromOffline ? <p className="ch-hint">오프라인</p> : null}
          {mode === 'ko' ? <p className="ch-hint">문단을 눌러 원문 보기</p> : null}
          {readable && !hasTranslation && readerMode !== 'ja' ? (
            <p className="ch-hint">한국어 번역이 없어 원문을 표시합니다.</p>
          ) : null}
          {offline.error ? (
            <p role="alert" className="v2-error">
              {offline.error.message}
            </p>
          ) : null}
        </header>
        {qualityReview ? (
          <Suspense fallback={null}>
            <ReaderQuality
              data={data}
              profileId={profileId}
              fromOffline={fromOffline}
              changingEdition={changingEdition}
            />
          </Suspense>
        ) : null}
        {readable ? (
          <div ref={prose} className="prose-stack">
            {pairs.map((pair, index) => {
              if (mode === 'ja' && !pair.ja) return null;
              const sectionLabel =
                pairs[index - 1]?.section !== pair.section ? sectionNames[pair.section] : '';
              const showingPeek = peeked.has(pair.id);
              const canPeek = mode === 'ko' && Boolean(pair.ja) && Boolean(pair.ko);
              const displayJa = pair.ja && (mode !== 'ko' || !pair.ko || showingPeek);
              const displayKo = pair.ko && mode !== 'ja';
              const mark = (text: string, lang: 'ja' | 'ko') =>
                markedText(
                  text,
                  glossaryHighlight !== 'off' ? matchers[lang] : null,
                  selectedTermId,
                  openGlossary
                );
              const sourceEmphasis =
                pair.section === 'body' ? sourceEmphasisJa?.[pair.lineIndex] : undefined;
              const expected = sourceEmphasis?.length ?? legacySourceDotCounts?.[pair.lineIndex];
              const koreanEmphasis =
                pair.section === 'body' && alignedEmphasis
                  ? getKoreanEmphasis(pair.ko, expected)
                  : undefined;
              const selectedQualityLine =
                qualityReview && pair.ja && pair.section === section && pair.lineIndex + 1 === line;
              return (
                <Fragment key={pair.id}>
                  {sectionLabel ? <h2 className="prose-section">{sectionLabel}</h2> : null}
                  <div
                    className={
                      selectedQualityLine
                        ? 'p-block scroll-mt-24 rounded-md bg-[var(--jade-soft)] focus-visible:outline-[var(--jade)]'
                        : canPeek
                          ? 'p-block can-peek'
                          : 'p-block'
                    }
                    id={pair.ja ? `reader-line-${pair.section}-${pair.lineIndex + 1}` : undefined}
                    tabIndex={selectedQualityLine ? -1 : undefined}
                    data-reader-anchor={pair.id}
                    data-legacy-anchor={
                      pair.section === 'body' && pair.ja ? `p-${pair.lineIndex}` : undefined
                    }
                    onClick={
                      canPeek
                        ? () => {
                            if (!window.getSelection()?.toString()) togglePeek(pair.id);
                          }
                        : undefined
                    }
                  >
                    {displayJa ? (
                      <p
                        lang="ja"
                        className={
                          mode === 'ja' || !pair.ko
                            ? 'p-ko p-ja-full'
                            : showingPeek && mode === 'ko'
                              ? 'p-ja peeked'
                              : 'p-ja'
                        }
                      >
                        {renderProse(pair.ja, (text) => mark(text, 'ja'), sourceEmphasis)}
                      </p>
                    ) : null}
                    {displayKo ? (
                      <p lang="ko" className="p-ko">
                        {renderProse(pair.ko, (text) => mark(text, 'ko'), koreanEmphasis)}
                      </p>
                    ) : null}
                    {canPeek ? (
                      <button
                        className="peek-key"
                        aria-expanded={showingPeek}
                        onClick={(event) => {
                          event.stopPropagation();
                          togglePeek(pair.id);
                        }}
                      >
                        {showingPeek ? '이 문단 원문 닫기' : '이 문단 원문 보기'}
                      </button>
                    ) : null}
                  </div>
                  {selectedQualityLine ? (
                    <Suspense fallback={null}>
                      <ReaderQualityLine
                        data={data}
                        profileId={profileId}
                        fromOffline={fromOffline}
                        changingEdition={changingEdition}
                      />
                    </Suspense>
                  ) : null}
                </Fragment>
              );
            })}
          </div>
        ) : episode.fetchStatus === 'fetched' ? (
          <p className="empty-state">아직 읽을 수 있는 본문이 없습니다.</p>
        ) : (
          <ReaderCollection
            episode={episode}
            novelId={novel.id}
            profileId={profileId}
            fromOffline={fromOffline}
          />
        )}
        <footer className="reader-end">
          {prevEpisodeId ? (
            <Link
              className="v2-btn-soft"
              to="/reader/$episodeId"
              params={{ episodeId: prevEpisodeId }}
            >
              ← 이전 화
            </Link>
          ) : (
            <span />
          )}
          <span className="mono-muted tnum">{meter}</span>
          {nextEpisodeId ? (
            <Link
              className="v2-btn-primary"
              to="/reader/$episodeId"
              params={{ episodeId: nextEpisodeId }}
            >
              다음 화 →
            </Link>
          ) : (
            <span />
          )}
        </footer>
      </article>
      <div className="reader-dock" role="toolbar" aria-label="플로팅 리더 제어">
        <EpisodeArrow episodeId={prevEpisodeId} direction="previous" />
        <span className="rd-sep" aria-hidden="true" />
        <div className="rd-group">
          <Link
            className="rd-btn rd-icon"
            to="/novels/$novelId"
            params={{ novelId: novel.id }}
            search={{ episode: episode.id }}
            resetScroll={false}
            aria-label="회차 목록으로 돌아가기"
            title="회차 목록"
          >
            <Files size={16} strokeWidth={1.9} aria-hidden="true" />
          </Link>
          <button
            type="button"
            className="rd-btn rd-icon"
            aria-label="목차 열기"
            title="목차"
            aria-expanded={tocOpen}
            onClick={() => setTocOpen(true)}
          >
            <List size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="rd-btn rd-mode"
            aria-label={`표시 언어: ${currentMode.name}`}
            title={
              qualityReview
                ? '품질 검토에서 원문과 번역을 함께 표시합니다'
                : hasTranslation
                  ? `다음 표시 언어: ${nextMode.name}`
                  : '일본어 원문만 제공됩니다'
            }
            disabled={!hasTranslation || qualityReview}
            onClick={() => changeMode(nextMode.id)}
          >
            {currentMode.label}
          </button>
          <button
            type="button"
            className={`rd-btn rd-icon${glossaryHighlight === 'all' ? ' jade-on' : glossaryHighlight === 'suggested' ? ' shu-on' : ''}`}
            aria-label="본문 용어 강조"
            title={showGlossaryMarks ? '본문 용어 강조 끄기' : '본문 용어 강조 켜기'}
            aria-pressed={showGlossaryMarks}
            onClick={() => setShowGlossaryMarks(!showGlossaryMarks)}
          >
            <BookMarked size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="rd-btn rd-icon"
            aria-label="조판 설정"
            title="조판 설정"
            aria-expanded={inspectorOpen && activeTab === 'typo'}
            onClick={() => {
              if (inspectorOpen && activeTab === 'typo') closeInspector();
              else openInspector('typo');
            }}
          >
            <Type size={16} strokeWidth={1.9} aria-hidden="true" />
          </button>
        </div>
        <span className="rd-sep" aria-hidden="true" />
        <EpisodeArrow episodeId={nextEpisodeId} direction="next" />
      </div>
      {tocOpen ? <TableOfContents data={data} close={() => setTocOpen(false)} /> : null}
    </>
  );
}

function EpisodeArrow({
  episodeId,
  direction,
}: {
  episodeId: string | null;
  direction: 'previous' | 'next';
}) {
  const label = direction === 'previous' ? '이전 회차' : '다음 회차';
  const Icon = direction === 'previous' ? ChevronLeft : ChevronRight;
  const icon = <Icon size={19} strokeWidth={2} aria-hidden="true" />;

  return episodeId ? (
    <Link
      className="rd-btn rd-icon"
      to="/reader/$episodeId"
      params={{ episodeId }}
      aria-label={label}
      title={label}
    >
      {icon}
    </Link>
  ) : (
    <button type="button" className="rd-btn rd-icon" aria-label={label} disabled>
      {icon}
    </button>
  );
}

function TableOfContents({ data, close }: { data: V2ReaderEpisodeResponse; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const active = useRef<HTMLAnchorElement>(null);
  const [filter, setFilter] = useState('');
  const fallbackToc = useQuery({
    queryKey: ['v2', 'novel-toc-fallback', data.novel.id],
    queryFn: () => v2Api.getNovelDetail(data.novel.id),
    enabled: data.navigation.toc.length === 0,
    staleTime: 60_000,
    select: (detail) =>
      detail.episodes.map((ep) => ({
        id: ep.id,
        episodeNumber: ep.episodeNumber,
        titleJa: ep.titleJa,
        titleKo: ep.titleKo,
      })),
  });
  const allItems = data.navigation.toc.length ? data.navigation.toc : (fallbackToc.data ?? []);
  const query = filter.trim().normalize('NFKC').toLocaleLowerCase();
  const visibleItems = query
    ? allItems.filter((item) =>
        `제${item.episodeNumber}화 ${item.episodeNumber} ${item.titleKo ?? ''} ${item.titleJa ?? ''}`
          .normalize('NFKC')
          .toLocaleLowerCase()
          .includes(query)
      )
    : allItems;

  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    active.current?.scrollIntoView({ block: 'center' });
    return () => element?.close();
  }, [allItems.length]);

  return (
    <dialog
      ref={dialog}
      className="toc-dialog v2-glass-strong"
      aria-label="회차 목차"
      onCancel={(event) => {
        event.preventDefault();
        close();
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        )
          close();
      }}
    >
      <header className="insp-head">
        <div>
          <h2>회차 목차 ({allItems.length}화)</h2>
          <p>{data.novel.titleKo || data.novel.titleJa}</p>
        </div>
        <button className="v2-btn-soft" onClick={close}>
          닫기
        </button>
      </header>
      {allItems.length > 8 ? (
        <div style={{ padding: '10px 16px 4px' }}>
          <input
            type="search"
            className="search-input"
            style={{ width: '100%' }}
            placeholder="회차 번호 또는 제목 검색..."
            aria-label="목차 검색"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
          />
        </div>
      ) : null}
      <div className="toc-list">
        {fallbackToc.isPending && !allItems.length ? (
          <p className="insp-message" role="status">
            목차를 불러오는 중…
          </p>
        ) : visibleItems.length ? (
          visibleItems.map((item) => {
            const here = item.id === data.episode.id;
            return (
              <Link
                to="/reader/$episodeId"
                params={{ episodeId: item.id }}
                className="toc-item"
                key={item.id}
                ref={here ? active : null}
                aria-current={here ? 'page' : undefined}
                onClick={close}
              >
                <span className="mono-muted tnum">제{item.episodeNumber}화</span>
                <span>{item.titleKo || item.titleJa || `제${item.episodeNumber}화`}</span>
              </Link>
            );
          })
        ) : (
          <p className="insp-message">
            {query ? '검색 조건과 일치하는 회차가 없습니다.' : '목차가 비어 있습니다.'}
          </p>
        )}
      </div>
    </dialog>
  );
}
