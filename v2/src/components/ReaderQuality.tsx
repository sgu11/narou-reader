import { lazy, Suspense, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowUp, ChevronRight, Pencil, ScanSearch, TriangleAlert } from 'lucide-react';
import {
  readerLineKey,
  readerSections,
  warningLines,
  type ReaderLine,
} from '../../../src/modules/reader/domain/warning-lines';
import { hasMatchingLineStructure } from '../../../src/modules/translation/domain/line-structure';
import { ApiError, apiFetch } from '@v2/lib/api';
import { useOnline } from '@v2/lib/offline-db';
import {
  qualityQueryKey,
  qualitySectionLabels,
  qualitySeverityLabels,
  qualitySeverityTones,
  qualityWarningLabel,
  type QualitySection,
} from '@v2/lib/translation-quality';
import type { V2ReaderEpisodeResponse } from '@v2/types/api';

interface ReaderQualityProps {
  data: V2ReaderEpisodeResponse;
  profileId: string;
  fromOffline: boolean;
  changingEdition: boolean;
}

type LineRepairInput = ReaderLine & { editionId: string; before: string; after: string };

const panelId = 'reader-translation-quality';
const ReaderEditionComparison = lazy(() =>
  import('@v2/components/ReaderEditionComparison').then((module) => ({
    default: module.ReaderEditionComparison,
  }))
);
const ReaderSemanticReview = lazy(() =>
  import('@v2/components/ReaderSemanticReview').then((module) => ({
    default: module.ReaderSemanticReview,
  }))
);

function useOpenPublishedEdition(data: V2ReaderEpisodeResponse, profileId: string) {
  const { section, line } = useSearch({ from: '/reader/$episodeId' });
  const navigate = useNavigate();
  const client = useQueryClient();
  const active = useRef(false);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  return async (editionId: string) => {
    await client.invalidateQueries({
      queryKey: ['v2', 'reader-episode', profileId, data.episode.id],
      refetchType: 'none',
    });
    if (active.current)
      await navigate({
        to: '/reader/$episodeId',
        params: { episodeId: data.episode.id },
        search: { primary: editionId, review: 'quality', section, line },
        replace: true,
        resetScroll: false,
      });
    void client.invalidateQueries({ queryKey: qualityQueryKey(profileId, data.novel.id) });
    void client.invalidateQueries({
      queryKey: ['v2', 'novel-detail', profileId, data.novel.id],
    });
  };
}

function lineLabel({ section, line }: ReaderLine) {
  return `${qualitySectionLabels[section]} ${line}줄`;
}

function sectionTexts({ episode, translation }: V2ReaderEpisodeResponse, section: QualitySection) {
  if (section === 'preface') return { ja: episode.prefaceJa, ko: translation?.translatedPreface };
  if (section === 'afterword')
    return { ja: episode.afterwordJa, ko: translation?.translatedAfterword };
  return { ja: episode.sourceTextJa, ko: translation?.translatedText };
}

function textLine(text: string | null | undefined, line: number) {
  return text?.split(/\r\n|\r|\n/u)[line - 1] ?? '';
}

function scrollToLine({ section, line }: ReaderLine) {
  const element = document.getElementById(`reader-line-${section}-${line}`);
  if (!element) return;
  element.scrollIntoView({ block: 'start' });
  element.focus({ preventScroll: true });
}

export function ReaderQuality({
  data,
  profileId,
  fromOffline,
  changingEdition,
}: ReaderQualityProps) {
  const { episode, novel, translation } = data;
  const { primary, review, section, line } = useSearch({ from: '/reader/$episodeId' });
  const navigate = useNavigate();
  const openPublishedEdition = useOpenPublishedEdition(data, profileId);
  const warnings = translation?.qualityWarnings ?? [];
  const isReview = review === 'quality';
  const sourceLines = useMemo(
    () =>
      isReview
        ? {
            body: episode.sourceTextJa?.split(/\r\n|\r|\n/u),
            preface: episode.prefaceJa?.split(/\r\n|\r|\n/u),
            afterword: episode.afterwordJa?.split(/\r\n|\r|\n/u),
          }
        : null,
    [episode.afterwordJa, episode.prefaceJa, episode.sourceTextJa, isReview]
  );
  function canReadLine({ section: area, line: number }: ReaderLine) {
    return Boolean(sourceLines?.[area]?.[number - 1]?.trim());
  }
  const renderedLine = section && line ? { section, line } : null;
  const hasRenderedLine = renderedLine !== null && canReadLine(renderedLine);
  const [manualSection, setManualSection] = useState<QualitySection>('body');
  const [manualLine, setManualLine] = useState('');
  const [lineError, setLineError] = useState(false);
  const [appliedAuditLines, setAppliedAuditLines] = useState(0);

  useEffect(() => {
    if (isReview && section && line && hasRenderedLine && !changingEdition)
      scrollToLine({ section, line });
  }, [changingEdition, episode.id, hasRenderedLine, isReview, line, section]);

  if (!isReview) {
    if (translation?.status !== 'available') return null;
    return (
      <Link
        to="/reader/$episodeId"
        params={{ episodeId: episode.id }}
        search={{ primary, review: 'quality' }}
        resetScroll={false}
        className="v2-btn-soft"
      >
        <ScanSearch aria-hidden="true" size={15} />
        {warnings.length ? `품질 경고 · ${warnings.length}건` : '번역 품질'}
      </Link>
    );
  }

  function goToLine(position: ReaderLine) {
    setLineError(false);
    if (position.section === section && position.line === line) {
      scrollToLine(position);
      return;
    }
    void navigate({
      to: '/reader/$episodeId',
      params: { episodeId: episode.id },
      search: { primary, review: 'quality', ...position },
      resetScroll: false,
    });
  }

  function findLine(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const number = Number(manualLine);
    const target = { section: manualSection, line: number };
    if (!Number.isSafeInteger(number) || number < 1 || !canReadLine(target)) {
      setLineError(true);
      return;
    }
    goToLine(target);
  }

  const canReviewMeaning =
    translation?.status === 'available' &&
    (!primary || translation.id === primary.toLowerCase()) &&
    translation.canRepairLines &&
    translation.isCanonical &&
    !!translation.translatedText?.trim() &&
    !!episode.sourceTextJa?.trim() &&
    hasMatchingLineStructure(episode.sourceTextJa, translation.translatedText);

  return (
    <section
      id={panelId}
      tabIndex={-1}
      aria-labelledby={panelId + '-heading'}
      className="v2-surface mb-5 min-w-0 scroll-mt-24 space-y-3 px-4 py-3 text-start sm:p-4"
    >
      <div className="flex flex-wrap items-center gap-2">
        <h2
          id={panelId + '-heading'}
          className="flex grow basis-full items-center gap-2 font-[family-name:var(--font-serif)] text-lg font-bold sm:basis-auto"
        >
          {warnings.length ? (
            <TriangleAlert size={17} aria-hidden="true" className="shrink-0 text-[var(--shu)]" />
          ) : (
            <ScanSearch size={17} aria-hidden="true" className="shrink-0 text-[var(--jade)]" />
          )}
          번역 품질
        </h2>
        {data.translations.length > 1 && !changingEdition && !fromOffline ? (
          <Suspense fallback={null}>
            <ReaderEditionComparison data={data} profileId={profileId} />
          </Suspense>
        ) : null}
        {canReviewMeaning && translation && !changingEdition && !fromOffline ? (
          <Suspense fallback={null}>
            <ReaderSemanticReview
              key={translation.id}
              episodeId={episode.id}
              editionId={translation.id}
              profileId={profileId}
              onJump={(lineNumber) => goToLine({ section: 'body', line: lineNumber })}
              onApplied={(editionId, count) => {
                setAppliedAuditLines(count);
                void openPublishedEdition(editionId);
              }}
            />
          </Suspense>
        ) : null}
        <Link
          to="/novels/$novelId"
          params={{ novelId: novel.id }}
          search={{ tab: 'translation' }}
          hash="translation-quality"
          className="v2-btn-soft"
        >
          작품 경고 목록
        </Link>
        <Link
          to="/reader/$episodeId"
          params={{ episodeId: episode.id }}
          search={{ primary }}
          resetScroll={false}
          className="v2-btn-soft"
        >
          검토 닫기
        </Link>
      </div>
      {appliedAuditLines ? (
        <p role="status" className="rounded-lg bg-[var(--jade-soft)] px-3 py-2 text-sm">
          검수 제안 {appliedAuditLines}줄을 새 판본에 반영했습니다.
        </p>
      ) : null}
      {fromOffline ? (
        <p className="text-sm text-[var(--ink-2)]">기기에 저장된 판본입니다.</p>
      ) : null}
      {warnings.length ? (
        <ul className="divide-y divide-[var(--rule)] border-y border-[var(--rule)]">
          {warnings.map(({ code, message, severity }, index) => {
            const positions = warningLines(message).filter(canReadLine);
            return (
              <li key={`${code}:${index}`} className="space-y-1.5 py-2">
                <h3 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                  {qualityWarningLabel(code)}
                  <span className={`v2-status-pill ${qualitySeverityTones[severity]}`}>
                    {qualitySeverityLabels[severity]}
                  </span>
                </h3>
                <p className="text-xs leading-relaxed text-[var(--ink-2)] [overflow-wrap:anywhere]">
                  {message}
                </p>
                {positions.length ? (
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    {positions.map((position) => (
                      <button
                        type="button"
                        key={readerLineKey(position)}
                        className="inline-flex min-h-9 items-center gap-1 rounded-sm px-1 text-sm font-semibold text-[var(--ink)] hover:underline"
                        onClick={() => goToLine(position)}
                      >
                        {lineLabel(position)}
                        <ChevronRight size={14} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : !changingEdition ? (
        <p className="text-sm text-[var(--ink-2)]">
          {translation?.status === 'available'
            ? '이 판본에 품질 경고가 없습니다.'
            : '검토할 번역판이 없습니다.'}
        </p>
      ) : null}
      {renderedLine && !hasRenderedLine && !changingEdition ? (
        <p className="v2-error" role="status">
          지정한 줄에 대응하는 원문이 없습니다.
        </p>
      ) : null}
      {translation?.status === 'available' ? (
        <form
          onSubmit={findLine}
          className="flex flex-wrap items-end gap-2"
          aria-label="대응 줄 찾아가기"
          onChange={() => setLineError(false)}
        >
          <label className="grid gap-1 text-xs font-semibold">
            구간
            <select
              className="sort-sel"
              value={manualSection}
              onChange={(event) => setManualSection(event.target.value as QualitySection)}
            >
              {readerSections
                .filter((value) => sectionTexts(data, value).ja?.trim())
                .map((value) => (
                  <option value={value} key={value}>
                    {qualitySectionLabels[value]}
                  </option>
                ))}
            </select>
          </label>
          <label className="grid gap-1 text-xs font-semibold">
            원문 줄 번호
            <input
              type="number"
              min={1}
              step={1}
              inputMode="numeric"
              className="sort-sel tnum max-w-28"
              value={manualLine}
              onChange={(event) => setManualLine(event.target.value)}
              aria-invalid={lineError || undefined}
              required
            />
          </label>
          <button type="submit" className="v2-btn-soft">
            줄로 이동
          </button>
          {lineError ? (
            <p className="w-full text-xs text-[var(--shu)]" role="alert">
              구간과 줄 번호를 확인해 주세요.
            </p>
          ) : null}
        </form>
      ) : null}
    </section>
  );
}

const lineErrors: Record<string, string> = {
  active_translation: '진행 중인 번역이 끝나면 다시 시도해 주세요.',
  stale_edition: '다른 작업에서 판본이 바뀌었습니다. 최신 번역판을 열어 주세요.',
  stale_line: '다른 작업에서 이 줄이 바뀌었습니다. 최신 번역판을 열어 주세요.',
  invalid_input: '한 줄만 입력해 주세요.',
  invalid_replacement: '확인된 인용은 유지하고 새 일본어 조각 없이 수정해 주세요.',
  unaligned: '원문과 번역의 줄 배치가 달라 수정할 수 없습니다.',
};

export function ReaderQualityLine({
  data,
  profileId,
  fromOffline,
  changingEdition,
}: ReaderQualityProps) {
  const { episode, translation } = data;
  const { primary, section, line } = useSearch({ from: '/reader/$episodeId' });
  const navigate = useNavigate();
  const client = useQueryClient();
  const openPublishedEdition = useOpenPublishedEdition(data, profileId);
  const online = useOnline();
  const [editing, setEditing] = useState(false);
  const repair = useMutation({
    mutationFn: (input: LineRepairInput) =>
      apiFetch<{ editionId: string }>(`/api/translations/episodes/${episode.id}/line-repair`, {
        method: 'POST',
        body: JSON.stringify(input),
      }),
    onSuccess: async (result) => {
      setEditing(false);
      await openPublishedEdition(result.editionId);
    },
  });

  if (!section || !line) return null;
  const position = { section, line };
  const texts = sectionTexts(data, section);
  const source = textLine(texts.ja, line);
  const before = textLine(texts.ko, line);
  const aligned = !!texts.ja && !!texts.ko && hasMatchingLineStructure(texts.ja, texts.ko);
  const missingEdition = !!primary && translation?.id !== primary.toLowerCase();
  const unavailable =
    !online || fromOffline
      ? '온라인에서 편집할 수 있습니다.'
      : changingEdition
        ? '번역판을 불러오는 중입니다.'
        : missingEdition
          ? '요청한 판본을 열 수 없습니다.'
          : translation?.canRepairLines !== true || !source.trim() || !before.trim() || !aligned
            ? '현재 원문과 줄이 일치하는 대표 번역판의 줄을 수정할 수 있습니다.'
            : null;
  const errorCode = repair.error instanceof ApiError ? repair.error.message : '';
  const stale = errorCode === 'stale_edition' || errorCode === 'stale_line';

  async function showLatest() {
    setEditing(false);
    repair.reset();
    await client.invalidateQueries({
      queryKey: ['v2', 'reader-episode', profileId, episode.id],
      refetchType: primary ? 'none' : 'active',
    });
    if (primary)
      void navigate({
        to: '/reader/$episodeId',
        params: { episodeId: episode.id },
        search: { review: 'quality', ...position },
        resetScroll: false,
        replace: true,
      });
  }

  return (
    <section
      aria-label={lineLabel(position) + ' 교정'}
      className="v2-surface min-w-0 space-y-3 border-s-[3px] border-s-[var(--jade)] px-4 py-3 text-start sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold">{lineLabel(position)} · 원문과 번역</h3>
        <a className="v2-btn-soft" href={`#${panelId}`}>
          <ArrowUp size={14} aria-hidden="true" />
          경고로 돌아가기
        </a>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <div className="min-w-0 rounded-lg bg-[var(--bg-subtle)] p-3">
          <p className="text-xs font-semibold text-[var(--ink-2)]">일본어 원문</p>
          <p
            lang="ja"
            className="mt-1 whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]"
          >
            {source}
          </p>
        </div>
        <div className="min-w-0 rounded-lg bg-[var(--bg-subtle)] p-3">
          <p className="text-xs font-semibold text-[var(--ink-2)]">한국어 번역</p>
          <p
            lang="ko"
            className="mt-1 whitespace-pre-wrap text-sm leading-relaxed [overflow-wrap:anywhere]"
          >
            {aligned ? before : '줄 단위로 대조할 수 없는 판본입니다.'}
          </p>
        </div>
      </div>
      {editing && translation && !unavailable ? (
        <LineDraft
          key={`${translation.id}:${section}:${line}`}
          before={before}
          saving={repair.isPending}
          blocked={stale}
          onCancel={() => {
            repair.reset();
            setEditing(false);
          }}
          onSave={(after) =>
            repair.mutate({ editionId: translation.id, ...position, before, after })
          }
        />
      ) : unavailable ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-[var(--ink-2)]">{unavailable}</p>
          {missingEdition && online && !fromOffline && !changingEdition ? (
            <button type="button" className="v2-btn-soft" onClick={() => void showLatest()}>
              최신 번역판 열기
            </button>
          ) : null}
        </div>
      ) : (
        <button type="button" className="v2-btn-soft" onClick={() => setEditing(true)}>
          <Pencil size={14} aria-hidden="true" />이 줄 수정
        </button>
      )}
      {repair.error ? (
        <div className="v2-error flex flex-wrap items-center gap-2" role="alert">
          <p>
            {Object.hasOwn(lineErrors, errorCode)
              ? lineErrors[errorCode]
              : '줄 수정 내용을 저장하지 못했습니다.'}
          </p>
          {stale ? (
            <button type="button" className="v2-btn-soft" onClick={() => void showLatest()}>
              최신 번역판 열기
            </button>
          ) : null}
        </div>
      ) : null}
      {repair.isSuccess ? (
        <p className="text-sm text-[var(--ink-2)]" role="status">
          수정한 줄을 새 판본에 저장했습니다.
        </p>
      ) : null}
    </section>
  );
}

function LineDraft({
  before,
  saving,
  blocked,
  onCancel,
  onSave,
}: {
  before: string;
  saving: boolean;
  blocked: boolean;
  onCancel: () => void;
  onSave: (after: string) => void;
}) {
  const [after, setAfter] = useState(before);
  const input = useRef<HTMLTextAreaElement>(null);
  const hasLineBreak = /[\r\n\u0000\u2028\u2029]/u.test(after);
  const valid = !!after.trim() && after !== before && !hasLineBreak;

  useEffect(() => input.current?.focus({ preventScroll: true }), []);

  return (
    <form
      className="space-y-2"
      aria-busy={saving}
      onSubmit={(event) => {
        event.preventDefault();
        if (valid && !saving && !blocked) onSave(after);
      }}
    >
      <label className="grid gap-1 text-sm font-semibold">
        한국어 번역 줄
        <textarea
          ref={input}
          lang="ko"
          rows={2}
          className="w-full resize-y rounded-lg border border-[var(--rule-strong)] bg-[var(--bg)] px-3 py-2 text-sm font-normal"
          value={after}
          aria-invalid={hasLineBreak || undefined}
          readOnly={saving}
          onChange={(event) => setAfter(event.target.value)}
        />
      </label>
      {hasLineBreak ? (
        <p role="alert" className="text-xs text-[var(--shu)]">
          한 줄만 입력해 주세요.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <button type="submit" className="v2-btn-primary" disabled={saving || blocked || !valid}>
          {saving ? '저장 중…' : '수정한 줄 저장'}
        </button>
        <button type="button" className="v2-btn-soft" onClick={onCancel} disabled={saving}>
          수정 취소
        </button>
      </div>
    </form>
  );
}
