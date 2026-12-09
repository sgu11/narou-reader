import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import { registerNovelInLibrary } from '@v2/components/RegisterNovelDialog';
import { apiFetch, v2Api } from '@v2/lib/api';
import { SOURCE_META } from '@v2/lib/covers';
import { bootstrapKey, libraryIndexOptions, useOfflineProfile } from '@v2/lib/offline-db';
import type { V2SourceType } from '@v2/types/api';

type Site = Exclude<V2SourceType, 'unknown'>;
type Scope = Site | 'all';
type Period = 'daily' | 'weekly' | 'monthly' | 'quarterly' | 'yearly' | 'entire' | 'hot';

interface RankingItem {
  rank: number;
  site: Site;
  sourceId: string;
  title: string;
  authorName: string;
  totalEpisodes: number | null;
  sourceUrl: string;
  novelId: string | null;
  summaryJa?: string | null;
  summaryKo?: string | null;
  points?: number | null;
}

interface RankingResponse {
  sections: Array<{
    site: Site;
    status: 'ok' | 'timeout' | 'error';
    errorMessage: string | null;
    items: RankingItem[];
  }>;
  titleTranslations: Record<string, string>;
}

const sites: Site[] = ['syosetu', 'kakuyomu', 'alphapolis', 'tales', 'nocturne'];
const scopeOptions: Scope[] = [...sites, 'all'];
const periodOptions: Array<[Period, string]> = [
  ['daily', '일간'],
  ['weekly', '주간'],
  ['monthly', '월간'],
  ['quarterly', '분기'],
  ['yearly', '연간'],
  ['entire', '누적'],
  ['hot', '인기'],
];
const supportedPeriods: Record<Site, readonly Period[]> = {
  syosetu: ['daily', 'weekly', 'monthly', 'quarterly'],
  kakuyomu: ['daily', 'weekly', 'monthly', 'yearly', 'entire'],
  alphapolis: ['hot'],
  tales: ['daily', 'weekly', 'monthly', 'entire'],
  nocturne: ['daily', 'weekly', 'monthly', 'quarterly'],
};

function supportsPeriod(scope: Scope, period: Period) {
  return scope === 'all'
    ? sites.some((site) => supportedPeriods[site].includes(period))
    : supportedPeriods[scope].includes(period);
}

const rail = 'no-scrollbar flex min-w-0 flex-nowrap gap-1.5 overflow-x-auto px-0.5 py-1.5';
const tab =
  'h-9 shrink-0 whitespace-nowrap rounded-[9px] border border-[var(--rule-strong)] px-3 text-sm font-semibold text-[var(--ink-2)] hover:border-[var(--ink)] aria-pressed:border-[var(--ink)] aria-pressed:bg-[var(--ink)] aria-pressed:text-[var(--bg)]';

const pageSize = 30;
const browseLimit = 90;
const titleBatchSize = 20;
const synopsisBatchSize = 5;
// The current POST route rejects the whole batch if any title exceeds 200 characters.
const maxTranslatableTitleLength = 200;
const emptyPendingTitles = new Set<string>();
const titleAnimations = `
  @keyframes v2-ranking-title-reveal {
    from { transform: translateY(2px); }
    to { transform: translateY(0); }
  }
`;

function translatedTitle(original: string, value: unknown) {
  if (typeof value !== 'string') return undefined;
  const translated = value.trim();
  return translated && translated !== original.trim() ? translated : undefined;
}

function useTitleTranslations(
  data: RankingResponse | undefined,
  view: { scope: Scope; period: Period; profile: string | null; adultContent: boolean | undefined }
) {
  const { scope, period, profile, adultContent } = view;
  const request = useMemo(() => ({ data, period }), [data, period, scope, profile, adultContent]);
  const [translations, setTranslations] = useState(() => new Map<string, string>());
  const [batch, setBatch] = useState<{ request: typeof request; titles: Set<string> }>();
  const alreadyTranslated = useEffectEvent((title: string) => translations.has(title));

  useEffect(() => {
    if (!request.data) return;
    const { sections, titleTranslations } = request.data;
    const titles = new Set<string>();
    for (const section of sections) {
      if (section.status !== 'ok' || !supportsPeriod(section.site, request.period)) continue;
      for (const { title } of section.items) {
        if (
          title.trim() &&
          title.length <= maxTranslatableTitleLength &&
          !translatedTitle(title, titleTranslations[title]) &&
          !alreadyTranslated(title)
        ) {
          titles.add(title);
        }
      }
    }
    if (!titles.size) return;

    const controller = new AbortController();
    const { signal } = controller;
    const orderedTitles = [...titles];

    async function translateBatches() {
      try {
        for (let offset = 0; offset < orderedTitles.length; offset += titleBatchSize) {
          if (signal.aborted) return;
          const titles = orderedTitles.slice(offset, offset + titleBatchSize);
          setBatch({ request, titles: new Set(titles) });
          try {
            const response = await apiFetch<{ translations?: unknown }>(
              '/api/ranking/translate-titles',
              { method: 'POST', body: JSON.stringify({ titles }), signal }
            );
            if (signal.aborted || !Array.isArray(response.translations)) continue;
            const values = response.translations;
            setTranslations((previous) => {
              const next = new Map(previous);
              titles.forEach((title, index) => {
                const translated = translatedTitle(title, values[index]);
                if (translated) next.set(title, translated);
              });
              return next;
            });
          } catch {
            // Keep the original title for this batch and continue with the next one.
          }
        }
      } finally {
        if (!signal.aborted) setBatch(undefined);
      }
    }

    void translateBatches();
    return () => controller.abort();
  }, [request]);

  return {
    translations,
    pendingTitles: batch?.request === request ? batch.titles : emptyPendingTitles,
  };
}

function RankingTitle({
  original,
  korean,
  pending,
  reveal,
}: {
  original: string;
  korean: string | undefined;
  pending: boolean;
  reveal: boolean;
}) {
  if (pending) {
    return (
      <>
        <div className="flex min-h-5 flex-wrap items-center gap-x-2 gap-y-1">
          <span
            aria-hidden="true"
            className="v2-shimmer h-2.5 w-1/3 max-w-40 min-w-10 rounded-sm"
          />
          <span className="text-xs text-[var(--ink-2)]">제목 번역 중</span>
        </div>
        <h3 lang="ja" className="mt-1 text-sm font-normal text-[var(--ink-2)]">
          {original}
        </h3>
      </>
    );
  }

  return (
    <>
      <h3
        lang={korean ? 'ko' : 'ja'}
        className={`font-[family-name:var(--font-serif)] text-base font-bold leading-snug ${reveal ? 'motion-safe:animate-[v2-ranking-title-reveal_180ms_ease-out]' : ''}`}
      >
        {korean ?? original}
      </h3>
      {korean ? (
        <p lang="ja" className="mt-1 text-sm text-[var(--ink-2)]">
          {original}
        </p>
      ) : null}
    </>
  );
}

function useRankingSynopses(data: RankingResponse | undefined, scope: Scope, period: Period) {
  const [synopses, setSynopses] = useState(() => new Map<string, string | null>());
  const isSettled = useEffectEvent((source: string) => synopses.has(source));

  useEffect(() => {
    if (!data) return;
    const controller = new AbortController();
    const { signal } = controller;
    const scheduled = new Set<string>();

    async function warmSynopses(sections: RankingResponse['sections']) {
      for (const section of sections) {
        if (section.status !== 'ok') continue;
        const missing = section.items.flatMap(({ sourceId, summaryJa, summaryKo }) => {
          if (!summaryJa || summaryKo || scheduled.has(summaryJa) || isSettled(summaryJa))
            return [];
          scheduled.add(summaryJa);
          return [{ sourceId, summaryJa }];
        });
        for (let index = 0; index < missing.length; index += synopsisBatchSize) {
          if (signal.aborted) return;
          const batch = missing.slice(index, index + synopsisBatchSize);
          const requested = new Map(batch.map((item) => [item.sourceId, item.summaryJa]));
          const settled = new Map(batch.map(({ summaryJa }) => [summaryJa, null as string | null]));
          try {
            const { translations } = await apiFetch<{
              translations: Array<{
                sourceId: string;
                summaryJa: string | null;
                summaryKo: string | null;
              }>;
            }>('/api/ranking/synopses', {
              method: 'POST',
              signal,
              body: JSON.stringify({
                scope,
                period,
                site: section.site,
                sourceIds: [...requested.keys()],
              }),
            });
            for (const { sourceId, summaryJa, summaryKo } of translations) {
              if (summaryJa && summaryJa === requested.get(sourceId) && summaryKo) {
                settled.set(summaryJa, summaryKo);
              }
            }
          } catch {
            // Leave the source synopsis available when translation fails.
          }
          if (!signal.aborted) setSynopses((previous) => new Map([...previous, ...settled]));
        }
      }
    }

    void warmSynopses(data.sections);
    return () => controller.abort();
  }, [data, scope, period]);

  return synopses;
}

function RankingSynopsis({
  original,
  korean,
  pending,
}: {
  original: string | null | undefined;
  korean: string | null | undefined;
  pending: boolean;
}) {
  const synopsis = korean || original;
  if (!synopsis) return null;

  return (
    <details className="group col-start-2 min-w-0 sm:col-end-4">
      <summary className="flex min-h-10 w-fit cursor-pointer list-none items-center gap-1.5 rounded-md pr-2 text-sm font-semibold text-[var(--ink-2)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
        <ChevronDown
          size={15}
          aria-hidden="true"
          className="group-open:rotate-180 motion-safe:transition-transform"
        />
        작품 소개
      </summary>
      <div className="mt-1 border-l-2 border-[var(--rule-strong)] pb-1 pl-3 sm:pl-4">
        {!korean ? (
          <p
            role={pending ? 'status' : undefined}
            className="mb-1.5 text-xs font-semibold text-[var(--ink-2)]"
          >
            {pending ? '번역 중 · 원문' : '원문'}
          </p>
        ) : null}
        <p
          lang={korean ? 'ko' : 'ja'}
          className="max-w-[65ch] whitespace-pre-line break-words text-sm leading-relaxed text-[var(--ink-2)]"
        >
          {synopsis}
        </p>
      </div>
    </details>
  );
}

export function RankingPage() {
  const [scope, setScope] = useState<Scope>('syosetu');
  const [preferredPeriod, setPeriod] = useState<Period>('daily');
  const [visibleCounts, setVisibleCounts] = useState<Partial<Record<Site, number>>>({});
  const periods = periodOptions.filter(([period]) => supportsPeriod(scope, period));
  const period = supportsPeriod(scope, preferredPeriod) ? preferredPeriod : periods[0][0];
  const queryClient = useQueryClient();
  const { data: adultContent } = useQuery({
    queryKey: bootstrapKey,
    queryFn: v2Api.getBootstrap,
    staleTime: 60_000,
    select: (data) => data.adultContentEnabled,
  });
  const profile = useOfflineProfile();
  const library = useQuery({
    ...libraryIndexOptions(profile),
    refetchOnMount: 'always',
  });
  const ranking = useQuery({
    queryKey: ['v2', 'ranking', profile, adultContent, scope, period],
    queryFn: ({ signal }) =>
      apiFetch<RankingResponse>(
        `/api/ranking?scope=${scope}&period=${period}&format=sections&limit=${browseLimit}`,
        { signal }
      ),
    enabled: profile !== null,
    staleTime: 60_000,
    retry: false,
    networkMode: 'always',
  });
  const visibleRanking = useMemo(
    () =>
      ranking.data && {
        ...ranking.data,
        sections: ranking.data.sections
          .filter(({ site }) => supportsPeriod(site, period))
          .map((section) => ({
            ...section,
            items: section.items.slice(0, visibleCounts[section.site] ?? pageSize),
          })),
      },
    [ranking.data, period, visibleCounts]
  );
  const { translations, pendingTitles } = useTitleTranslations(visibleRanking, {
    scope,
    period,
    profile,
    adultContent,
  });
  const synopses = useRankingSynopses(visibleRanking, scope, period);
  const [registered, setRegistered] = useState<{
    profile: string | null;
    sourceKey: string;
    novelId: string;
    libraryUpdatedAt: number;
  }>();
  const registration = useMutation({
    networkMode: 'always',
    mutationFn: (item: RankingItem) => registerNovelInLibrary(item.sourceUrl),
    onSuccess: (novelId, item) => {
      setRegistered({
        profile,
        sourceKey: `${item.site}:${item.sourceId}`,
        novelId,
        libraryUpdatedAt: library.dataUpdatedAt,
      });
      void queryClient.invalidateQueries({ queryKey: ['v2', 'library-index'] });
      void queryClient.invalidateQueries({ queryKey: bootstrapKey });
    },
  });
  const novelIds = new Map(
    library.data?.items.map((item) => [`${item.sourceType}:${item.sourceId}`, item.novelId])
  );
  const sections = visibleRanking?.sections;
  const availableCounts = new Map(
    ranking.data?.sections.map(({ site, items }) => [site, Math.min(items.length, browseLimit)])
  );

  return (
    <div className="min-w-0 space-y-5 [&_button]:[transition-property:border-color,transform]!">
      <style>{titleAnimations}</style>
      <header className="border-b-[1.5px] border-[var(--ink)] pb-4">
        <h1 className="font-[family-name:var(--font-serif)] text-[clamp(1.625rem,3vw,2.25rem)] font-bold leading-tight tracking-tight">
          실시간 웹소설 랭킹
        </h1>
      </header>
      <div className="min-w-0 border-b border-[var(--rule)] pb-3">
        <div className={rail} role="group" aria-label="플랫폼">
          {scopeOptions.map((option) => (
            <button
              key={option}
              type="button"
              className={tab}
              aria-pressed={scope === option}
              onClick={() => {
                if (option !== scope) setVisibleCounts({});
                setScope(option);
              }}
            >
              {option === 'all'
                ? '전체'
                : option === 'nocturne'
                  ? '녹턴'
                  : SOURCE_META[option].label}
            </button>
          ))}
        </div>
        <div className={rail} role="group" aria-label="순위 집계 기간">
          {periods.map(([option, label]) => (
            <button
              key={option}
              type="button"
              className={tab}
              aria-pressed={period === option}
              onClick={() => {
                if (option !== period) setVisibleCounts({});
                setPeriod(option);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {registration.error ? (
        <p
          role="alert"
          className="v2-surface border-l-[3px] border-l-[var(--shu)] px-4 py-3 text-sm"
        >
          서재 등록 실패 · {registration.error.message}
        </p>
      ) : null}
      {ranking.isPending ? (
        <p role="status" className="text-sm text-[var(--ink-2)]">
          순위를 불러오는 중…
        </p>
      ) : null}
      {ranking.error ? (
        <div
          role="alert"
          className="v2-surface flex flex-wrap items-center justify-between gap-3 p-4 text-sm"
        >
          <p>순위를 불러오지 못했습니다. {ranking.error.message}</p>
          <button type="button" className="v2-btn-soft" onClick={() => void ranking.refetch()}>
            다시 불러오기
          </button>
        </div>
      ) : null}
      {sections?.length === 0 && !ranking.error ? (
        <p className="v2-surface p-5 text-sm text-[var(--ink-2)]">
          {scope === 'nocturne'
            ? '콘텐츠 설정에서 녹턴 순위 표시 여부를 확인하세요.'
            : '이 기간에 표시할 순위가 없습니다.'}
        </p>
      ) : null}
      {sections?.map((section) => (
        <section
          key={section.site}
          className="v2-surface min-w-0 px-4 sm:px-6"
          aria-label={SOURCE_META[section.site].label}
        >
          {scope === 'all' ? (
            <h2 className="border-b border-[var(--rule)] py-3 font-[family-name:var(--font-serif)] text-lg font-bold">
              {SOURCE_META[section.site].label}
            </h2>
          ) : null}
          {section.status !== 'ok' ? (
            <p role="status" className="py-4 text-sm text-[var(--ink-2)]">
              {section.status === 'timeout'
                ? '플랫폼 응답이 지연되었습니다.'
                : section.errorMessage || '플랫폼 순위를 불러오지 못했습니다.'}
            </p>
          ) : section.items.length === 0 ? (
            <p className="py-4 text-sm text-[var(--ink-2)]">표시할 작품이 없습니다.</p>
          ) : (
            <ol className="divide-y divide-[var(--rule)]">
              {section.items.map((item) => {
                const sourceKey = `${item.site}:${item.sourceId}`;
                const pendingRegistration =
                  registered?.profile === profile &&
                  registered.sourceKey === sourceKey &&
                  (library.dataUpdatedAt <= registered.libraryUpdatedAt ||
                    library.data?.fromOffline)
                    ? registered.novelId
                    : undefined;
                const novelId = novelIds.get(sourceKey) ?? pendingRegistration;
                const isRegistering =
                  registration.isPending &&
                  registration.variables?.site === item.site &&
                  registration.variables.sourceId === item.sourceId;
                const cachedTitle = translatedTitle(
                  item.title,
                  ranking.data?.titleTranslations[item.title]
                );
                const titleKo = cachedTitle ?? translations.get(item.title);
                const translatedSynopsis = item.summaryJa ? synopses.get(item.summaryJa) : null;
                return (
                  <li
                    key={sourceKey}
                    className="grid min-w-0 grid-cols-[2.4rem_minmax(0,1fr)] items-start gap-x-3 gap-y-2 py-4 sm:grid-cols-[2.5rem_minmax(0,1fr)_auto] sm:items-center sm:gap-x-4"
                  >
                    <span
                      className={`tnum font-[family-name:var(--font-serif)] text-2xl font-bold leading-tight ${item.rank <= 3 ? 'text-[color-mix(in_srgb,var(--shu)_88%,var(--ink))]' : 'text-[var(--ink-2)]'}`}
                      aria-label={`${item.rank}위`}
                    >
                      {String(item.rank).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      <RankingTitle
                        original={item.title}
                        korean={titleKo}
                        pending={!titleKo && pendingTitles.has(item.title)}
                        reveal={Boolean(titleKo && !cachedTitle)}
                      />
                      <p className="tnum mt-1 text-xs text-[var(--ink-2)]">
                        {[
                          item.authorName,
                          item.totalEpisodes !== null
                            ? `${item.totalEpisodes.toLocaleString('ko-KR')}화`
                            : null,
                          item.points != null ? `${item.points.toLocaleString('ko-KR')}점` : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </p>
                    </div>
                    <div className="col-start-2 flex flex-wrap items-center gap-2 sm:col-start-3 sm:justify-end">
                      {novelId ? (
                        <Link
                          className="v2-btn-soft shrink-0 whitespace-nowrap"
                          to="/novels/$novelId"
                          params={{ novelId }}
                        >
                          서재 열기
                        </Link>
                      ) : (
                        <button
                          className="v2-btn-primary"
                          type="button"
                          disabled={registration.isPending || !profile}
                          onClick={() => registration.mutate(item)}
                        >
                          {isRegistering ? '등록 중…' : '+ 서재 등록'}
                        </button>
                      )}
                      {/^https?:\/\//i.test(item.sourceUrl) ? (
                        <a
                          href={item.sourceUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-semibold text-[var(--ink-2)] hover:bg-[var(--bg-subtle)] hover:text-[var(--ink)] focus-visible:outline-2 focus-visible:outline-offset-2"
                          aria-label={`${titleKo ?? item.title} 원본 사이트`}
                        >
                          원본 <ArrowUpRight size={14} aria-hidden="true" />
                        </a>
                      ) : null}
                    </div>
                    <RankingSynopsis
                      original={item.summaryJa}
                      korean={item.summaryKo ?? translatedSynopsis}
                      pending={!item.summaryKo && translatedSynopsis === undefined}
                    />
                  </li>
                );
              })}
            </ol>
          )}
          {section.items.length > 0 &&
          section.items.length < (availableCounts.get(section.site) ?? 0) ? (
            <div className="flex justify-center border-t border-[var(--rule)] py-3">
              <button
                type="button"
                className="v2-btn-soft"
                aria-label={`${SOURCE_META[section.site].label} 랭킹 더 보기`}
                onClick={() =>
                  setVisibleCounts((counts) => ({
                    ...counts,
                    [section.site]: section.items.length + pageSize,
                  }))
                }
              >
                더 보기
              </button>
            </div>
          ) : null}
        </section>
      ))}
    </div>
  );
}

export default RankingPage;
