import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Sparkles, X } from 'lucide-react';
import { ApiError, apiFetch } from '@v2/lib/api';
import { useOnline } from '@v2/lib/offline-db';

type Suggestion = {
  line: number;
  category: string;
  reason: string;
  source: string;
  before: string;
  after: string;
};

type Audit = {
  jobId: string;
  editionId: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  stale: boolean;
  modelName: string;
  checkedLines: number;
  totalLines: number;
  suggestions: Suggestion[];
};

const categoryLabels: Record<string, string> = {
  actor_inversion: '행위 주체',
  idiom_literalism: '관용 표현',
  register_break: '말투 불일치',
  nonsense_onomatopoeia: '의성어·의태어',
};

function auditError(error: Error) {
  if (error instanceof ApiError) {
    if (error.status === 429) return '요청이 많습니다. 잠시 뒤 다시 시도해 주세요.';
    if (error.message === 'active_translation')
      return '진행 중인 번역이 끝나면 적용할 수 있습니다.';
    if (error.message === 'stale_edition' || error.message === 'stale_line')
      return '판본이 바뀌었습니다. 최신 판본을 열어 검수해 주세요.';
    if (error.message === 'unsupported' || error.message === 'unaligned')
      return '이 판본은 AI 의미 검수를 지원하지 않습니다.';
    if (error.message === 'invalid_replacement') return '제안의 인용과 줄 구성을 확인해 주세요.';
  }
  return 'AI 의미 검수 요청을 처리하지 못했습니다.';
}

interface Props {
  episodeId: string;
  editionId: string;
  profileId: string;
  onJump: (line: number) => void;
  onApplied: (editionId: string, count: number) => void;
}

export function ReaderSemanticReview(props: Props) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <>
      <button
        type="button"
        className="v2-btn-soft"
        ref={trigger}
        disabled={!online}
        onClick={() => setOpen(true)}
      >
        <Sparkles size={14} aria-hidden="true" />
        AI 의미 검수
      </button>
      {open ? (
        <AuditDialog
          {...props}
          online={online}
          close={(restoreFocus) => {
            setOpen(false);
            if (restoreFocus) trigger.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}

type Patch = Pick<Suggestion, 'line' | 'before' | 'after'>;

function AuditDialog({
  episodeId,
  editionId,
  profileId,
  online,
  close,
  onJump,
  onApplied,
}: Props & { online: boolean; close: (restoreFocus: boolean) => void }) {
  const [jobId, setJobId] = useState<string>();
  const dialog = useRef<HTMLDialogElement>(null);
  const jump = useRef<number | null>(null);
  const endpoint = `/api/translations/episodes/${encodeURIComponent(episodeId)}/semantic-audit`;
  const audit = useQuery({
    queryKey: ['v2', 'semantic-audit', profileId, episodeId, editionId, jobId],
    enabled: online,
    retry: false,
    queryFn: async ({ signal }) => {
      const search = new URLSearchParams(jobId ? { jobId } : { editionId });
      try {
        return await apiFetch<Audit>(`${endpoint}?${search}`, { signal });
      } catch (error) {
        if (!jobId && error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
    refetchInterval: (query) =>
      query.state.data?.stale ||
      (query.state.data?.status !== 'queued' && query.state.data?.status !== 'running')
        ? false
        : 4_000,
  });
  const start = useMutation({
    mutationFn: (force: boolean) =>
      apiFetch<{ jobId: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ editionId, force }),
      }),
    onSuccess: (result) => setJobId(result.jobId),
  });
  const apply = useMutation({
    mutationFn: ({ id, patches }: { id: string; patches: Patch[] }) =>
      apiFetch<{ editionId: string }>(`${endpoint}/apply`, {
        method: 'POST',
        body: JSON.stringify({ jobId: id, patches }),
      }),
    onSuccess: (result, request) => {
      dialog.current?.close();
      onApplied(result.editionId, request.patches.length);
    },
  });

  useEffect(() => dialog.current?.showModal(), []);

  const snapshot = audit.data;
  const stale = !!snapshot && (snapshot.editionId !== editionId || snapshot.stale);
  const queued = snapshot?.status === 'queued';
  const running = snapshot?.status === 'running';
  const failed = snapshot?.status === 'failed';
  const ready = snapshot?.status === 'completed' && !stale;
  const busy = start.isPending || apply.isPending;
  const error = start.error ?? apply.error;

  return (
    <dialog
      ref={dialog}
      aria-labelledby="semantic-review-title"
      onCancel={(event) => {
        if (apply.isPending) event.preventDefault();
      }}
      onClose={() => {
        const line = jump.current;
        close(line === null);
        if (line !== null) onJump(line);
      }}
      className="v2-glass-strong fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[min(42rem,calc(100%-1.5rem))] max-w-none overflow-hidden rounded-2xl border border-[var(--rule-strong)] p-0 text-[var(--ink)] backdrop:bg-black/55"
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] flex-col">
        <header className="flex shrink-0 items-center justify-between gap-2 border-b border-[var(--rule)] px-4 py-3 sm:px-5">
          <h2
            id="semantic-review-title"
            className="font-[family-name:var(--font-serif)] text-lg font-bold"
          >
            AI 의미 검수
          </h2>
          <button
            type="button"
            autoFocus
            aria-label="AI 의미 검수 닫기"
            disabled={apply.isPending}
            onClick={() => dialog.current?.close()}
            className="grid size-11 shrink-0 place-items-center rounded-full border border-[var(--rule)] hover:border-[var(--ink)]"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {snapshot?.modelName ? (
            <p className="text-xs text-[var(--ink-2)] [overflow-wrap:anywhere]">
              검수 모델 · {snapshot.modelName}
            </p>
          ) : null}
          {!online ? (
            <p role="status" className="text-sm">
              온라인에서 검수를 진행할 수 있습니다.
            </p>
          ) : null}
          {audit.isPending && online ? (
            <p role="status" className="text-sm">
              검수 상태를 불러오는 중…
            </p>
          ) : null}
          {audit.error ? (
            <div className="v2-error flex flex-wrap items-center gap-2" role="alert">
              검수 결과를 불러오지 못했습니다.
              <button type="button" className="v2-btn-soft" onClick={() => void audit.refetch()}>
                다시 불러오기
              </button>
            </div>
          ) : null}
          {error ? (
            <p role="alert" className="v2-error">
              {auditError(error)}
            </p>
          ) : null}
          {stale ? (
            <p role="status" className="text-sm">
              판본이 변경되어 이 검수 결과를 적용할 수 없습니다.
            </p>
          ) : null}
          {!stale && (queued || running) ? (
            <p role="status" className="text-sm">
              {queued
                ? '검수 대기 중…'
                : `검수 중… ${snapshot.checkedLines}/${snapshot.totalLines}줄`}
            </p>
          ) : null}
          {failed && !stale ? (
            <p role="status" className="text-sm">
              검수를 마치지 못했습니다.
            </p>
          ) : null}
          {online && !stale && !queued && !running && audit.isSuccess ? (
            <button
              type="button"
              className={snapshot ? 'v2-btn-soft' : 'v2-btn-primary'}
              disabled={busy}
              onClick={() => start.mutate(!!snapshot)}
            >
              {start.isPending ? '요청 중…' : snapshot ? '다시 검수' : '검수 요청'}
            </button>
          ) : null}
          {ready ? (
            <>
              <p className="tnum text-xs text-[var(--ink-2)]">
                {snapshot.totalLines}줄 중 {snapshot.checkedLines}줄 확인
              </p>
              {snapshot.suggestions.length ? (
                <AuditSuggestions
                  key={snapshot.jobId}
                  suggestions={snapshot.suggestions}
                  busy={busy}
                  canSubmit={online && !audit.error}
                  onJump={(line) => {
                    jump.current = line;
                    dialog.current?.close();
                  }}
                  onSubmit={(patches) => apply.mutate({ id: snapshot.jobId, patches })}
                />
              ) : (
                <p role="status" className="text-sm">
                  반영할 제안이 없습니다.
                </p>
              )}
            </>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}

function AuditSuggestions({
  suggestions,
  busy,
  canSubmit,
  onJump,
  onSubmit,
}: {
  suggestions: Suggestion[];
  busy: boolean;
  canSubmit: boolean;
  onJump: (line: number) => void;
  onSubmit: (patches: Patch[]) => void;
}) {
  const [selected, setSelected] = useState<number[]>([]);
  const [edits, setEdits] = useState<Record<number, string>>({});
  const patches = suggestions
    .filter(({ line }) => selected.includes(line))
    .map(({ line, before, after }) => ({ line, before, after: edits[line] ?? after }));
  const valid =
    patches.length > 0 &&
    patches.every(
      ({ before, after }) =>
        after.trim() && before.trim() !== after.trim() && !/[\r\n\u0000\u2028\u2029]/u.test(after)
    );
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && canSubmit && valid) onSubmit(patches);
      }}
    >
      {suggestions.map(({ line, reason, source, before, after, category }) => (
        <section key={line} className="v2-surface min-w-0 space-y-2 p-3">
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <label className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold">
              <input
                type="checkbox"
                checked={selected.includes(line)}
                className="size-4 accent-[var(--ink)]"
                disabled={busy}
                onChange={(event) => {
                  const checked = event.target.checked;
                  setSelected((items) =>
                    checked ? [...items, line] : items.filter((item) => item !== line)
                  );
                }}
              />
              {line}줄 반영
            </label>
            <button
              type="button"
              className="v2-btn-soft"
              disabled={busy}
              onClick={() => onJump(line)}
            >
              줄로 이동
            </button>
          </div>
          <p className="text-sm font-semibold">
            {Object.hasOwn(categoryLabels, category) ? categoryLabels[category] : '검수 제안'}
          </p>
          <p className="text-xs text-[var(--ink-2)] [overflow-wrap:anywhere]">{reason}</p>
          <div className="space-y-1.5 rounded-lg bg-[var(--bg-subtle)] p-2.5 text-sm [overflow-wrap:anywhere]">
            <p lang="ja">{source}</p>
            <p lang="ko">{before}</p>
          </div>
          <label className="grid gap-1 text-xs font-semibold">
            {line}줄 수정 제안
            <textarea
              lang="ko"
              rows={2}
              maxLength={12_000}
              className="w-full resize-y rounded-lg border border-[var(--rule-strong)] bg-[var(--bg)] px-3 py-2 text-sm font-normal"
              value={edits[line] ?? after}
              readOnly={busy}
              onChange={(event) => {
                const value = event.target.value;
                setEdits((current) => ({ ...current, [line]: value }));
              }}
            />
          </label>
        </section>
      ))}
      <button type="submit" className="v2-btn-primary" disabled={busy || !canSubmit || !valid}>
        {busy ? '처리 중…' : patches.length ? `선택한 ${patches.length}줄 반영` : '적용할 줄 선택'}
      </button>
    </form>
  );
}
