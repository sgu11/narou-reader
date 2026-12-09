import { useMutation } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ChevronLeft, ChevronRight, Download, ListChecks, SlidersHorizontal } from 'lucide-react';
import { useDeferredValue, useLayoutEffect, useMemo, useRef, useState, type Ref } from 'react';
import { EpisodeWorkDialog, type EpisodeWorkDraft } from '@v2/components/EpisodeWorkDialog';
import { v2Api } from '@v2/lib/api';
import { useOnline } from '@v2/lib/offline-db';
import type { V2NovelEpisodeRow } from '@v2/types/api';

type EpisodeStatus = V2NovelEpisodeRow['translationStatus'];
type EpisodeFilter = 'all' | EpisodeStatus | 'warning' | 'uncollected' | 'fetched';

const episodeStatus: Record<EpisodeStatus, [string, string]> = {
  none: ['미번역', 'dim'],
  queued: ['대기', 'dim'],
  processing: ['번역 중', 'run'],
  available: ['번역 완료', 'run'],
  failed: ['실패', 'warn'],
};
const field =
  'min-w-0 rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm placeholder:text-[var(--ink-3)] focus:border-[var(--shu)] focus:outline-none';
const selectField =
  'h-10 min-w-0 rounded-[10px] border border-[var(--rule-strong)] px-3 py-2 text-sm supports-[color:rgb(from_white_r_g_b_/_1)]:bg-[rgb(from_var(--surface-popover,var(--bg-surface))_r_g_b_/_1)]! supports-[color:rgb(from_white_r_g_b_/_1)]:[&_option]:bg-[rgb(from_var(--surface-popover,var(--bg-surface))_r_g_b_/_1)]!';
const pill = 'v2-status-pill tnum';
const episodePageSize = 100;

function EpisodePager({
  page,
  pageCount,
  placement,
  onPageChange,
  selectRef,
}: {
  page: number;
  pageCount: number;
  placement: '상단' | '하단';
  onPageChange: (page: number) => void;
  selectRef?: Ref<HTMLSelectElement>;
}) {
  return (
    <nav
      aria-label={`회차 목록 페이지 이동 ${placement}`}
      className="flex items-center justify-end gap-2 py-3"
    >
      <button
        type="button"
        className="v2-btn-soft"
        aria-label="이전 페이지"
        disabled={page === 1}
        onClick={() => onPageChange(page - 1)}
      >
        <ChevronLeft size={16} aria-hidden="true" />
      </button>
      <select
        ref={selectRef}
        aria-label="회차 목록 페이지"
        className={`${selectField} tnum`}
        value={page}
        onChange={(event) => onPageChange(Number(event.target.value))}
      >
        {Array.from({ length: pageCount }, (_, index) => (
          <option key={index + 1} value={index + 1}>
            {index + 1} / {pageCount}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="v2-btn-soft"
        aria-label="다음 페이지"
        disabled={page === pageCount}
        onClick={() => onPageChange(page + 1)}
      >
        <ChevronRight size={16} aria-hidden="true" />
      </button>
    </nav>
  );
}

function matchesFilter(episode: V2NovelEpisodeRow, filter: EpisodeFilter) {
  switch (filter) {
    case 'all':
      return true;
    case 'warning':
      return episode.hasWarnings;
    case 'uncollected':
      return episode.fetchStatus !== 'fetched';
    case 'fetched':
      return episode.fetchStatus === 'fetched';
    default:
      return episode.translationStatus === filter;
  }
}

interface EpisodeListProps {
  episodes: V2NovelEpisodeRow[];
  novelId: string;
  profile: string | null;
  readingNumber: number | null;
  onChanged: () => void;
}

export function EpisodeList({
  episodes,
  novelId,
  profile,
  readingNumber,
  onChanged,
}: EpisodeListProps) {
  const { page: requestedPage = 1, episode: targetId } = useSearch({ from: '/novels/$novelId' });
  const navigate = useNavigate({ from: '/novels/$novelId' });
  const online = useOnline();
  const sectionRef = useRef<HTMLElement>(null);
  const pageSelect = useRef<HTMLSelectElement>(null);
  const targetLink = useRef<HTMLAnchorElement>(null);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<EpisodeFilter>('all');
  const [selected, setSelected] = useState<Set<string> | null>(null);
  const [draft, setDraft] = useState<EpisodeWorkDraft | null>(null);
  const [feedback, setFeedback] = useState<{ text: string; error?: true } | null>(null);
  const normalizedSearch = search.trim().toLocaleLowerCase().replace(/화$/, '');
  const searchText = useDeferredValue(normalizedSearch);
  const matches = useMemo(
    () =>
      episodes.filter(
        (episode) =>
          matchesFilter(episode, filter) &&
          (!searchText ||
            [String(episode.episodeNumber), episode.titleJa, episode.titleKo].some((value) =>
              value?.toLocaleLowerCase().includes(searchText)
            ))
      ),
    [episodes, filter, searchText]
  );
  const targetIndex =
    targetId && filter === 'all' && !search ? matches.findIndex(({ id }) => id === targetId) : -1;
  const pageCount = Math.max(1, Math.ceil(matches.length / episodePageSize));
  const page =
    targetIndex >= 0
      ? Math.floor(targetIndex / episodePageSize) + 1
      : Math.min(requestedPage, pageCount);
  const start = (page - 1) * episodePageSize;
  const visible = matches.slice(start, start + episodePageSize);
  const pageIsSelected = Boolean(
    visible.length && selected && visible.every(({ id }) => selected.has(id))
  );
  const selectedEpisodes = useMemo(
    () => (selected?.size ? episodes.filter(({ id }) => selected.has(id)) : []),
    [episodes, selected]
  );
  const checkedCount = selectedEpisodes.length;

  useLayoutEffect(() => {
    if (targetIndex < 0) return;
    targetLink.current?.scrollIntoView({ block: 'center' });
    targetLink.current?.focus({ preventScroll: true });
  }, [targetId, targetIndex]);

  const collect = useMutation({
    networkMode: 'always',
    mutationFn: (episode: V2NovelEpisodeRow) => v2Api.collectEpisode(novelId, episode.id),
    onMutate: () => setFeedback(null),
    onSuccess: (result, episode) => {
      setFeedback({
        text:
          result.status === 'fetched'
            ? `${episode.episodeNumber}화 원문을 수집했습니다.`
            : `${episode.episodeNumber}화 원문을 수집 중입니다.`,
      });
      onChanged();
    },
    onError: (error, episode) => {
      setFeedback({
        text: `${episode.episodeNumber}화 원문 수집 실패 · ${error.message}`,
        error: true,
      });
      onChanged();
    },
  });

  function resetPage() {
    if (requestedPage !== 1 || targetId) {
      void navigate({ search: {}, replace: true, resetScroll: false });
    }
  }

  function openPage(nextPage: number) {
    void navigate({ search: { page: nextPage > 1 ? nextPage : undefined }, resetScroll: false });
    sectionRef.current?.scrollIntoView({ block: 'start' });
    pageSelect.current?.focus({ preventScroll: true });
  }

  function toggleEpisode(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function togglePage() {
    setSelected((current) => {
      const next = new Set(current);
      for (const { id } of visible) {
        if (pageIsSelected) next.delete(id);
        else next.add(id);
      }
      return next;
    });
  }

  function showDraft(next: EpisodeWorkDraft) {
    setFeedback(null);
    setDraft(next);
  }

  function planWork() {
    if (selected) {
      const allTranslated = selectedEpisodes.every(
        ({ translationStatus }) => translationStatus === 'available'
      );
      const allCollected = selectedEpisodes.every(({ fetchStatus }) => fetchStatus === 'fetched');
      const allUntranslated = selectedEpisodes.every(
        ({ translationStatus }) => translationStatus === 'none' || translationStatus === 'failed'
      );
      showDraft({
        title: `선택한 ${checkedCount.toLocaleString('ko-KR')}화`,
        episodes: selectedEpisodes,
        restrictToEpisodes: true,
        fixedRange: true,
        action: allTranslated
          ? 'retranslate'
          : allCollected && allUntranslated
            ? 'translate'
            : 'prepare',
      });
      return;
    }
    const filtered = filter !== 'all' || searchText !== '';
    showDraft({
      title: filtered ? `검색·필터 결과 ${matches.length.toLocaleString('ko-KR')}화` : '작품 전체',
      episodes: matches,
      restrictToEpisodes: filtered,
      action:
        filter === 'uncollected'
          ? 'collect'
          : filter === 'none' || filter === 'failed'
            ? 'translate'
            : filter === 'available' || filter === 'warning'
              ? 'retranslate'
              : 'prepare',
    });
  }

  return (
    <section
      ref={sectionRef}
      className="v2-surface min-w-0 scroll-mt-20 px-4 sm:px-5"
      aria-label="회차 목록"
    >
      <div className="space-y-2.5 border-b border-[var(--rule)] py-4">
        <div className="flex flex-wrap items-center gap-2">
          <input
            type="search"
            aria-label="회차 번호 또는 제목 검색"
            placeholder="회차 번호 또는 제목 검색"
            className={`${field} min-w-32 flex-1`}
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              resetPage();
            }}
          />
          <select
            aria-label="번역 상태 필터"
            className={`${selectField} shrink-0 whitespace-nowrap`}
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value as EpisodeFilter);
              resetPage();
            }}
          >
            <option value="all">모든 상태</option>
            <optgroup label="원문 수집">
              <option value="uncollected">원문 미수집</option>
              <option value="fetched">원문 수집됨</option>
            </optgroup>
            <optgroup label="번역">
              {(Object.keys(episodeStatus) as EpisodeStatus[]).map((status) => (
                <option key={status} value={status}>
                  {episodeStatus[status][0]}
                </option>
              ))}
              <option value="warning">경고 있음</option>
            </optgroup>
          </select>
          <span className="tnum shrink-0 whitespace-nowrap text-sm text-[var(--ink-2)]">
            {matches.length.toLocaleString('ko-KR')}화
          </span>
        </div>
        {episodes.length ? (
          <div
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2"
            role="group"
            aria-label="회차 작업 도구"
          >
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                className="v2-btn-soft min-h-11 whitespace-nowrap aria-pressed:border-[var(--ink)]! aria-pressed:bg-[var(--bg-subtle)]!"
                aria-pressed={selected !== null}
                onClick={() => setSelected((current) => (current ? null : new Set()))}
              >
                <ListChecks size={16} aria-hidden="true" />
                {selected ? '선택 끝내기' : '회차 선택'}
              </button>
              {selected ? (
                <button
                  type="button"
                  className="v2-btn-soft min-h-11 whitespace-nowrap"
                  disabled={!visible.length}
                  onClick={togglePage}
                >
                  {pageIsSelected ? '이 페이지 선택 해제' : '이 페이지 선택'}
                </button>
              ) : null}
              <button
                type="button"
                className="v2-btn-primary min-h-11 whitespace-nowrap"
                disabled={
                  !online ||
                  (selected ? !checkedCount : !matches.length || searchText !== normalizedSearch)
                }
                onClick={planWork}
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
                {selected ? '선택 회차 작업' : '회차 작업'}
              </button>
            </div>
            {selected ? (
              <output className="tnum shrink-0 text-sm font-semibold text-[var(--ink-2)]">
                {checkedCount.toLocaleString('ko-KR')}화 선택됨
              </output>
            ) : null}
            {!online ? (
              <p className="text-xs text-[var(--ink-2)]">회차 작업은 온라인에서 할 수 있습니다.</p>
            ) : null}
          </div>
        ) : null}
        {feedback ? (
          <p
            role={feedback.error ? 'alert' : 'status'}
            className="rounded-lg bg-[var(--bg-subtle)] p-2 text-sm"
          >
            {feedback.text}
          </p>
        ) : null}
      </div>
      {pageCount > 1 ? (
        <EpisodePager
          page={page}
          pageCount={pageCount}
          placement="상단"
          onPageChange={openPage}
          selectRef={pageSelect}
        />
      ) : null}
      {matches.length === 0 ? (
        <p className="py-4 text-sm text-[var(--ink-2)]">
          {episodes.length === 0
            ? '회차를 보려면 작품을 수집해 주세요.'
            : '조건에 맞는 회차가 없습니다.'}
        </p>
      ) : null}
      <ol className="divide-y divide-[var(--rule)] py-1">
        {visible.map((episode, index) => {
          const [label, tone] = episodeStatus[episode.translationStatus];
          const target = start + index === targetIndex;
          const fetched = episode.fetchStatus === 'fetched';
          const fetching = episode.fetchStatus === 'fetching';
          const canTranslate =
            fetched &&
            (episode.translationStatus === 'none' || episode.translationStatus === 'failed');
          const isCollecting = collect.isPending && collect.variables?.id === episode.id;
          return (
            <li key={episode.id} className="flex min-w-0 items-center gap-1 py-0.5 sm:gap-2">
              {selected ? (
                <label className="grid size-11 shrink-0 cursor-pointer place-items-center">
                  <input
                    type="checkbox"
                    className="size-4 accent-[var(--ink)]"
                    aria-label={`${episode.episodeNumber}화 선택`}
                    checked={selected.has(episode.id)}
                    onChange={() => toggleEpisode(episode.id)}
                  />
                </label>
              ) : null}
              <Link
                ref={target ? targetLink : undefined}
                to="/reader/$episodeId"
                params={{ episodeId: episode.id }}
                className={`grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 rounded-[10px] py-2.5 pr-2 transition-colors hover:bg-[var(--bg-subtle)] sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center${target ? ' bg-[var(--bg-subtle)]' : ''}`}
              >
                <span className="tnum min-w-10 whitespace-nowrap text-xs font-semibold text-[var(--ink-2)]">
                  {episode.episodeNumber}화
                </span>
                <div className="min-w-0">
                  <p
                    lang={episode.titleKo ? 'ko' : episode.titleJa ? 'ja' : undefined}
                    className="font-semibold break-words"
                  >
                    {episode.titleKo ?? episode.titleJa ?? `${episode.episodeNumber}화`}
                  </p>
                  {episode.translationModel ? (
                    <code className="break-all font-[family-name:var(--font-mono)] text-xs text-[var(--ink-2)]">
                      {episode.translationModel}
                    </code>
                  ) : null}
                </div>
                <div className="col-start-2 flex flex-wrap items-center gap-1.5 sm:col-start-3">
                  <span
                    className={`${pill} v2-status-${fetched ? tone : episode.fetchStatus === 'failed' ? 'warn' : 'dim'}`}
                  >
                    {fetched
                      ? label
                      : fetching
                        ? '원문 수집 중'
                        : episode.fetchStatus === 'failed'
                          ? '수집 실패'
                          : '원문 미수집'}
                  </span>
                  {episode.hasWarnings ? (
                    <span className={`${pill} v2-status-warn`}>품질 경고</span>
                  ) : null}
                </div>
              </Link>
              {!selected && (!fetched || canTranslate) ? (
                <button
                  type="button"
                  className="v2-btn-soft min-h-11 shrink-0 whitespace-nowrap px-2! sm:px-3!"
                  disabled={!online || fetching || collect.isPending}
                  aria-label={
                    fetched
                      ? `${episode.episodeNumber}화 번역`
                      : `${episode.episodeNumber}화 원문 수집`
                  }
                  onClick={() =>
                    fetched
                      ? showDraft({
                          title: `${episode.episodeNumber}화`,
                          episodes: [episode],
                          restrictToEpisodes: true,
                          fixedRange: true,
                          action: 'translate',
                        })
                      : collect.mutate(episode)
                  }
                >
                  {!fetched ? <Download size={15} aria-hidden="true" /> : null}
                  {isCollecting || fetching ? '수집 중' : fetched ? '번역' : '수집'}
                </button>
              ) : null}
            </li>
          );
        })}
      </ol>
      {pageCount > 1 ? (
        <div className="border-t border-[var(--rule)]">
          <EpisodePager
            page={page}
            pageCount={pageCount}
            placement="하단"
            onPageChange={openPage}
          />
        </div>
      ) : null}
      {draft ? (
        <EpisodeWorkDialog
          novelId={novelId}
          profile={profile}
          readingNumber={readingNumber}
          draft={draft}
          onClose={() => setDraft(null)}
          onDone={(message, action) => {
            setFeedback({ text: message });
            if (action !== 'offline') onChanged();
            setDraft(null);
            setSelected(null);
          }}
        />
      ) : null}
    </section>
  );
}
