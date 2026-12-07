'use client';

import { Fragment, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from '@/lib/i18n/client';
import type { LineRepairResult, ReaderPayload, ReaderSection } from '@/modules/reader/api/schemas';
import { getKoreanEmphasis } from '@/modules/reader/domain/korean-emphasis';
import { buildParaPairs } from '@/modules/reader/domain/paragraph-alignment';
import {
  readerLineKey,
  warningLines,
  type ReaderLine,
} from '@/modules/reader/domain/warning-lines';
import { hasMatchingLineStructure } from '@/modules/translation/domain/line-structure';
import { useReaderMode } from './reader-mode';
import { getVisibleReaderText, readerTextId } from './reader-paragraphs';
import { ReaderQualityBanner } from './reader-quality-banner';
import { ReaderLineEditor } from './reader-line-editor';

const divider = 'my-7 border-border/50';
const noteCard =
  'reader-note rounded-lg border-l-2 border-border-strong bg-surface/65 px-4 py-3 text-[0.875em] leading-relaxed text-secondary';

type SourceEmphasis = ReaderPayload['episode']['sourceEmphasisJa'];
type LegacySourceDotCounts = ReaderPayload['episode']['legacySourceDotCounts'];
type EmphasisRange = { start: number; end: number; skipTo?: number };
type LineEmphasis = (line: string, index: number) => EmphasisRange[] | undefined;
type LineActions = (index: number) => { trigger?: ReactNode; panel?: ReactNode } | undefined;
type LineStyle = (
  section: ReaderSection,
  index: number
) => {
  'data-reader-line': string;
  'data-warning-line'?: number;
  'data-warning-highlight'?: string;
  className?: string;
};
type SectionActions = Partial<Record<ReaderSection, LineActions>>;
const noWarnings: NonNullable<NonNullable<ReaderPayload['translation']>['qualityWarnings']> = [];
const actionClass =
  'ml-2 inline-flex min-h-7 items-center rounded-full border border-border px-2 align-middle font-sans text-[11px] leading-none text-secondary hover:border-accent hover:text-accent focus-visible:outline-2 focus-visible:outline-accent';
const warningAccent =
  'relative before:pointer-events-none before:absolute before:inset-y-0 before:-left-2 before:w-0.5 before:rounded-full';
const originalLineStyle: LineStyle = (section, index) => ({
  'data-reader-line': readerLineKey({ section, line: index + 1 }),
});

function renderLine(line: string, ranges?: EmphasisRange[]) {
  if (!ranges?.length) return line;

  const parts: ReactNode[] = [];
  let cursor = 0;
  for (const { start, end, skipTo = end } of ranges) {
    if (start < cursor || end <= start || skipTo < end || skipTo > line.length) return line;
    parts.push(line.slice(cursor, start));
    parts.push(
      <span className="reader-emphasis" key={start}>
        {line.slice(start, end)}
      </span>
    );
    cursor = skipTo;
  }
  parts.push(line.slice(cursor));
  return parts;
}

function Paragraphs({
  lines,
  section,
  emphasisAt,
  lineStyle,
  actions,
}: {
  lines: string[];
  section: ReaderSection;
  emphasisAt?: LineEmphasis;
  lineStyle: LineStyle;
  actions?: LineActions;
}) {
  const nodes: ReactNode[] = [];
  let sawContent = false;
  let pendingBreakIndex: number | null = null;

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) {
      if (sawContent && pendingBreakIndex === null) {
        pendingBreakIndex = index;
      }
      continue;
    }

    if (pendingBreakIndex !== null) {
      nodes.push(
        <div key={`break-${pendingBreakIndex}`} aria-hidden="true" className="reader-break" />
      );
      pendingBreakIndex = null;
    }

    sawContent = true;
    const action = actions?.(index);
    nodes.push(
      <Fragment key={index}>
        <p
          data-reader-paragraph={section === 'body' ? `p-${index}` : undefined}
          {...lineStyle(section, index)}
        >
          {renderLine(line, emphasisAt?.(line, index))}
          {action?.trigger}
        </p>
        {action?.panel}
      </Fragment>
    );
  }

  return nodes;
}

function SingleLanguageText({
  paragraphs,
  preface,
  afterword,
  emphasisAt,
  lineStyle,
  actions,
}: {
  paragraphs: string[];
  preface: string[];
  afterword: string[];
  emphasisAt?: LineEmphasis;
  lineStyle: LineStyle;
  actions?: SectionActions;
}) {
  return (
    <>
      {preface.length > 0 && (
        <>
          <div data-section="preface" className={noteCard}>
            <Paragraphs
              lines={preface}
              section="preface"
              lineStyle={lineStyle}
              actions={actions?.preface}
            />
          </div>
          <hr className={divider} />
        </>
      )}
      <Paragraphs
        lines={paragraphs}
        section="body"
        lineStyle={lineStyle}
        emphasisAt={emphasisAt}
        actions={actions?.body}
      />
      {afterword.length > 0 && (
        <>
          <hr className={divider} />
          <div data-section="afterword" className={noteCard}>
            <Paragraphs
              lines={afterword}
              section="afterword"
              lineStyle={lineStyle}
              actions={actions?.afterword}
            />
          </div>
        </>
      )}
    </>
  );
}

function PairRows({
  rows,
  section,
  sourceEmphasis,
  koreanEmphasisAt,
  lineStyle,
  actions,
}: {
  rows: ReturnType<typeof buildParaPairs>['rows'];
  section: ReaderSection;
  sourceEmphasis?: SourceEmphasis;
  koreanEmphasisAt?: LineEmphasis;
  lineStyle: LineStyle;
  actions?: LineActions;
}) {
  return rows.map((row, index) => {
    if (row.kind === 'spacer') return <div className="h-4" key={index} />;
    const ja = row.ja ? row.ja.split('\n') : [];
    const ko = row.ko ? row.ko.split('\n') : [];
    const sourceIndex = Number(row.idx.slice(2));
    const action = actions?.(row.koLineIndexes[0]);
    return (
      <div
        className="para-pair group"
        data-reader-paragraph={section === 'body' ? row.idx : undefined}
        key={row.idx}
      >
        {ja.map((line, lineIndex) => (
          <p key={`ja-${lineIndex}`} lang="ja" className="para-ja">
            {renderLine(line, sourceEmphasis?.[sourceIndex + lineIndex])}
            {lineIndex === ja.length - 1 && action?.trigger}
          </p>
        ))}
        {action?.panel}
        {ko.map((line, lineIndex) => {
          const koIndex = row.koLineIndexes[lineIndex];
          const { className, ...attributes } = lineStyle(section, koIndex);
          return (
            <p
              key={`ko-${lineIndex}`}
              lang="ko"
              className={`para-ko ${className ?? ''}`}
              {...attributes}
            >
              {renderLine(line, koreanEmphasisAt?.(line, koIndex))}
            </p>
          );
        })}
      </div>
    );
  });
}

function pairLines(source: string[], translated: string) {
  return buildParaPairs(
    source.map((text, index) => ({ text, idx: `p-${index}` })),
    translated
  );
}

export function ReaderText({
  episodeId,
  paragraphs,
  preface,
  afterword,
  sourceEmphasis,
  legacySourceDotCounts,
  reviewMode = false,
}: {
  episodeId: string;
  paragraphs: string[];
  preface: string[];
  afterword: string[];
  sourceEmphasis?: SourceEmphasis;
  legacySourceDotCounts?: LegacySourceDotCounts;
  reviewMode?: boolean;
}) {
  const { mode, translation, update, inspectLines, warningsOpen, publishLineRepair } =
    useReaderMode();
  const { t } = useTranslation();
  const [selection, setSelection] = useState<{
    editionId: string;
    key: string;
    editing: boolean;
  } | null>(null);
  const [saved, setSaved] = useState<{ editionId: string; key: string } | null>(null);
  const [jump, setJump] = useState<ReaderLine | null>(null);
  const translated = translation?.translatedText ?? '';
  const koPreface = translation?.translatedPreface ?? '';
  const koAfterword = translation?.translatedAfterword ?? '';
  const showKo = mode === 'ko' && Boolean(translated);
  const bilingual = mode === 'both';
  const comparison = useMemo(
    () => (bilingual ? pairLines(paragraphs, translated) : null),
    [bilingual, paragraphs, translated]
  );
  const translatedLines = useMemo(() => translated.split('\n'), [translated]);
  const warnings = translation?.qualityWarnings ?? noWarnings;
  const warningKeys = useMemo(
    () => new Set(warnings.flatMap(({ message }) => warningLines(message).map(readerLineKey))),
    [warnings]
  );
  const showWarnings = warnings.length > 0 && (reviewMode || warningsOpen);
  const showAccents = bilingual || reviewMode || warningsOpen;
  const jumpKey = jump ? readerLineKey(jump) : null;

  useEffect(() => {
    if (!jumpKey || mode === 'ja') return;
    const target = getVisibleReaderText(episodeId)?.querySelector<HTMLElement>(
      `[data-reader-line="${jumpKey}"]`
    );
    target?.scrollIntoView?.({
      block: 'center',
      behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
        ? 'instant'
        : 'smooth',
    });
    const timer = window.setTimeout(() => setJump(null), 2200);
    return () => window.clearTimeout(timer);
  }, [episodeId, jump, jumpKey, mode]);

  const lineStyle: LineStyle = (section, index) => {
    const line = index + 1;
    const key = readerLineKey({ section, line });
    const flagged = showAccents && warningKeys.has(key);
    const highlighted = jumpKey === key;
    return {
      'data-reader-line': key,
      'data-warning-line': flagged || highlighted ? line : undefined,
      'data-warning-highlight': highlighted ? 'true' : undefined,
      className: highlighted
        ? `${warningAccent} rounded-sm bg-warning/15 before:bg-warning transition-colors`
        : flagged
          ? `${warningAccent} before:bg-warning/60`
          : undefined,
    };
  };

  function sectionActions(
    section: ReaderSection,
    source: string[],
    draft: string
  ): LineActions | undefined {
    if (!translation || (!bilingual && !(showKo && inspectLines))) return;
    const canEdit = !!translation.canRepairLines;
    if ((bilingual && !canEdit) || !draft || !hasMatchingLineStructure(source.join('\n'), draft))
      return;
    const lines = draft.split('\n');
    const { id: editionId, modelName } = translation;

    return (index) => {
      if (!source[index]?.trim()) return;
      const position = { section, line: index + 1 };
      const key = readerLineKey(position);
      const active = selection?.editionId === editionId && selection.key === key;
      const editing = active && selection.editing && canEdit;
      const didSave = saved?.editionId === editionId && saved.key === key;
      const buttonText = t(bilingual ? 'reader.editLine' : 'reader.peekLine');
      const lineLabel = t(`reader.warningLine.${section}`, { line: position.line });
      const status = didSave && (
        <span role="status" className="ml-2 font-sans text-xs text-accent">
          {t('reader.lineRepairSaved')}
        </span>
      );
      const onSaved = (result: LineRepairResult) => {
        publishLineRepair(editionId, modelName, result);
        setSaved({ editionId: result.editionId, key });
        setSelection((current) =>
          current?.editionId === editionId && current.key === key ? null : current
        );
      };
      return {
        trigger: (
          <>
            <button
              type="button"
              aria-label={`${buttonText} · ${lineLabel}`}
              aria-expanded={active}
              className={`${actionClass}${bilingual ? ' [@media(hover:hover)]:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 aria-expanded:opacity-100' : ''}`}
              onClick={() => {
                setSaved(null);
                setSelection(active ? null : { editionId, key, editing: bilingual });
              }}
            >
              {buttonText}
            </button>
            {status}
          </>
        ),
        panel: active ? (
          <div
            data-reader-inline-panel
            className={`my-2 ${section === 'body' && !bilingual ? '[&+p]:mt-[var(--reader-paragraph-spacing)]' : ''}`}
          >
            {!bilingual && (
              <div className="flex items-start gap-2 border-l border-accent/40 pl-3">
                <p
                  lang="ja"
                  className="min-w-0 font-jp text-sm leading-relaxed break-words text-secondary"
                >
                  {renderLine(
                    source[index],
                    section === 'body' ? sourceEmphasis?.[index] : undefined
                  )}
                </p>
                {canEdit && !editing && (
                  <button
                    type="button"
                    className={actionClass}
                    onClick={() => setSelection({ editionId, key, editing: true })}
                  >
                    {t('reader.editLine')}
                  </button>
                )}
              </div>
            )}
            {editing && (
              <ReaderLineEditor
                key={`${editionId}:${key}`}
                episodeId={episodeId}
                position={position}
                editionId={editionId}
                before={lines[index]}
                onSaved={onSaved}
                onCancel={() => setSelection(bilingual ? null : { editionId, key, editing: false })}
              />
            )}
          </div>
        ) : undefined,
      };
    };
  }

  const actions = {
    body: sectionActions('body', paragraphs, translated),
    preface: sectionActions('preface', preface, koPreface),
    afterword: sectionActions('afterword', afterword, koAfterword),
  };
  const koreanEmphasisAt: LineEmphasis | undefined =
    (sourceEmphasis || legacySourceDotCounts) &&
    paragraphs.length === translatedLines.length &&
    paragraphs.every(
      (line, index) => Boolean(line.trim()) === Boolean(translatedLines[index].trim())
    )
      ? (line, index) =>
          getKoreanEmphasis(line, sourceEmphasis?.[index]?.length ?? legacySourceDotCounts?.[index])
      : undefined;

  return (
    <div id={readerTextId(episodeId)}>
      {showWarnings && (
        <ReaderQualityBanner
          episodeId={episodeId}
          warnings={warnings}
          jumpToLine={(position) => {
            if (mode === 'ja') update('both', translation);
            setJump(position);
          }}
        />
      )}
      <div
        data-original-text
        lang="ja"
        className={`reader-text tracking-wide text-foreground${showKo || comparison ? ' hidden' : ''}`}
      >
        <SingleLanguageText
          paragraphs={paragraphs}
          preface={preface}
          afterword={afterword}
          emphasisAt={(_line, index) => sourceEmphasis?.[index]}
          lineStyle={originalLineStyle}
        />
      </div>
      <div
        data-reader-text
        lang="ko"
        className={`reader-text text-foreground${showKo ? '' : ' hidden'}`}
      >
        {showKo && (
          <SingleLanguageText
            paragraphs={translatedLines}
            emphasisAt={koreanEmphasisAt}
            preface={koPreface ? koPreface.split('\n') : []}
            afterword={koAfterword ? koAfterword.split('\n') : []}
            lineStyle={lineStyle}
            actions={actions}
          />
        )}
      </div>
      <div
        data-bilingual-text
        className={`reader-text text-foreground${comparison ? '' : ' hidden'}`}
      >
        {comparison && (
          <>
            {(preface.length > 0 || koPreface) && (
              <>
                <div data-section="preface" className={noteCard}>
                  <PairRows
                    rows={pairLines(preface, koPreface).rows}
                    section="preface"
                    lineStyle={lineStyle}
                    actions={actions.preface}
                  />
                </div>
                <hr className={divider} />
              </>
            )}
            {comparison.mismatch && (
              <div className="mb-4 rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-[11px] text-warning">
                {t('translation.bilingualEstimated', {
                  source: comparison.sourceNonBlank,
                  target: comparison.koNonBlank,
                })}
              </div>
            )}
            <PairRows
              rows={comparison.rows}
              section="body"
              lineStyle={lineStyle}
              actions={actions.body}
              sourceEmphasis={sourceEmphasis}
              koreanEmphasisAt={koreanEmphasisAt}
            />
            {(afterword.length > 0 || koAfterword) && (
              <>
                <hr className={divider} />
                <div data-section="afterword" className={noteCard}>
                  <PairRows
                    rows={pairLines(afterword, koAfterword).rows}
                    section="afterword"
                    lineStyle={lineStyle}
                    actions={actions.afterword}
                  />
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
