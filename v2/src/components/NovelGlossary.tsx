import { useMutation } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import {
  MAX_GLOSSARY_ENTRY_NOTES_CHARS,
  MAX_NOVEL_NOTES_CHARS,
} from '../../../src/app/api/novels/[novelId]/glossary/limits';
import { isGlossaryName } from '../../../src/modules/translation/domain/glossary-entry';
import { ApiError, apiFetch, v2Api } from '@v2/lib/api';
import { useOnline } from '@v2/lib/offline-db';
import type { V2GlossaryItem, V2NovelDetailResponse } from '@v2/types/api';

const heading = 'font-[family-name:var(--font-serif)] text-lg font-bold';
const field =
  'min-w-0 rounded-[10px] border border-[var(--rule-strong)] bg-[var(--bg-surface)] px-3 py-2 text-sm placeholder:text-[var(--ink-3)] focus:border-[var(--shu)] focus:outline-none';
const selectField =
  'h-10 min-w-0 rounded-[10px] border border-[var(--rule-strong)] px-3 py-2 text-sm supports-[color:rgb(from_white_r_g_b_/_1)]:bg-[rgb(from_var(--surface-popover,var(--bg-surface))_r_g_b_/_1)]! supports-[color:rgb(from_white_r_g_b_/_1)]:[&_option]:bg-[rgb(from_var(--surface-popover,var(--bg-surface))_r_g_b_/_1)]!';
const pill = 'v2-status-pill tnum';

const statuses = [
  ['all', '전체'],
  ['suggested', '제안'],
  ['confirmed', '확정'],
  ['rejected', '반려'],
] as const;
type Status = (typeof statuses)[number][0];
type NamePatch = Partial<{ termKo: string; reading: string; notes: string }>;
type GlossaryAction =
  | { type: 'add'; entry: { termJa: string; termKo: string; category: 'character' | 'place' } }
  | { type: 'guide'; value: string }
  | { type: 'delete'; id: string }
  | { type: 'review'; id: string; status: 'confirmed' | 'rejected'; restoring?: true }
  | { type: 'edit'; id: string; patch: NamePatch };

export function NovelGlossary({
  detail,
  invalidate,
}: {
  detail: V2NovelDetailResponse;
  invalidate: (styleGuide?: string) => void;
}) {
  const { novel } = detail;
  const glossary = detail.glossary.filter(isGlossaryName);
  const online = useOnline();
  const [draft, setDraft] = useState<string>();
  const [termJa, setTermJa] = useState('');
  const [termKo, setTermKo] = useState('');
  const [category, setCategory] = useState<'character' | 'place'>('character');
  const [limit, setLimit] = useState(60);
  const [status, setStatus] = useState<Status>('all');
  const [editing, setEditing] = useState<V2GlossaryItem | null>(null);
  const guide = draft ?? novel.styleGuide ?? '';
  const path = `/api/novels/${encodeURIComponent(novel.novelId)}/glossary`;
  const mutation = useMutation({
    networkMode: 'always',
    mutationFn: async (action: GlossaryAction) => {
      if (action.type === 'add') {
        await v2Api.addGlossaryEntry(novel.novelId, action.entry);
        return '용어를 추가했습니다.';
      }
      if (action.type === 'guide') {
        await apiFetch(path, {
          method: 'PUT',
          body: JSON.stringify({ glossary: action.value }),
        });
        return '작품 번역 지침을 저장했습니다.';
      }
      if (action.type === 'delete') {
        await v2Api.deleteGlossaryEntry(novel.novelId, action.id);
        return '용어를 삭제했습니다.';
      }
      if (action.type === 'edit') {
        await apiFetch(`${path}/entries/${encodeURIComponent(action.id)}`, {
          method: 'PUT',
          body: JSON.stringify(action.patch),
        });
        return '이름 정보를 수정했습니다.';
      }
      await v2Api.confirmGlossaryEntry(novel.novelId, action.id, { status: action.status });
      if (action.restoring) return '반려한 이름을 복원했습니다.';
      return action.status === 'confirmed' ? '용어를 확정했습니다.' : '용어 제안을 반려했습니다.';
    },
    onSuccess: (_, action) => {
      if (action.type === 'add') {
        setTermJa('');
        setTermKo('');
      }
      if (action.type === 'guide') {
        invalidate(action.value);
        setDraft(undefined);
      } else {
        invalidate();
      }
      if (action.type === 'edit') setEditing(null);
    },
  });
  const disabled = !online || mutation.isPending;
  const sortedGlossary = glossary
    .filter((item) => status === 'all' || item.status === status)
    .sort((a, b) => Number(b.status === 'suggested') - Number(a.status === 'suggested'));
  const error = mutation.error;
  const errorMessage =
    error instanceof ApiError && error.status === 409
      ? error.message === 'Entry already exists'
        ? '이미 등록된 이름입니다.'
        : '진행 중인 번역 세션이 끝난 뒤 다시 시도해 주세요.'
      : error?.message;

  function addTerm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!disabled && termJa.trim() && termKo.trim())
      mutation.mutate({
        type: 'add',
        entry: { termJa: termJa.trim(), termKo: termKo.trim(), category },
      });
  }

  return (
    <section className="v2-surface min-w-0 space-y-4 p-4 sm:p-5" aria-label="용어집">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!disabled && guide !== (novel.styleGuide ?? '')) {
            mutation.mutate({ type: 'guide', value: guide });
          }
        }}
        className="space-y-2"
      >
        <label htmlFor="style-guide" className={heading}>
          작품 번역 지침
        </label>
        <textarea
          id="style-guide"
          rows={4}
          maxLength={MAX_NOVEL_NOTES_CHARS}
          className={`${field} block w-full resize-y`}
          value={guide}
          onChange={(event) => setDraft(event.target.value)}
          readOnly={mutation.isPending}
        />
        <button
          type="submit"
          className="v2-btn-soft"
          disabled={disabled || guide === (novel.styleGuide ?? '')}
        >
          지침 저장
        </button>
      </form>

      <form className="space-y-3 border-t border-[var(--rule)] pt-4" onSubmit={addTerm}>
        <h2 className={heading}>용어 추가</h2>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_auto_auto] lg:items-end">
          <label className="grid min-w-0 gap-1 text-sm font-semibold">
            일본어 원문
            <input
              required
              maxLength={500}
              className={field}
              value={termJa}
              onChange={(event) => setTermJa(event.target.value)}
              readOnly={mutation.isPending}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-semibold">
            한국어 번역
            <input
              required
              maxLength={500}
              className={field}
              value={termKo}
              onChange={(event) => setTermKo(event.target.value)}
              readOnly={mutation.isPending}
            />
          </label>
          <label className="grid min-w-0 gap-1 text-sm font-semibold">
            분류
            <select
              className={selectField}
              value={category}
              onChange={(event) => setCategory(event.target.value as 'character' | 'place')}
              disabled={mutation.isPending}
            >
              <option value="character">인물</option>
              <option value="place">지명</option>
            </select>
          </label>
          <button
            type="submit"
            className="v2-btn-primary justify-self-start"
            disabled={disabled || !termJa.trim() || !termKo.trim()}
          >
            추가
          </button>
        </div>
      </form>
      {mutation.isPending && !editing ? (
        <p role="status" className="text-sm text-[var(--ink-2)]">
          용어집 변경 사항을 저장하는 중…
        </p>
      ) : null}
      {errorMessage && !editing ? (
        <p role="alert" className="rounded-lg bg-[var(--shu-soft)] p-3 text-sm">
          {errorMessage}
        </p>
      ) : null}
      {mutation.data ? (
        <p role="status" className="rounded-lg bg-[var(--jade-soft)] p-3 text-sm">
          {mutation.data}
        </p>
      ) : null}
      {glossary.length > 0 ? (
        <div
          role="group"
          aria-label="이름 상태"
          className="no-scrollbar flex min-w-0 flex-nowrap gap-1.5 overflow-x-auto border-t border-[var(--rule)] pt-3"
        >
          {statuses.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === status}
              className="h-9 shrink-0 whitespace-nowrap rounded-[9px] border border-[var(--rule-strong)] px-3 text-sm font-semibold text-[var(--ink-2)] hover:border-[var(--ink)] aria-pressed:border-[var(--ink)] aria-pressed:bg-[var(--ink)] aria-pressed:text-[var(--bg)]"
              onClick={() => {
                setStatus(value);
                setLimit(60);
              }}
            >
              {label}
            </button>
          ))}
        </div>
      ) : null}
      {sortedGlossary.length === 0 ? (
        <p className="text-sm text-[var(--ink-2)]">등록된 용어가 없습니다.</p>
      ) : null}
      <ul className="divide-y divide-[var(--rule)]">
        {sortedGlossary.slice(0, limit).map((item) => (
          <li key={item.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 grow">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <p className="font-semibold [overflow-wrap:anywhere]">
                  {item.termKo}{' '}
                  <span lang="ja" className="font-normal text-[var(--ink-2)]">
                    {item.termJa}
                  </span>
                </p>
                <span
                  className={`${pill} v2-status-${item.status === 'confirmed' ? 'run' : item.status === 'suggested' ? 'warn' : 'dim'}`}
                >
                  {item.category === 'character' ? '인물' : '지명'} ·{' '}
                  {item.status === 'confirmed'
                    ? '확정'
                    : item.status === 'suggested'
                      ? '제안'
                      : '반려'}
                </span>
              </div>
              {item.reading || item.notes ? (
                <p className="mt-1 text-sm text-[var(--ink-2)] [overflow-wrap:anywhere]">
                  {[item.reading, item.notes].filter(Boolean).join(' · ')}
                </p>
              ) : null}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {item.status === 'suggested' ? (
                <>
                  <button
                    type="button"
                    className="v2-btn-jade !text-[var(--ink)] hover:!text-[var(--jade-contrast)]"
                    disabled={disabled}
                    aria-label={`${item.termKo} 확정`}
                    onClick={() =>
                      mutation.mutate({ type: 'review', id: item.id, status: 'confirmed' })
                    }
                  >
                    확정
                  </button>
                  <button
                    type="button"
                    className="v2-btn-soft"
                    disabled={disabled}
                    aria-label={`${item.termKo} 반려`}
                    onClick={() =>
                      mutation.mutate({ type: 'review', id: item.id, status: 'rejected' })
                    }
                  >
                    반려
                  </button>
                </>
              ) : item.status === 'rejected' ? (
                <button
                  type="button"
                  className="v2-btn-jade !text-[var(--ink)] hover:!text-[var(--jade-contrast)]"
                  disabled={disabled}
                  aria-label={`${item.termKo} 복원`}
                  onClick={() =>
                    mutation.mutate({
                      type: 'review',
                      id: item.id,
                      status: 'confirmed',
                      restoring: true,
                    })
                  }
                >
                  복원
                </button>
              ) : (
                <button
                  type="button"
                  className="v2-btn-soft"
                  disabled={disabled}
                  aria-label={`${item.termKo} 편집`}
                  onClick={() => {
                    mutation.reset();
                    setEditing(item);
                  }}
                >
                  편집
                </button>
              )}
              <button
                type="button"
                className="v2-btn-soft"
                disabled={disabled}
                aria-label={`${item.termKo} 삭제`}
                onClick={() => mutation.mutate({ type: 'delete', id: item.id })}
              >
                삭제
              </button>
            </div>
          </li>
        ))}
      </ul>
      {sortedGlossary.length > limit ? (
        <button type="button" className="v2-btn-soft" onClick={() => setLimit(limit + 60)}>
          용어 더 보기
        </button>
      ) : null}
      {editing ? (
        <NameEditor
          key={editing.id}
          item={editing}
          online={online}
          pending={mutation.isPending}
          error={errorMessage}
          close={() => {
            mutation.reset();
            setEditing(null);
          }}
          save={(patch) => mutation.mutate({ type: 'edit', id: editing.id, patch })}
        />
      ) : null}
    </section>
  );
}

function NameEditor({
  item,
  online,
  pending,
  error,
  close,
  save,
}: {
  item: V2GlossaryItem;
  online: boolean;
  pending: boolean;
  error?: string;
  close: () => void;
  save: (patch: NamePatch) => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const [termKo, setTermKo] = useState(item.termKo);
  const [reading, setReading] = useState(item.reading ?? '');
  const [notes, setNotes] = useState(item.notes ?? '');
  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);

  const changes: NamePatch = {};
  if (termKo.trim() !== item.termKo) changes.termKo = termKo.trim();
  if (reading.trim() !== (item.reading ?? '')) changes.reading = reading.trim();
  if (notes.trim() !== (item.notes ?? '')) changes.notes = notes.trim();
  const canSave =
    online &&
    !pending &&
    termKo.trim() !== '' &&
    (changes.notes?.length ?? 0) <= MAX_GLOSSARY_ENTRY_NOTES_CHARS &&
    Object.keys(changes).length > 0;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="v2-name-editor-title"
      className="v2-glass-strong fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[min(27rem,calc(100%-2rem))] overflow-auto rounded-[16px] p-5 text-[var(--ink)] backdrop:bg-black/55"
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) close();
      }}
    >
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) save(changes);
        }}
      >
        <header className="border-b border-[var(--rule)] pb-3">
          <h2 id="v2-name-editor-title" className={heading}>
            이름 편집
          </h2>
          <p lang="ja" className="mt-1 text-sm text-[var(--ink-2)] [overflow-wrap:anywhere]">
            {item.termJa}
          </p>
        </header>
        <label className="grid gap-1 text-sm font-semibold">
          한국어 표기
          <input
            autoFocus
            required
            maxLength={500}
            className={field}
            readOnly={pending}
            value={termKo}
            onChange={(event) => setTermKo(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          독음
          <input
            maxLength={500}
            className={field}
            readOnly={pending}
            value={reading}
            onChange={(event) => setReading(event.target.value)}
          />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          항목 메모
          <textarea
            maxLength={MAX_GLOSSARY_ENTRY_NOTES_CHARS}
            className={`${field} resize-y`}
            rows={2}
            readOnly={pending}
            value={notes}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
        {error ? (
          <p role="alert" className="rounded-lg bg-[var(--shu-soft)] p-2.5 text-sm">
            {error}
          </p>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="v2-btn-soft" disabled={pending} onClick={close}>
            취소
          </button>
          <button type="submit" className="v2-btn-primary" disabled={!canSave}>
            {pending ? '저장 중…' : '저장'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
