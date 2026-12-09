import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { apiFetch } from '@v2/lib/api';
import { SOURCE_META } from '@v2/lib/covers';
import { useLibraryIndex } from '@v2/lib/offline-db';

type Status = 'queued' | 'running' | 'stalled' | 'finished' | 'skipped' | 'failed';
type QueueKind = 'session' | 'episode' | 'batch';
type QueueTarget =
  { kind: QueueKind; id: string } | { kind: 'session-episode'; id: string; episodeId: string };

interface QueueItem {
  kind: QueueKind;
  id: string;
  novelId: string;
  novelTitleJa: string;
  novelTitleKo: string | null;
  episodeNumber: number | null;
  modelName: string | null;
  status: 'queued' | 'running' | 'stalled';
  priority: number;
  completedEpisodes: number;
  failedEpisodes: number;
  skippedEpisodes: number;
  remainingEpisodes: number;
  totalEpisodes: number;
  createdAt: string;
}

interface QueueResponse {
  total: number;
  queued: number;
  running: number;
  stalled: number;
  remainingEpisodes: number;
  items: QueueItem[];
  backgroundJobs?: Array<{
    id: string;
    jobType: string;
    novelId: string;
    novelTitleJa: string;
    novelTitleKo: string | null;
    status: 'queued' | 'running';
    stage: string | null;
    processed: number | null;
    total: number | null;
    createdAt: string;
  }>;
}

interface SessionPage {
  total: number;
  offset: number;
  items: Array<{
    episodeId: string;
    episodeNumber: number | null;
    titleJa: string | null;
    titleKo: string | null;
    index: number;
    status: Status;
    outcome: 'available' | 'failed' | null;
    cancellable: boolean;
  }>;
}

type QueueAction =
  | { type: 'recover'; id: string }
  | { type: 'cancel'; target: QueueTarget }
  | { type: 'cancel-all' };

// AppShell's shared event stream invalidates both queue query families.
const queueKey = ['v2', 'translation-queue'] as const;
const sessionKey = ['v2', 'queue-session'] as const;
const pageSize = 30;
const label = {
  queued: '대기',
  running: '번역 중',
  stalled: '멈춤',
  finished: '완료',
  skipped: '건너뜀',
  failed: '실패',
} satisfies Record<Status, string>;
const backgroundLabels: Record<string, string> = {
  'catalog.ingest-all': '전체 수집',
  'glossary.generate': '용어집 생성',
  'glossary.bootstrap': '용어집 초안',
  'glossary.regenerate': '용어집 재생성',
  'glossary.spelling-review': '용어 표기 검토',
  'translation.glossary-repair': '용어 보정',
  'translation.semantic-audit': '번역 검토',
};
const inputClass =
  'h-10 w-full rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] px-3 text-sm placeholder:text-[var(--ink-3)] focus:border-[var(--shu)] focus:outline-none';

function StatusPill({ status, children }: { status: Status; children?: string }) {
  const tone =
    status === 'stalled' || status === 'failed'
      ? 'warn'
      : status === 'running' || status === 'finished'
        ? 'run'
        : 'dim';
  return (
    <span className={`v2-status-pill v2-status-${tone} tnum`}>{children ?? label[status]}</span>
  );
}

function QueueProgress({
  value,
  total,
  stalled = false,
}: {
  value: number;
  total: number;
  stalled?: boolean;
}) {
  const fill = stalled ? 'var(--shu)' : 'var(--jade)';
  return (
    <progress
      aria-label="처리된 회차"
      max={total || 1}
      value={value}
      style={{ '--fill': fill } as CSSProperties}
      className="block h-1 w-full appearance-none overflow-hidden rounded bg-[var(--rule)] [&::-moz-progress-bar]:bg-[var(--fill)] [&::-webkit-progress-bar]:bg-[var(--rule)] [&::-webkit-progress-value]:bg-[var(--fill)]"
    />
  );
}

async function runQueueAction(action: QueueAction) {
  if (action.type === 'recover') {
    const result = await apiFetch<{
      status: 'resumed' | 'closed_empty' | 'not_stalled';
      remaining: number;
    }>(`/api/translations/queue/sessions/${encodeURIComponent(action.id)}/recover`, {
      method: 'POST',
    });
    if (result.status === 'resumed') return `복구를 요청했습니다. 남은 회차 ${result.remaining}화`;
    if (result.status === 'closed_empty') return '남은 회차가 없어 세션을 종료했습니다.';
    return '세션 상태가 바뀌었습니다. 현재 대기열을 확인해 주세요.';
  }
  const body = action.type === 'cancel-all' ? { all: true } : { items: [action.target] };
  const result = await apiFetch<{ cancelled: number }>('/api/translations/queue/cancel', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  return result.cancelled
    ? `${result.cancelled}건을 취소했습니다.`
    : '취소할 작업이 남아 있지 않습니다.';
}

interface ConfirmAction {
  action: QueueAction;
  title: string;
  message: string;
  button: string;
}

function Confirmation({
  confirmation,
  busy,
  onDismiss,
  onConfirm,
}: {
  confirmation: ConfirmAction;
  busy: boolean;
  onDismiss: () => void;
  onConfirm: () => void;
}) {
  const promptId = useId();
  const dismissButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    dismissButton.current?.focus();
  }, [confirmation]);
  return (
    <div
      role="dialog"
      aria-label={confirmation.title}
      aria-describedby={promptId}
      className="rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] bg-[linear-gradient(var(--surface-popover,var(--bg-surface)),var(--surface-popover,var(--bg-surface)))] p-3"
    >
      <p id={promptId} className="mb-2 text-sm text-[var(--ink-2)]">
        {confirmation.message}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          ref={dismissButton}
          type="button"
          className="v2-btn-soft"
          onClick={onDismiss}
          disabled={busy}
        >
          돌아가기
        </button>
        <button type="button" className="v2-btn-primary" onClick={onConfirm} disabled={busy}>
          {busy ? '처리 중…' : confirmation.button}
        </button>
      </div>
    </div>
  );
}

function SessionEpisodes({
  item,
  selected,
  busy,
  onSelect,
  onDismiss,
  onConfirm,
}: {
  item: QueueItem;
  selected: ConfirmAction | null;
  busy: boolean;
  onSelect: (confirmation: ConfirmAction) => void;
  onDismiss: () => void;
  onConfirm: () => void;
}) {
  const [offset, setOffset] = useState<number | null>(null);
  const children = useQuery({
    queryKey: [...sessionKey, item.id, offset],
    queryFn: ({ signal }) =>
      apiFetch<SessionPage>(
        `/api/translations/queue/sessions/${encodeURIComponent(item.id)}?limit=${pageSize}${offset === null ? '' : `&offset=${offset}`}`,
        { signal }
      ),
    refetchInterval: 8_000,
    retry: false,
  });
  const childPage = children.data;
  return (
    <div className="rounded-[10px] border border-[var(--rule)] bg-[var(--bg-subtle)] px-3">
      {children.isPending ? (
        <p role="status" className="py-3 text-sm">
          세션 회차를 불러오는 중…
        </p>
      ) : null}
      {children.error ? (
        <p role="alert" className="py-3 text-sm">
          {children.error.message}
        </p>
      ) : null}
      {childPage ? (
        <>
          <div className="flex flex-wrap items-center gap-2 py-2">
            <button
              type="button"
              className="v2-btn-soft"
              disabled={childPage.offset === 0 || busy}
              onClick={() => {
                onDismiss();
                setOffset(Math.max(0, childPage.offset - pageSize));
              }}
            >
              이전 회차
            </button>
            <button
              type="button"
              className="v2-btn-soft"
              disabled={childPage.offset + pageSize >= childPage.total || busy}
              onClick={() => {
                onDismiss();
                setOffset(childPage.offset + pageSize);
              }}
            >
              다음 회차
            </button>
          </div>
          <ul className="divide-y divide-[var(--rule)]">
            {childPage.items.map((episode) => (
              <li key={episode.index} className="space-y-2 py-2">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="tnum grow">
                    {episode.episodeNumber ?? episode.index + 1}화{' '}
                    {episode.titleKo ?? episode.titleJa}
                  </span>
                  <StatusPill status={episode.outcome === 'failed' ? 'failed' : episode.status} />
                  {episode.cancellable ? (
                    <button
                      type="button"
                      className="v2-btn-soft"
                      disabled={busy}
                      onClick={() =>
                        onSelect({
                          action: {
                            type: 'cancel',
                            target: {
                              kind: 'session-episode',
                              id: item.id,
                              episodeId: episode.episodeId,
                            },
                          },
                          title: '대기 회차 취소',
                          message: `${episode.episodeNumber ?? episode.index + 1}화를 번역 대기열에서 제외할까요?`,
                          button: '회차 취소',
                        })
                      }
                    >
                      회차 취소
                    </button>
                  ) : null}
                </div>
                {selected?.action.type === 'cancel' &&
                selected.action.target.kind === 'session-episode' &&
                selected.action.target.id === item.id &&
                selected.action.target.episodeId === episode.episodeId ? (
                  <Confirmation
                    confirmation={selected}
                    busy={busy}
                    onDismiss={onDismiss}
                    onConfirm={onConfirm}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

export function WorkbenchPage() {
  const queryClient = useQueryClient();
  const [page, setPage] = useState(0);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState<ConfirmAction | null>(null);
  const [search, setSearch] = useState('');
  const [libraryLimit, setLibraryLimit] = useState(8);
  const queue = useQuery({
    queryKey: [...queueKey, page],
    queryFn: ({ signal }) =>
      apiFetch<QueueResponse>(
        `/api/translations/queue?limit=${pageSize}&offset=${page * pageSize}`,
        { signal }
      ),
    refetchInterval: 8_000,
    networkMode: 'always',
  });
  const library = useLibraryIndex();
  const work = queue.data;
  const update = useMutation({
    networkMode: 'always',
    mutationFn: runQueueAction,
    onSuccess: () => {
      setConfirmation(null);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queueKey });
      void queryClient.invalidateQueries({ queryKey: sessionKey });
      void queryClient.invalidateQueries({ queryKey: ['v2', 'bootstrap'] });
    },
  });

  function select(next: ConfirmAction) {
    update.reset();
    setConfirmation(next);
  }
  function confirm() {
    if (confirmation && !update.isPending) update.mutate(confirmation.action);
  }
  function dismiss() {
    setConfirmation(null);
  }

  const searchText = search.trim().toLocaleLowerCase();
  const novels = library.data?.items.filter((novel) =>
    [novel.titleJa, novel.titleKo, novel.authorName].some((value) =>
      value?.toLocaleLowerCase().includes(searchText)
    )
  );
  const activeAll = confirmation?.action.type === 'cancel-all';
  const confirmationProps = { busy: update.isPending, onDismiss: dismiss, onConfirm: confirm };

  return (
    <div className="min-w-0 space-y-5 [&_button]:[transition-property:border-color,transform]!">
      <header className="flex flex-wrap items-end justify-between gap-x-8 gap-y-4 border-b-[1.5px] border-[var(--ink)] pb-4">
        <h1 className="font-[family-name:var(--font-serif)] text-[clamp(1.625rem,3vw,2.25rem)] font-bold leading-tight tracking-tight">
          번역실 · 대기열
        </h1>
        {work ? (
          <dl className="tnum flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--ink-2)]">
            {(
              [
                ['진행 중', work.running],
                ['대기', work.queued],
                ['멈춤', work.stalled],
                ['남은 회차', work.remainingEpisodes],
              ] as const
            ).map(([name, value]) => (
              <div key={name} className="flex shrink-0 flex-col whitespace-nowrap">
                <dt>{name}</dt>
                <dd className="font-[family-name:var(--font-mono)] text-lg font-semibold text-[var(--ink)]">
                  {value.toLocaleString('ko-KR')}
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
      </header>

      {update.error ? (
        <p
          role="alert"
          className="v2-surface border-l-[3px] border-l-[var(--shu)] px-4 py-3 text-sm"
        >
          {update.error.message}
        </p>
      ) : null}
      {update.data ? (
        <p
          role="status"
          className="v2-surface border-l-[3px] border-l-[var(--jade)] px-4 py-3 text-sm"
        >
          {update.data}
        </p>
      ) : null}

      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
        <section className="v2-surface min-w-0 p-4 sm:p-5" aria-labelledby="queue-title">
          <header className="mb-3 flex flex-wrap items-center justify-between gap-3 border-b border-[var(--rule)] pb-3">
            <h2 id="queue-title" className="font-[family-name:var(--font-serif)] text-lg font-bold">
              실시간 번역 대기열
            </h2>
            <button
              type="button"
              className="v2-btn-soft"
              disabled={!work?.total || update.isPending}
              onClick={() =>
                select({
                  action: { type: 'cancel-all' },
                  title: '번역 전체 취소',
                  message:
                    '번역 대기열의 모든 요청을 취소할까요? 실행 중인 번역도 취소 대상입니다.',
                  button: '전체 취소',
                })
              }
            >
              전체 취소
            </button>
          </header>
          {activeAll && confirmation ? (
            <Confirmation confirmation={confirmation} {...confirmationProps} />
          ) : null}
          {queue.isPending ? (
            <p role="status" className="py-2 text-sm text-[var(--ink-2)]">
              대기열을 불러오는 중…
            </p>
          ) : null}
          {queue.error ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <p className="grow">대기열을 불러오지 못했습니다. {queue.error.message}</p>
              <button type="button" className="v2-btn-soft" onClick={() => void queue.refetch()}>
                다시 불러오기
              </button>
            </div>
          ) : null}
          {work?.total === 0 ? (
            <p className="py-2 text-sm text-[var(--ink-2)]">대기 중인 번역이 없습니다.</p>
          ) : null}
          <ul className="divide-y divide-[var(--rule)]">
            {work?.items.map((item) => {
              const itemAction = confirmation?.action;
              const selected =
                itemAction?.type === 'recover'
                  ? itemAction.id === item.id
                  : itemAction?.type === 'cancel' &&
                    itemAction.target.kind === item.kind &&
                    itemAction.target.id === item.id;
              const title = item.novelTitleKo ?? item.novelTitleJa;
              const canRecover = item.kind === 'session' && item.status === 'stalled';
              const canCancel = item.status !== 'running';
              const isExpanded = item.id === expanded;
              const completed = Math.max(0, item.completedEpisodes - item.failedEpisodes);
              return (
                <li key={`${item.kind}:${item.id}`} className="space-y-2 py-4">
                  <div className="flex min-w-0 items-start justify-between gap-3">
                    <Link
                      to="/novels/$novelId"
                      params={{ novelId: item.novelId }}
                      className="min-w-0 font-[family-name:var(--font-serif)] font-bold hover:underline"
                    >
                      {title}
                    </Link>
                    <StatusPill status={item.status} />
                  </div>
                  <div className="tnum flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[var(--ink-2)]">
                    <span>
                      {item.kind === 'session'
                        ? '번역 세션'
                        : item.kind === 'episode'
                          ? '개별 번역'
                          : '일괄 번역'}
                    </span>
                    {item.episodeNumber !== null ? <span>· {item.episodeNumber}화</span> : null}
                    {item.modelName ? (
                      <code className="break-all font-[family-name:var(--font-mono)]">
                        {item.modelName}
                      </code>
                    ) : null}
                  </div>
                  <QueueProgress
                    value={item.totalEpisodes - item.remainingEpisodes}
                    total={item.totalEpisodes}
                    stalled={item.status === 'stalled'}
                  />
                  <div className="tnum flex flex-wrap gap-x-3 gap-y-1 text-xs text-[var(--ink-2)]">
                    <span>
                      완료 {completed}/{item.totalEpisodes}화
                    </span>
                    {item.failedEpisodes > 0 ? <span>실패 {item.failedEpisodes}화</span> : null}
                    {item.skippedEpisodes > 0 ? <span>건너뜀 {item.skippedEpisodes}화</span> : null}
                    <span>남음 {item.remainingEpisodes}화</span>
                  </div>
                  {item.kind === 'session' || canCancel ? (
                    <div className="flex flex-wrap gap-2">
                      {item.kind === 'session' ? (
                        <button
                          type="button"
                          className="v2-btn-soft"
                          aria-expanded={isExpanded}
                          disabled={update.isPending}
                          onClick={() => {
                            dismiss();
                            setExpanded(isExpanded ? null : item.id);
                          }}
                        >
                          {isExpanded ? '회차 닫기' : '세션 회차'}
                        </button>
                      ) : null}
                      {canRecover ? (
                        <button
                          type="button"
                          className="v2-btn-jade !text-[var(--ink)] hover:!text-[var(--jade-contrast)]"
                          disabled={update.isPending}
                          onClick={() =>
                            select({
                              action: { type: 'recover', id: item.id },
                              title: '번역 세션 복구',
                              message: '멈춘 번역 세션을 남은 회차부터 다시 시작할까요?',
                              button: '복구 확인',
                            })
                          }
                        >
                          즉시 복구
                        </button>
                      ) : null}
                      {canCancel ? (
                        <button
                          type="button"
                          className="v2-btn-soft"
                          disabled={update.isPending}
                          onClick={() =>
                            select({
                              action: { type: 'cancel', target: { kind: item.kind, id: item.id } },
                              title: '번역 요청 취소',
                              message: `「${title}」의 번역 요청을 취소할까요?`,
                              button: '요청 취소',
                            })
                          }
                        >
                          요청 취소
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                  {selected && confirmation ? (
                    <Confirmation confirmation={confirmation} {...confirmationProps} />
                  ) : null}
                  {isExpanded ? (
                    <SessionEpisodes
                      item={item}
                      selected={confirmation}
                      onSelect={select}
                      {...confirmationProps}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
          {page > 0 || (work?.total ?? 0) > pageSize ? (
            <div className="flex flex-wrap justify-end gap-2 border-t border-[var(--rule)] pt-3">
              <button
                type="button"
                className="v2-btn-soft"
                disabled={page === 0 || update.isPending}
                onClick={() => {
                  dismiss();
                  setPage(page - 1);
                }}
              >
                이전
              </button>
              <button
                type="button"
                className="v2-btn-soft"
                disabled={!work || (page + 1) * pageSize >= work.total || update.isPending}
                onClick={() => {
                  dismiss();
                  setPage(page + 1);
                }}
              >
                다음
              </button>
            </div>
          ) : null}
          {work?.backgroundJobs?.length ? (
            <section className="border-t border-[var(--rule)] pt-3" aria-label="백그라운드 작업">
              <h3 className="font-[family-name:var(--font-serif)] font-bold">백그라운드 작업</h3>
              <ul className="divide-y divide-[var(--rule)]">
                {work.backgroundJobs.map((job) => (
                  <li key={job.id} className="space-y-2 py-3">
                    <div className="flex items-start justify-between gap-3">
                      <Link
                        to="/novels/$novelId"
                        params={{ novelId: job.novelId }}
                        className="min-w-0 font-semibold hover:underline"
                      >
                        {job.novelTitleKo ?? job.novelTitleJa}
                      </Link>
                      <StatusPill status={job.status}>
                        {job.status === 'running' ? '처리 중' : '대기'}
                      </StatusPill>
                    </div>
                    <p className="tnum text-xs text-[var(--ink-2)]">
                      {backgroundLabels[job.jobType] ?? job.jobType}
                      {job.processed != null && job.total != null
                        ? ` · ${job.processed}/${job.total}`
                        : ''}
                    </p>
                    {job.processed != null && job.total != null ? (
                      <QueueProgress value={job.processed} total={job.total} />
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
        </section>

        <section className="v2-surface min-w-0 space-y-3 p-4 sm:p-5" aria-labelledby="works-title">
          <h2
            id="works-title"
            className="border-b border-[var(--rule)] pb-3 font-[family-name:var(--font-serif)] text-lg font-bold"
          >
            작품별 번역실
          </h2>
          <input
            type="search"
            className={inputClass}
            aria-label="서재 작품 검색"
            placeholder="작품명 또는 작가 검색"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setLibraryLimit(8);
            }}
          />
          {library.isPending ? (
            <p role="status" className="text-sm text-[var(--ink-2)]">
              작품을 불러오는 중…
            </p>
          ) : null}
          {library.error ? (
            <p role="alert" className="text-sm">
              {library.error.message}
            </p>
          ) : null}
          {novels?.length === 0 ? (
            <p className="text-sm text-[var(--ink-2)]">찾은 작품이 없습니다.</p>
          ) : null}
          <ul className="grid gap-2">
            {novels?.slice(0, libraryLimit).map((novel) => (
              <li key={novel.novelId}>
                <Link
                  to="/novels/$novelId"
                  params={{ novelId: novel.novelId }}
                  className="block min-w-0 rounded-[10px] border border-[var(--rule)] px-3 py-2 hover:border-[var(--ink-2)] hover:bg-[var(--bg-subtle)]"
                >
                  <span className="block font-[family-name:var(--font-serif)] text-sm font-bold">
                    {novel.titleKo ?? novel.titleJa}
                  </span>
                  <span className="tnum mt-0.5 block text-xs text-[var(--ink-2)]">
                    {SOURCE_META[novel.sourceType].short} · 번역 {novel.translatedEpisodes}/
                    {novel.totalEpisodes}화
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          {novels && novels.length > libraryLimit ? (
            <button
              type="button"
              className="v2-btn-soft"
              onClick={() => setLibraryLimit(libraryLimit + 8)}
            >
              작품 더 보기
            </button>
          ) : null}
        </section>
      </div>
    </div>
  );
}

export default WorkbenchPage;
