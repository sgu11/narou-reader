'use client';

import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { PageHeader } from '@/components/page-header';
import { RankingHero } from '@/components/ranking/ranking-hero';
import { RankingRow } from '@/components/ranking/ranking-row';
import { formatSectionMeta } from '@/components/ranking/section-meta';
import { useTranslation } from '@/lib/i18n/client';
import type { TranslationKey } from '@/lib/i18n';
import {
  MAX_RANKING_TITLE_LENGTH,
  MAX_RANKING_TITLES_PER_REQUEST,
} from '@/modules/catalog/domain/ranking-title-limits';
import { RANKING_BROWSE_LIMIT, RANKING_PAGE_SIZE } from '@/modules/source/domain/ranking-limits';
import type { RankingPeriod, SourceSite } from '@/modules/source/domain/source-adapter';

interface SectionItem {
  rank: number;
  site: SourceSite;
  sourceId: string;
  title: string;
  authorName: string;
  totalEpisodes: number | null;
  isCompleted: boolean | null;
  sourceUrl: string;
  novelId: string | null;
  rankDelta?: number | null;
}

interface SectionMeta {
  lastFetchedAt: string | null;
  latencyMs: number | null;
  cacheHit: boolean | null;
  upstreamStatus: number | null;
}

interface Section {
  site: SourceSite;
  status: 'ok' | 'timeout' | 'error';
  errorMessage: string | null;
  items: SectionItem[];
  meta?: SectionMeta;
}

const SCOPES: ReadonlyArray<SourceSite> = [
  'syosetu',
  'nocturne',
  'kakuyomu',
  'alphapolis',
  'tales',
];

const PERIOD_BY_SCOPE: Record<SourceSite, RankingPeriod[]> = {
  syosetu: ['daily', 'weekly', 'monthly', 'quarterly'],
  nocturne: ['daily', 'weekly', 'monthly', 'quarterly'],
  kakuyomu: ['daily', 'weekly', 'monthly', 'yearly', 'entire'],
  alphapolis: ['hot'],
  tales: ['daily', 'weekly', 'monthly', 'entire'],
};

const NO_PENDING_TITLES = new Set<string>();

interface RankingTitleQueue {
  signal: AbortSignal;
  scheduled: Set<string>;
  tail: Promise<void>;
}

type RankedLibraryEntry = { novelId: string; subscribed: boolean };

function sectionMessage(section: Section): TranslationKey {
  if (section.meta?.upstreamStatus === 503) return 'ranking.sectionMaintenance';
  if (section.status === 'timeout') return 'ranking.sectionTimeout';
  if (section.status === 'error') return 'ranking.sectionError';
  return 'ranking.empty';
}

export default function RankingPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const searchParams = useSearchParams();

  const rawScope = searchParams.get('scope');
  const scope = SCOPES.find((candidate) => candidate === rawScope) ?? 'syosetu';
  const periods = PERIOD_BY_SCOPE[scope];
  const requestedPeriod = searchParams.get('period');
  const period = periods.find((candidate) => candidate === requestedPeriod) ?? periods[0];

  const [sections, setSections] = useState<Section[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<TranslationKey | null>(null);
  const [registerError, setRegisterError] = useState<{ key: string; title: string } | null>(null);
  const [registering, setRegistering] = useState<string | null>(null);
  const [libraryEntries, setLibraryEntries] = useState<Record<string, RankedLibraryEntry>>({});
  const [titleKo, setTitleKo] = useState(() => new Map<string, string>());
  const [pendingTitles, setPendingTitles] = useState(NO_PENDING_TITLES);

  const [visibleCounts, setVisibleCounts] = useState<Partial<Record<SourceSite, number>>>({});
  const titleQueue = useRef<RankingTitleQueue | null>(null);

  const setScope = useCallback(
    (s: SourceSite) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('scope', s);
      params.delete('period');
      router.replace(`/ranking?${params.toString()}`, { scroll: false });
    },
    [router, searchParams]
  );

  const setPeriod = useCallback(
    (p: RankingPeriod) => {
      const params = new URLSearchParams(searchParams.toString());
      params.set('scope', scope);
      params.set('period', p);
      router.replace(`/ranking?${params.toString()}`, { scroll: false });
    },
    [router, searchParams, scope]
  );

  useEffect(() => {
    if (requestedPeriod && requestedPeriod !== period) setPeriod(period);
  }, [requestedPeriod, period, setPeriod]);

  const itemKey = useCallback((it: SectionItem) => `${it.site}::${it.sourceId}`, []);
  const sourceQuery = sections
    .filter((section) => section.site === scope)
    .flatMap(({ items }) => items.map((item) => `source=${encodeURIComponent(item.sourceId)}`))
    .join('&');

  useEffect(() => {
    if (!sourceQuery) return;
    const controller = new AbortController();
    const { signal } = controller;
    async function refresh() {
      try {
        const result = await fetch(`/api/reading-preparation?site=${scope}&${sourceQuery}`, {
          signal,
        });
        if (!result.ok) return;
        const data: Record<string, RankedLibraryEntry> = await result.json();
        if (signal.aborted) return;
        const entries = Object.entries(data).map(([sourceId, entry]) => [
          `${scope}::${sourceId}`,
          entry,
        ]);
        setLibraryEntries((previous) => ({ ...previous, ...Object.fromEntries(entries) }));
      } catch {}
    }
    const visible = () => {
      if (!document.hidden) void refresh();
    };
    void refresh();
    document.addEventListener('visibilitychange', visible);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', visible);
    };
  }, [scope, sourceQuery]);

  const translateTitles = useCallback(async (titles: string[], signal: AbortSignal) => {
    try {
      for (let offset = 0; offset < titles.length; offset += MAX_RANKING_TITLES_PER_REQUEST) {
        if (signal.aborted) return;
        const batch = titles.slice(offset, offset + MAX_RANKING_TITLES_PER_REQUEST);
        setPendingTitles(new Set(batch));
        try {
          const res = await fetch('/api/ranking/translate-titles', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ titles: batch }),
            signal,
          });
          if (!res.ok) continue;

          const data: { translations?: unknown } = await res.json();
          if (signal.aborted) return;
          if (!Array.isArray(data.translations)) continue;
          const { translations } = data;
          setTitleKo((prev) => {
            const next = new Map(prev);
            batch.forEach((title, index) => {
              const translated = translations[index];
              if (typeof translated === 'string' && translated && translated !== title) {
                next.set(title, translated);
              }
            });
            return next;
          });
        } catch {}
      }
    } finally {
      if (!signal.aborted) setPendingTitles(NO_PENDING_TITLES);
    }
  }, []);

  const scheduleTitles = useCallback(
    (items: SectionItem[]) => {
      const queue = titleQueue.current;
      if (!queue || queue.signal.aborted) return;
      const missing: string[] = [];
      for (const { title } of items) {
        if (queue.scheduled.has(title) || !title.trim() || title.length > MAX_RANKING_TITLE_LENGTH)
          continue;
        queue.scheduled.add(title);
        missing.push(title);
      }
      if (missing.length)
        queue.tail = queue.tail.then(() => translateTitles(missing, queue.signal));
    },
    [translateTitles]
  );

  const fetchRanking = useCallback(
    async (s: SourceSite, p: RankingPeriod, signal: AbortSignal) => {
      setLoading(true);
      setLoadError(null);
      setPendingTitles(NO_PENDING_TITLES);
      setVisibleCounts({});
      setRegisterError(null);
      titleQueue.current = null;
      try {
        const url = `/api/ranking?scope=${encodeURIComponent(s)}&period=${encodeURIComponent(p)}&limit=${RANKING_BROWSE_LIMIT}&format=sections`;
        const res = await fetch(url, { signal });
        if (signal.aborted) return;
        if (!res.ok) {
          const error = res.status === 503 ? await res.json().catch(() => null) : null;
          if (signal.aborted) return;
          setSections([]);
          setLoadError(
            error?.upstreamStatus === 503 ? 'ranking.sectionMaintenance' : 'ranking.sectionError'
          );
          return;
        }
        const data = await res.json();
        if (signal.aborted) return;
        let next: Section[];
        if (Array.isArray(data.items)) {
          next = [
            {
              site: 'syosetu' as SourceSite,
              status: 'ok',
              errorMessage: null,
              items: data.items.map(
                (i: {
                  rank: number;
                  ncode: string;
                  title: string;
                  authorName: string;
                  totalEpisodes: number;
                  isCompleted: boolean;
                  sourceUrl: string;
                  novelId: string | null;
                }) => ({
                  rank: i.rank,
                  site: 'syosetu' as SourceSite,
                  sourceId: i.ncode,
                  title: i.title,
                  authorName: i.authorName,
                  totalEpisodes: i.totalEpisodes,
                  isCompleted: i.isCompleted,
                  sourceUrl: i.sourceUrl,
                  novelId: i.novelId,
                })
              ),
              meta: { lastFetchedAt: null, latencyMs: null, cacheHit: null, upstreamStatus: null },
            },
          ];
        } else {
          next = ((data.sections ?? []) as Section[]).filter((section) => section.site === s);
        }
        const saved = new Map<string, string>(Object.entries(data.titleTranslations ?? {}));
        setTitleKo(saved);
        setSections(next);
        titleQueue.current = {
          signal,
          scheduled: new Set(saved.keys()),
          tail: Promise.resolve(),
        };
        scheduleTitles(next.flatMap(({ items }) => items.slice(0, RANKING_PAGE_SIZE)));
      } catch {
        if (!signal.aborted) {
          setSections([]);
          setLoadError('ranking.sectionError');
        }
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    },
    [scheduleTitles]
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchRanking(scope, period, controller.signal);
    return () => controller.abort();
  }, [scope, period, fetchRanking]);

  async function handleRegister(item: SectionItem) {
    if (registering) return;
    const key = itemKey(item);
    setRegistering(key);
    setRegisterError(null);
    try {
      const response = await fetch('/api/reading-preparation', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ input: item.sourceUrl }),
      });
      if (!response.ok) throw new Error('Registration failed');
      const { novelId } = (await response.json()) as { novelId: string };
      setLibraryEntries((previous) => ({ ...previous, [key]: { novelId, subscribed: true } }));
      router.push(`/novels/${novelId}`);
    } catch {
      setRegisterError({ key, title: item.title });
    } finally {
      setRegistering(null);
    }
  }

  function rankedLibraryProps(item: SectionItem) {
    const entry = libraryEntries[itemKey(item)];
    return {
      item: entry ? { ...item, novelId: entry.novelId } : item,
      subscribed: entry?.subscribed,
      onRegister: () => void handleRegister(item),
      registering: registering === itemKey(item),
    };
  }

  function showNextRanks(section: Section, shown: number) {
    const batch = section.items.slice(shown, shown + RANKING_PAGE_SIZE);
    if (!batch.length) return;
    setVisibleCounts((previous) => ({ ...previous, [section.site]: shown + batch.length }));
    scheduleTitles(batch);
    requestAnimationFrame(() => {
      const firstNewRank = document.getElementById(`ranking-${section.site}-${batch[0].rank}`);
      firstNewRank?.focus({ preventScroll: true });
      firstNewRank?.scrollIntoView({ block: 'start' });
    });
  }

  function renderRegisterError(key: string) {
    if (registerError?.key !== key) return null;
    return (
      <p
        role="alert"
        className="rounded-lg border border-error/40 bg-error/5 px-4 py-2 text-sm text-error"
      >
        {t('ranking.registerFailed', { title: registerError.title })}
      </p>
    );
  }

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-6 pb-16 sm:px-8 md:py-10">
        <PageHeader
          title={t('ranking.heading')}
          subtitle={t('ranking.tagline')}
          actions={
            <div className="surface-card flex flex-wrap gap-1 rounded-full p-1">
              {periods.map((p) => (
                <button
                  key={p}
                  type="button"
                  aria-pressed={period === p}
                  onClick={() => setPeriod(p)}
                  className={`rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors ${
                    period === p
                      ? 'selection-pill-active bg-deep text-accent-contrast'
                      : 'text-secondary hover:bg-surface-strong'
                  }`}
                >
                  {t(`ranking.period.${p}` as TranslationKey)}
                </button>
              ))}
            </div>
          }
        />

        <div className="surface-card grid grid-cols-2 gap-1 rounded-2xl p-1 sm:inline-flex sm:flex-wrap sm:self-start sm:rounded-full">
          {SCOPES.map((s) => {
            return (
              <button
                key={s}
                type="button"
                aria-pressed={scope === s}
                onClick={() => setScope(s)}
                className={`flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
                  scope === s
                    ? 'selection-pill-active bg-deep text-accent-contrast'
                    : 'text-secondary hover:bg-surface-strong'
                }`}
              >
                {scope !== s ? (
                  <span
                    aria-hidden
                    className="source-swatch"
                    style={{ color: `var(--src-${s})` }}
                  />
                ) : null}
                {t(`source.${s}`)}
              </button>
            );
          })}
        </div>

        {loading ? (
          <div className="space-y-4" role="status" aria-label={t('ranking.loading')}>
            <div className="surface-card flex animate-pulse items-center gap-5 rounded-xl p-5">
              <div className="h-36 w-26 shrink-0 rounded-sm bg-surface-strong" />
              <div className="flex-1 space-y-3">
                <div className="h-5 w-32 rounded bg-surface-strong" />
                <div className="h-6 w-3/4 rounded bg-surface-strong" />
                <div className="h-4 w-1/3 rounded bg-surface-strong" />
              </div>
            </div>
            <div className="divide-y divide-border">
              {Array.from({ length: 6 }).map((_, index) => (
                <div
                  key={index}
                  className="flex animate-pulse items-center justify-between gap-4 py-4"
                >
                  <div className="h-5 w-8 rounded bg-surface-strong" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 w-2/3 rounded bg-surface-strong" />
                    <div className="h-3 w-1/3 rounded bg-surface-strong" />
                  </div>
                  <div className="h-8 w-16 rounded-full bg-surface-strong" />
                </div>
              ))}
            </div>
          </div>
        ) : sections.length === 0 ? (
          <div className="surface-card rounded-xl p-8 text-center text-sm text-muted">
            {t(loadError ?? 'ranking.empty')}
          </div>
        ) : (
          sections.map((section) => {
            const shown = visibleCounts[section.site] ?? RANKING_PAGE_SIZE;
            const firstMore = section.items[shown];
            const lastMore =
              section.items[Math.min(shown + RANKING_PAGE_SIZE, section.items.length) - 1];
            const nextRange =
              firstMore && firstMore.rank !== lastMore.rank
                ? `${firstMore.rank}–${lastMore.rank}`
                : firstMore?.rank;
            return (
              <section key={section.site} className="flex flex-col gap-3">
                {section.status === 'ok' && section.meta?.lastFetchedAt ? (
                  <div className="flex items-center justify-between gap-2 text-[11px] font-mono uppercase tracking-[0.14em] text-muted">
                    <span>TOP {section.items.length}</span>
                    <span>
                      {formatSectionMeta(section, t(`source.${section.site}` as TranslationKey))}
                    </span>
                  </div>
                ) : null}

                {section.items.length > 0 ? (
                  <>
                    {section.items[0] ? (
                      <RankingHero
                        {...rankedLibraryProps(section.items[0])}
                        titleKo={titleKo.get(section.items[0].title)}
                        translating={pendingTitles.has(section.items[0].title)}
                      />
                    ) : null}
                    {renderRegisterError(itemKey(section.items[0]))}
                    <div>
                      {section.items.slice(1, shown).map((item) => {
                        const key = itemKey(item);
                        return (
                          <Fragment key={key}>
                            <RankingRow
                              {...rankedLibraryProps(item)}
                              showSourcePill={false}
                              titleKo={titleKo.get(item.title)}
                              translating={pendingTitles.has(item.title)}
                            />
                            {renderRegisterError(key)}
                          </Fragment>
                        );
                      })}
                    </div>
                    {nextRange !== undefined && (
                      <button
                        type="button"
                        className="btn-pill btn-secondary min-h-11 self-center"
                        onClick={() => showNextRanks(section, shown)}
                      >
                        {t('ranking.moreRanks', { range: nextRange })}
                      </button>
                    )}
                  </>
                ) : sections.length === 1 || section.status === 'ok' ? (
                  <p className="py-4 text-center text-xs text-muted">
                    {t(sectionMessage(section))}
                  </p>
                ) : null}
              </section>
            );
          })
        )}
        <p className="sr-only" role="status">
          {pendingTitles.size > 0 ? t('ranking.translatingTitles') : null}
        </p>
      </div>
    </main>
  );
}
