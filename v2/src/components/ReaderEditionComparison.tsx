import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, X } from 'lucide-react';
import {
  hasMatchingLineStructure,
  normalizeNewlines,
} from '../../../src/modules/translation/domain/line-structure';
import { readerEpisodeOptions, useOnline } from '@v2/lib/offline-db';
import type { V2ReaderEpisodeResponse } from '@v2/types/api';

const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
});

function editionLabel({
  modelName,
  completedAt,
  isCanonical,
}: V2ReaderEpisodeResponse['translations'][number]) {
  const date = completedAt ? new Date(completedAt) : null;
  return [
    modelName,
    date && Number.isFinite(date.getTime()) ? dateFormat.format(date) : null,
    isCanonical ? '대표' : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

export function ReaderEditionComparison({
  data,
  profileId,
}: {
  data: V2ReaderEpisodeResponse;
  profileId: string;
}) {
  const online = useOnline();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const { translation } = data;
  const alternatives = data.translations.filter(({ id }) => id !== translation?.id);
  if (translation?.status !== 'available' || !alternatives.length || !online) return null;

  return (
    <>
      <button type="button" ref={trigger} className="v2-btn-soft" onClick={() => setOpen(true)}>
        <ArrowLeftRight size={15} aria-hidden="true" />
        판본 비교
      </button>
      {open ? (
        <EditionDialog
          key={translation.id}
          data={data}
          profileId={profileId}
          primary={translation}
          alternatives={alternatives}
          close={() => {
            setOpen(false);
            trigger.current?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </>
  );
}

function EditionDialog({
  data,
  profileId,
  primary,
  alternatives,
  close,
}: {
  data: V2ReaderEpisodeResponse;
  profileId: string;
  primary: NonNullable<V2ReaderEpisodeResponse['translation']>;
  alternatives: V2ReaderEpisodeResponse['translations'];
  close: () => void;
}) {
  const [selected, setSelected] = useState(alternatives[0].id);
  const dialog = useRef<HTMLDialogElement>(null);
  const baseline = data.translations.find(({ id }) => id === primary.id);
  const other = alternatives.find(({ id }) => id === selected);
  const episodeId = data.episode.id;
  const comparison = useQuery({
    ...readerEpisodeOptions(profileId, episodeId, selected),
    enabled: Boolean(other),
  });
  const candidate = comparison.data?.translation;
  const exact = candidate?.id === selected && candidate?.status === 'available' ? candidate : null;

  useEffect(() => dialog.current?.showModal(), []);

  return (
    <dialog
      ref={dialog}
      aria-labelledby="edition-compare-title"
      onClose={close}
      className="v2-glass-strong fixed inset-0 m-auto max-h-[calc(100dvh-1.5rem)] w-[min(58rem,calc(100%-1.5rem))] max-w-none overflow-hidden rounded-2xl border border-[var(--rule-strong)] p-0 text-[var(--ink)] backdrop:bg-black/55"
    >
      <div className="flex max-h-[calc(100dvh-1.5rem)] flex-col">
        <header className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b border-[var(--rule)] px-4 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(10rem,24rem)_auto] sm:px-5">
          <h2
            id="edition-compare-title"
            className="font-[family-name:var(--font-serif)] text-lg font-bold"
          >
            번역 판본 비교
          </h2>
          <label className="col-span-2 row-start-2 grid min-w-0 gap-1 text-xs font-semibold sm:col-span-1 sm:col-start-2 sm:row-start-1">
            비교할 판본
            <select
              className="sort-sel max-w-full sm:max-w-96"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {alternatives.map((edition) => (
                <option key={edition.id} value={edition.id}>
                  {editionLabel(edition)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            autoFocus
            aria-label="판본 비교 닫기"
            onClick={() => dialog.current?.close()}
            className="col-start-2 row-start-1 grid size-11 place-items-center rounded-full border border-[var(--rule)] hover:border-[var(--ink)] sm:col-start-3"
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-4 sm:p-5">
          {comparison.isPending && other ? (
            <p role="status" className="text-sm text-[var(--ink-2)]">
              비교 판본을 불러오는 중…
            </p>
          ) : comparison.error ? (
            <div className="flex flex-wrap items-center gap-2 text-sm" role="alert">
              비교 판본을 불러오지 못했습니다.
              <button
                type="button"
                className="v2-btn-soft"
                onClick={() => void comparison.refetch()}
              >
                다시 불러오기
              </button>
            </div>
          ) : exact && other ? (
            <EditionCompareBody
              primary={primary}
              other={exact}
              primaryLabel={baseline ? editionLabel(baseline) : (primary.modelName ?? '기준 판본')}
              otherLabel={editionLabel(other)}
              key={exact.id}
            />
          ) : (
            <p role="status" className="text-sm text-[var(--ink-2)]">
              선택한 비교 판본을 열 수 없습니다.
            </p>
          )}
        </div>
      </div>
    </dialog>
  );
}

type Edition = NonNullable<V2ReaderEpisodeResponse['translation']>;
const sectionNames = [
  ['머리말', 'translatedPreface'],
  ['본문', 'translatedText'],
  ['후기', 'translatedAfterword'],
] as const;

function EditionCompareBody({
  primary,
  other,
  primaryLabel,
  otherLabel,
}: {
  primary: Edition;
  other: Edition;
  primaryLabel: string;
  otherLabel: string;
}) {
  const [differencesOnly, setDifferencesOnly] = useState(false);
  const sections = sectionNames.flatMap(([label, field]) => {
    const left = primary[field] ?? '';
    const right = other[field] ?? '';
    if (!left.trim() && !right.trim()) return [];
    return [{ label, left, right, aligned: hasMatchingLineStructure(left, right) }];
  });
  const aligned = sections.every((section) => section.aligned);

  return (
    <div className="space-y-4">
      <dl className="grid gap-2 text-xs sm:grid-cols-2">
        {(
          [
            ['기준 판본', primaryLabel],
            ['비교 판본', otherLabel],
          ] as const
        ).map(([label, edition]) => (
          <div key={label} className="min-w-0 rounded-lg bg-[var(--bg-subtle)] px-3 py-2">
            <dt className="font-semibold text-[var(--ink-2)]">{label}</dt>
            <dd className="mt-1 [overflow-wrap:anywhere]">{edition}</dd>
          </div>
        ))}
      </dl>
      {aligned ? (
        <label className="inline-flex min-h-10 items-center gap-2 text-sm font-semibold">
          <input
            type="checkbox"
            className="size-4 accent-[var(--ink)]"
            checked={differencesOnly}
            onChange={(event) => setDifferencesOnly(event.target.checked)}
          />
          다른 줄만 보기
        </label>
      ) : (
        <p className="rounded-lg bg-[var(--jade-soft)] px-3 py-2 text-sm">
          일부 구간의 줄 배치가 다릅니다. 해당 구간은 판본별 본문으로 표시합니다.
        </p>
      )}
      {sections.map(({ label, left, right, aligned: paired }) => (
        <section key={label} aria-label={label} className="space-y-2">
          <h3 className="text-sm font-bold">{label}</h3>
          {paired ? (
            <PairedLines left={left} right={right} differencesOnly={differencesOnly} />
          ) : (
            <div className="grid min-w-0 gap-2 sm:grid-cols-2">
              <EditionText caption="기준 판본" text={left} />
              <EditionText caption="비교 판본" text={right} />
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

function PairedLines({
  left,
  right,
  differencesOnly,
}: {
  left: string;
  right: string;
  differencesOnly: boolean;
}) {
  const secondary = normalizeNewlines(right).split('\n');
  const lines = normalizeNewlines(left)
    .split('\n')
    .flatMap((text, index) => {
      if (!text.trim()) return [];
      if (differencesOnly && text === secondary[index]) return [];
      return [{ line: index + 1, primary: text, other: secondary[index] }];
    });
  if (!lines.length) return <p className="text-sm text-[var(--ink-2)]">다른 줄이 없습니다.</p>;

  return (
    <ol className="divide-y divide-[var(--rule)] border-y border-[var(--rule)]">
      {lines.map(({ line, primary, other }) => (
        <li key={line} className="grid min-w-0 gap-2 py-2 sm:grid-cols-2">
          <p className="tnum text-xs font-semibold text-[var(--ink-2)] sm:col-span-2">{line}줄</p>
          <EditionText caption="기준" text={primary} />
          <EditionText caption="비교" text={other} changed={primary !== other} />
        </li>
      ))}
    </ol>
  );
}

function EditionText({
  caption,
  text,
  changed = false,
}: {
  caption: string;
  text: string;
  changed?: boolean;
}) {
  return (
    <div
      className={`min-w-0 rounded-lg px-3 py-2 ${changed ? 'bg-[var(--jade-soft)]' : 'bg-[var(--bg-subtle)]'}`}
    >
      <p className="text-xs font-semibold text-[var(--ink-2)]">{caption}</p>
      <p
        className="mt-1 whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]"
        lang="ko"
      >
        {text.trim() ? text : '이 판본에 해당 구간이 없습니다.'}
      </p>
    </div>
  );
}
