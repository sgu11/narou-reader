import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams, useSearch } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { CoverArt } from '@v2/components/CoverArt';
import { EpisodeList } from '@v2/components/EpisodeList';
import { NovelActions } from '@v2/components/NovelActions';
import { NovelGlossary } from '@v2/components/NovelGlossary';
import { NovelQuality } from '@v2/components/NovelQuality';
import { TranslationManagement } from '@v2/components/TranslationManagement';
import { apiFetch, v2Api } from '@v2/lib/api';
import { applyAmbientAura, SOURCE_META } from '@v2/lib/covers';
import { useOfflineProfile } from '@v2/lib/offline-db';
import type { V2NovelDetailResponse } from '@v2/types/api';

const tabs = [
  ['episodes', '회차 목록'],
  ['glossary', '용어집'],
  ['translation', '번역 정보'],
] as const;
type Action = 'ingest' | 'translate' | 'repair';

const heading = 'font-[family-name:var(--font-serif)] text-lg font-bold';
const field =
  'min-w-0 rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm placeholder:text-[var(--ink-3)] focus:border-[var(--shu)] focus:outline-none';
const pill = 'v2-status-pill tnum';
const actionLabel: Record<Action, string> = {
  ingest: '수집 요청 중…',
  translate: '번역 요청 중…',
  repair: '정리 요청 중…',
};

async function requestNovelAction(novelId: string, action: Action, count: number | null) {
  const path = `/api/novels/${encodeURIComponent(novelId)}`;
  if (action === 'ingest') {
    await v2Api.ingestNovelAll(novelId);
    return '전체 수집 작업을 요청했습니다.';
  }
  if (action === 'translate') {
    const endpoint = count === null ? 'bulk-translate-all' : `bulk-translate?limit=${count}`;
    const result = await apiFetch<{ queued?: number; total?: number; reused?: boolean }>(
      `${path}/${endpoint}`,
      { method: 'POST' }
    );
    if (result.reused) return '이미 요청된 번역 작업을 계속합니다.';
    const queued = result.queued ?? result.total ?? 0;
    return queued ? `${queued}화의 번역을 요청했습니다.` : '수집된 회차 중 번역할 회차가 없습니다.';
  }
  const summary = await v2Api.repairNovelResidue(novelId);
  return `검사 ${summary.scanned ?? 0}화 · 정리 예약 ${summary.queued ?? 0}화 · 이미 예약 ${summary.alreadyQueued ?? 0}화 · 자동 정리 불가 ${summary.skippedUnrepairable ?? 0}화`;
}

function TranslationInfo({
  detail,
  profile,
  refresh,
}: {
  detail: V2NovelDetailResponse;
  profile: string | null;
  refresh: () => Promise<unknown>;
}) {
  const { novel, episodes, activeSession } = detail;
  const errors = episodes.filter((episode) => episode.translationStatus === 'failed').length;
  const warnings = episodes.filter((episode) => episode.hasWarnings).length;
  const metrics = [
    ['전체', novel.totalEpisodes],
    ['수집됨', novel.fetchedEpisodes],
    ['번역됨', novel.translatedEpisodes],
    ['읽음', novel.readEpisodes],
    ['품질 경고', warnings],
    ['번역 실패', errors],
  ] as const;
  return (
    <section className="v2-surface space-y-4 p-4 sm:p-5" aria-label="번역 정보">
      <h2 className={heading}>회차 현황</h2>
      <dl className="tnum grid grid-cols-2 gap-3 sm:grid-cols-3">
        {metrics.map(([name, count]) => (
          <div
            key={name}
            className="rounded-[10px] border border-[var(--rule)] bg-[var(--bg-subtle)] p-3"
          >
            <dt className="text-sm text-[var(--ink-2)]">{name}</dt>
            <dd className="font-[family-name:var(--font-mono)] text-lg font-semibold">
              {count.toLocaleString('ko-KR')}화
            </dd>
          </div>
        ))}
      </dl>
      <NovelQuality novelId={novel.novelId} profile={profile} />
      <TranslationManagement detail={detail} profile={profile} refresh={refresh} />
      <div className="border-t border-[var(--rule)] pt-3">
        <h2 className={heading}>활성 세션</h2>
        {activeSession ? (
          <div className="tnum mt-2 space-y-2 break-words text-sm text-[var(--ink-2)]">
            <p>
              <span
                className={`${pill} v2-status-${activeSession.status === 'stalled' ? 'warn' : 'run'}`}
              >
                {activeSession.status === 'running'
                  ? '번역 중'
                  : activeSession.status === 'stalled'
                    ? '멈춤'
                    : '대기'}
              </span>{' '}
              · 처리 {activeSession.doneCount}/{activeSession.totalCount}화 · 실패{' '}
              {activeSession.failedCount}화
            </p>
            {activeSession.modelName ? (
              <code className="break-all font-[family-name:var(--font-mono)]">
                {activeSession.modelName}
              </code>
            ) : null}
          </div>
        ) : (
          <p className="mt-2 text-sm text-[var(--ink-2)]">활성 번역 세션이 없습니다.</p>
        )}
        <Link to="/workbench" className="v2-btn-soft mt-3 shrink-0 whitespace-nowrap">
          번역 대기열 열기
        </Link>
      </div>
    </section>
  );
}

function NovelDetail({ novelId, profile }: { novelId: string; profile: string | null }) {
  const queryClient = useQueryClient();
  const search = useSearch({ from: '/novels/$novelId' });
  const { tab = 'episodes' } = search;
  const navigate = useNavigate({ from: '/novels/$novelId' });
  const [confirmRepair, setConfirmRepair] = useState(false);
  const [translateCount, setTranslateCount] = useState('');
  const queryKey = ['v2', 'novel-detail', profile, novelId] as const;
  const detail = useQuery({
    queryKey,
    queryFn: () => v2Api.getNovelDetail(novelId),
    enabled: profile !== null,
    networkMode: 'always',
    refetchInterval: (query) => (query.state.data?.activeSession ? 8_000 : false),
  });
  const sourceType = detail.data?.novel.sourceType;
  const ingest = useMutation({
    networkMode: 'always',
    mutationFn: () => requestNovelAction(novelId, 'ingest', null),
    onSuccess: () => invalidate(),
  });
  const translate = useMutation({
    networkMode: 'always',
    mutationFn: (count: number | null) => requestNovelAction(novelId, 'translate', count),
    onSuccess: () => invalidate(),
  });
  const repair = useMutation({
    networkMode: 'always',
    mutationFn: () => requestNovelAction(novelId, 'repair', null),
    onSuccess: () => invalidate(),
  });

  function invalidate(styleGuide?: string) {
    if (styleGuide !== undefined) {
      queryClient.setQueryData<V2NovelDetailResponse>(queryKey, (current) =>
        current ? { ...current, novel: { ...current.novel, styleGuide } } : current
      );
    }
    const domains = [
      'novel-detail',
      'library-index',
      'translation-queue',
      'inspector-queue',
      'bootstrap',
      'reader-episode',
    ];
    return Promise.all(
      domains.map((domain) => queryClient.invalidateQueries({ queryKey: ['v2', domain] }))
    );
  }

  useEffect(() => {
    if (!sourceType) return;
    const style = document.documentElement.style;
    const previous = [style.getPropertyValue('--aura-1'), style.getPropertyValue('--aura-2')];
    applyAmbientAura(novelId, sourceType);
    return () => {
      style.setProperty('--aura-1', previous[0]);
      style.setProperty('--aura-2', previous[1]);
    };
  }, [novelId, sourceType]);

  if (!detail.data)
    return (
      <section className="space-y-4">
        <header className="border-b-[1.5px] border-[var(--ink)] pb-4">
          <h1 className={heading}>작품 상세</h1>
        </header>
        {detail.error ? (
          <div className="v2-surface space-y-3 p-4">
            <p role="alert" className="text-sm">
              작품을 불러오지 못했습니다. {detail.error.message}
            </p>
            <button type="button" className="v2-btn-soft" onClick={() => void detail.refetch()}>
              다시 불러오기
            </button>
          </div>
        ) : (
          <p role="status" className="text-sm text-[var(--ink-2)]">
            작품을 불러오는 중…
          </p>
        )}
      </section>
    );

  const { novel, episodes } = detail.data;
  const firstEpisode = episodes.find((episode) => episode.fetchStatus === 'fetched') ?? episodes[0];
  const readerId = novel.currentEpisodeId ?? firstEpisode?.id;
  const synopsis = novel.synopsisKo ?? novel.synopsisJa;
  const pendingTranslations = episodes.filter(
    (episode) =>
      episode.fetchStatus === 'fetched' &&
      (episode.translationStatus === 'none' || episode.translationStatus === 'failed')
  ).length;
  const count = translateCount === '' ? null : Number(translateCount);
  const countValid = count === null || (Number.isInteger(count) && count >= 1 && count <= 50);

  return (
    <div className="min-w-0 space-y-5 [&_button]:[transition-property:border-color,transform]!">
      <header className="border-b-[1.5px] border-[var(--ink)] pb-4">
        <Link
          to="/"
          className="inline-block text-sm font-semibold text-[var(--ink-2)] hover:underline"
        >
          ← 서재
        </Link>
        <h1
          lang={novel.titleKo ? 'ko' : 'ja'}
          className="mt-1 font-[family-name:var(--font-serif)] text-[clamp(1.625rem,3vw,2.25rem)] font-bold leading-tight tracking-tight"
        >
          {novel.titleKo ?? novel.titleJa}
        </h1>
      </header>
      <section className="v2-surface relative grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 overflow-hidden rounded-[20px]! p-4 [background:radial-gradient(circle_at_86%_18%,color-mix(in_srgb,var(--aura-2)_9%,transparent),transparent_56%),radial-gradient(circle_at_12%_88%,color-mix(in_srgb,var(--aura-1)_9%,transparent),transparent_52%),var(--bg-surface)]! sm:grid-cols-[9rem_minmax(0,1fr)] sm:gap-6 sm:p-6">
        <span aria-hidden="true" className="silk-ribbon" />
        <div className="w-28 self-start sm:w-full">
          <CoverArt novel={novel} eager />
        </div>
        <div className="min-w-0 space-y-3 pr-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className={`${pill} v2-status-dim`}>{SOURCE_META[novel.sourceType].label}</span>
            <span className={`${pill} v2-status-${novel.isCompleted ? 'run' : 'dim'}`}>
              {novel.isCompleted ? '완결' : '연재 중'}
            </span>
          </div>
          {novel.titleKo ? (
            <p lang="ja" className="font-[family-name:var(--font-ja)] text-sm text-[var(--ink-2)]">
              {novel.titleJa}
            </p>
          ) : null}
          {novel.authorName ? <p className="text-sm font-semibold">{novel.authorName}</p> : null}
          {synopsis ? (
            <p
              lang={novel.synopsisKo ? 'ko' : 'ja'}
              className="max-w-[65ch] whitespace-pre-line text-sm leading-relaxed text-[var(--ink-2)]"
            >
              {synopsis}
            </p>
          ) : null}
          <p className="tnum text-xs font-semibold text-[var(--ink-2)]">
            수집 {novel.fetchedEpisodes}/{novel.totalEpisodes}화 · 번역 {novel.translatedEpisodes}화
            · 읽음 {novel.readEpisodes}화
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {readerId ? (
              <Link
                to="/reader/$episodeId"
                params={{ episodeId: readerId }}
                className="v2-btn-primary shrink-0 whitespace-nowrap"
              >
                이어 읽기
              </Link>
            ) : (
              <button type="button" className="v2-btn-primary" disabled>
                이어 읽기
              </button>
            )}
            <button
              type="button"
              className="v2-btn-soft"
              disabled={ingest.isPending}
              onClick={() => ingest.mutate()}
            >
              {ingest.isPending ? actionLabel.ingest : '전체 수집'}
            </button>
            <div className="inline-flex items-stretch">
              <button
                type="button"
                className="v2-btn-soft !rounded-r-none"
                disabled={translate.isPending || !countValid}
                onClick={() => translate.mutate(count)}
              >
                {translate.isPending
                  ? actionLabel.translate
                  : `남은 화 번역${pendingTranslations > 0 ? ` · ${pendingTranslations}화` : ''}`}
              </button>
              <input
                type="number"
                min={1}
                max={50}
                step={1}
                inputMode="numeric"
                aria-label="번역할 회차 수 (비워 두면 전체)"
                placeholder="전체"
                className={`${field} tnum h-10 w-[4.5rem] !rounded-l-none !border-l-0 text-center`}
                value={translateCount}
                onChange={(event) => setTranslateCount(event.target.value)}
                disabled={translate.isPending}
              />
            </div>
            {(() => {
              const residueCount =
                detail.data.residueWarningCount ??
                episodes.filter((episode) => episode.hasResidueWarning).length;
              const noResidueTargets = residueCount === 0;
              return (
                <button
                  type="button"
                  className="v2-btn-jade"
                  aria-expanded={confirmRepair}
                  disabled={repair.isPending || noResidueTargets}
                  title={
                    noResidueTargets
                      ? '정리할 잔여 일본어 대상이 없습니다'
                      : `잔여 일본어 감지 ${residueCount}화 일괄 정리`
                  }
                  onClick={() => setConfirmRepair(true)}
                >
                  {repair.isPending
                    ? actionLabel.repair
                    : residueCount > 0
                      ? `잔여 일본어 일괄 정리 · ${residueCount}화`
                      : '잔여 일본어 일괄 정리'}
                </button>
              );
            })()}
          </div>
          {!countValid ? (
            <p role="alert" className="text-sm">
              번역할 회차 수는 1~50 사이의 정수로 입력해 주세요.
            </p>
          ) : null}
          <NovelActions novel={novel} episodesVisible={tab === 'episodes'} />
          {confirmRepair ? (
            <div
              className="rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] bg-[linear-gradient(var(--surface-popover,var(--bg-surface)),var(--surface-popover,var(--bg-surface)))] p-3"
              role="group"
              aria-label="잔여 일본어 정리 확인"
            >
              <p className="mb-2 text-sm">
                저장된 번역을 검사하고, 정리가 가능한 회차를 대기열에 추가할까요?
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className="v2-btn-soft"
                  onClick={() => setConfirmRepair(false)}
                >
                  돌아가기
                </button>
                <button
                  type="button"
                  className="v2-btn-primary"
                  onClick={() => {
                    setConfirmRepair(false);
                    repair.mutate();
                  }}
                >
                  일괄 정리 요청
                </button>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      {(
        [
          ['전체 수집', ingest],
          ['남은 화 번역', translate],
          ['잔여 일본어 정리', repair],
        ] as const
      ).map(([name, mutation]) =>
        mutation.error ? (
          <p
            key={name}
            role="alert"
            className="v2-surface border-l-[3px] border-l-[var(--shu)] px-4 py-3 text-sm"
          >
            {name} · {mutation.error.message}
          </p>
        ) : mutation.data ? (
          <p
            key={name}
            role="status"
            className="v2-surface tnum border-l-[3px] border-l-[var(--jade)] px-4 py-3 text-sm"
          >
            {mutation.data}
          </p>
        ) : null
      )}
      <div
        className="no-scrollbar flex min-w-0 flex-nowrap gap-1.5 overflow-x-auto border-b border-[var(--rule)] px-0.5 py-1.5"
        role="group"
        aria-label="작품 정보 보기"
      >
        {tabs.map(([value, text]) => (
          <button
            key={value}
            type="button"
            className="h-9 shrink-0 whitespace-nowrap rounded-[9px] border border-[var(--rule-strong)] px-3 text-sm font-semibold text-[var(--ink-2)] hover:border-[var(--ink)] aria-pressed:border-[var(--ink)] aria-pressed:bg-[var(--ink)] aria-pressed:text-[var(--bg)]"
            aria-pressed={tab === value}
            onClick={() =>
              void navigate({
                search: { ...search, tab: value === 'episodes' ? undefined : value },
                resetScroll: false,
              })
            }
          >
            {text}
          </button>
        ))}
      </div>
      <div hidden={tab !== 'episodes'}>
        <EpisodeList
          novelId={novelId}
          episodes={episodes}
          profile={profile}
          readingNumber={novel.currentEpisodeNumber}
          onChanged={invalidate}
        />
      </div>
      <div hidden={tab !== 'glossary'}>
        <NovelGlossary detail={detail.data} invalidate={invalidate} />
      </div>
      {tab === 'translation' ? (
        <TranslationInfo detail={detail.data} profile={profile} refresh={invalidate} />
      ) : null}
    </div>
  );
}

export function NovelDetailPage() {
  const { novelId } = useParams({ from: '/novels/$novelId' });
  const profile = useOfflineProfile();
  return <NovelDetail key={`${profile}:${novelId}`} novelId={novelId} profile={profile} />;
}

export default NovelDetailPage;
