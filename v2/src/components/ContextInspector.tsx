import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type KeyboardEvent,
  type PointerEvent,
} from 'react';
import { isGlossaryName } from '../../../src/modules/translation/domain/glossary-entry';
import { ApiError, apiFetch, v2Api } from '@v2/lib/api';
import { useInspector, type InspectorTab } from '@v2/lib/inspector-store';
import { useOfflineProfile, useOnline } from '@v2/lib/offline-db';
import {
  clamp,
  fontWeights,
  glossaryHighlightOptions,
  readerFonts,
  themes,
  usePrefs,
} from '@v2/lib/prefs';
import type { V2NovelDetailResponse, V2ReaderEpisodeResponse } from '@v2/types/api';

const tabs = [
  { id: 'glossary', label: '용어집' },
  { id: 'pipeline', label: '대기열' },
  { id: 'typo', label: '조판' },
] as const;

const categories = {
  character: '인물',
  place: '지명',
  term: '용어',
  skill: '기술',
  honorific: '호칭',
};

export function ContextInspector() {
  const { inspectorOpen, closeInspector, activeTab, setActiveTab } = useInspector();
  return inspectorOpen ? (
    <InspectorDialog tab={activeTab} setTab={setActiveTab} close={closeInspector} />
  ) : null;
}

function InspectorDialog({
  tab,
  setTab,
  close,
}: {
  tab: InspectorTab;
  setTab: (tab: InspectorTab) => void;
  close: () => void;
}) {
  const dragStart = useRef<number | null>(null);
  const id = useId();

  useLayoutEffect(() => {
    document.body.classList.add('inspector-open');
    return () => document.body.classList.remove('inspector-open');
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('dialog[open]')) return;
      event.preventDefault();
      close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [close]);

  function onTabKey(event: KeyboardEvent<HTMLButtonElement>) {
    const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
    if (!step && event.key !== 'Home' && event.key !== 'End') return;
    event.preventDefault();
    const current = tabs.findIndex((item) => item.id === tab);
    const index =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? tabs.length - 1
          : (current + step + tabs.length) % tabs.length;
    const next = tabs[index].id;
    setTab(next);
    document.getElementById(`${id}-${next}`)?.focus();
  }

  function onDragEnd(event: PointerEvent<HTMLButtonElement>) {
    if (dragStart.current !== null && event.clientY - dragStart.current > 36) close();
    dragStart.current = null;
  }

  return (
    <aside className="inspector-sheet v2-glass-strong" role="complementary" aria-labelledby={id}>
      <button
        type="button"
        className="sheet-grip"
        aria-label="인스펙터 접기"
        onClick={close}
        onPointerDown={(event) => {
          dragStart.current = event.clientY;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerUp={onDragEnd}
        onPointerCancel={() => {
          dragStart.current = null;
        }}
      >
        <span className="sheet-handle" />
      </button>
      <header className="insp-head">
        <div>
          <h2 id={id}>인스펙터</h2>
          <p>용어집 · 번역 대기열 · 조판</p>
        </div>
        <button type="button" className="v2-btn-soft" onClick={close}>
          닫기
        </button>
      </header>
      <div className="insp-tabs" role="tablist" aria-label="인스펙터 보기">
        {tabs.map((option) => (
          <button
            type="button"
            className="insp-tab"
            role="tab"
            key={option.id}
            id={`${id}-${option.id}`}
            aria-controls={`${id}-panel`}
            aria-selected={tab === option.id}
            tabIndex={tab === option.id ? 0 : -1}
            onClick={() => setTab(option.id)}
            onKeyDown={onTabKey}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div
        className="insp-body"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${tab}`}
        key={tab}
        tabIndex={0}
      >
        {tab === 'glossary' ? (
          <GlossaryPanel />
        ) : tab === 'pipeline' ? (
          <PipelinePanel />
        ) : (
          <TypographyControls />
        )}
      </div>
    </aside>
  );
}

function GlossaryHighlightControl({ suggestedCount }: { suggestedCount?: number }) {
  const { glossaryHighlight, setGlossaryHighlight } = usePrefs();
  return (
    <div className="dock-seg insp-highlight-seg" role="group" aria-label="본문 용어 강조">
      {glossaryHighlightOptions.map((option) => (
        <button
          key={option.id}
          type="button"
          className={`dock-seg-btn${option.id === 'suggested' ? ' tone-shu' : option.id === 'all' ? ' tone-jade' : ''}`}
          aria-pressed={glossaryHighlight === option.id}
          onClick={() => setGlossaryHighlight(option.id)}
        >
          {option.label}
          {option.id === 'suggested' && suggestedCount ? (
            <span className="dock-seg-count tnum">{suggestedCount}</span>
          ) : null}
        </button>
      ))}
    </div>
  );
}

function GlossaryPanel() {
  const { activeNovelId, activeGlossaryItems, selectedTermId, setSelectedTermId } = useInspector();
  const online = useOnline();
  const client = useQueryClient();
  const profileId = useOfflineProfile();
  const selected = useRef<HTMLElement>(null);

  const { data, isFetching, error } = useQuery({
    queryKey: ['v2', 'inspector-glossary', profileId, activeNovelId],
    queryFn: () => v2Api.getNovelDetail(activeNovelId!),
    enabled:
      profileId !== null && activeNovelId !== null && online && activeGlossaryItems.length === 0,
  });

  const review = useMutation({
    mutationFn: ({
      novelId,
      entryId,
      status,
    }: {
      novelId: string;
      entryId: string;
      status: 'confirmed' | 'rejected';
    }) => v2Api.confirmGlossaryEntry(novelId, entryId, { status }),
    onSuccess: (_result, { novelId, entryId, status }) => {
      const applyStatus = <T extends { id: string; status: string }>(entries: T[]): T[] =>
        entries.map((item) => (item.id === entryId ? { ...item, status } : item));
      client.setQueriesData<V2ReaderEpisodeResponse>(
        { queryKey: ['v2', 'reader-episode'] },
        (previous) =>
          previous?.novel.id === novelId
            ? { ...previous, v2Glossary: applyStatus(previous.v2Glossary) }
            : previous
      );
      client.setQueryData<V2NovelDetailResponse>(
        ['v2', 'inspector-glossary', profileId, novelId],
        (previous) =>
          previous ? { ...previous, glossary: applyStatus(previous.glossary) } : previous
      );
      if (status === 'rejected' && selectedTermId === entryId) {
        setSelectedTermId(null);
      }
      void client.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === 'v2' && /glossary|novel/.test(String(queryKey[1])),
      });
    },
  });
  const items = (data?.glossary ?? activeGlossaryItems).filter(
    (item) => item.status !== 'rejected'
  );
  const suggestedCount = items.filter(
    (item) => item.status === 'suggested' && isGlossaryName(item)
  ).length;

  useEffect(() => {
    selected.current?.scrollIntoView({ block: 'nearest' });
  }, [selectedTermId, isFetching]);

  return (
    <>
      <div className="insp-highlight-bar">
        <span className="insp-muted">본문 강조</span>
        <GlossaryHighlightControl suggestedCount={suggestedCount} />
      </div>
      {error && !items.length ? (
        <p className="v2-error" role="alert">
          {error.message}
        </p>
      ) : null}
      {!activeNovelId ? (
        <p className="insp-message">작품이나 본문의 용어를 선택해 주세요.</p>
      ) : null}
      {activeNovelId && !items.length && !error ? (
        <p className="insp-message">
          {isFetching ? '용어집을 불러오는 중…' : '표시할 용어가 없습니다.'}
        </p>
      ) : null}
      {items.map((item) => {
        const focused = item.id === selectedTermId;
        const managed = isGlossaryName(item);
        const confirmed =
          item.status === 'confirmed' ||
          (review.isSuccess &&
            review.variables.novelId === activeNovelId &&
            review.variables.entryId === item.id &&
            review.variables.status === 'confirmed');
        const suggested = managed && !confirmed;
        const reviewingThis =
          review.variables?.novelId === activeNovelId && review.variables?.entryId === item.id;
        const pendingThis = review.isPending && reviewingThis;
        const reviewError = reviewingThis ? review.error : null;
        return (
          <article
            className={
              focused ? (suggested ? 'insp-card focused-shu' : 'insp-card focused') : 'insp-card'
            }
            key={item.id}
            ref={focused ? selected : null}
          >
            <div className="insp-line">
              <button
                type="button"
                className="insp-term"
                onClick={() => setSelectedTermId(item.id)}
                aria-pressed={focused}
              >
                {item.termKo}
              </button>
              <span
                className={`v2-status-pill ${!managed ? 'v2-status-dim' : confirmed ? 'v2-status-run' : 'v2-status-warn'}`}
              >
                {categories[item.category]} · {!managed ? '참고' : confirmed ? '확정' : '제안'}
              </span>
            </div>
            <p className="insp-muted" lang="ja">
              {item.termJa}
              {item.reading ? ` (${item.reading})` : ''}
            </p>
            {item.notes ? <p className="insp-note">{item.notes}</p> : null}
            {suggested && activeNovelId ? (
              <div className="insp-actions">
                <button
                  type="button"
                  className="v2-btn-jade insp-action"
                  disabled={!online || pendingThis}
                  onClick={() =>
                    review.mutate({
                      novelId: activeNovelId,
                      entryId: item.id,
                      status: 'confirmed',
                    })
                  }
                >
                  ✓ 확정
                </button>
                <button
                  type="button"
                  className="v2-btn-soft insp-action"
                  disabled={!online || pendingThis}
                  onClick={() =>
                    review.mutate({
                      novelId: activeNovelId,
                      entryId: item.id,
                      status: 'rejected',
                    })
                  }
                >
                  반려
                </button>
              </div>
            ) : null}
            {reviewError ? (
              <p className="v2-error" role="alert">
                {reviewError instanceof ApiError && reviewError.status === 409
                  ? '번역 세션이 끝난 뒤 다시 시도해 주세요.'
                  : reviewError.message}
              </p>
            ) : null}
          </article>
        );
      })}
    </>
  );
}

interface TranslationQueue {
  items: Array<{
    id: string;
    kind: 'session' | 'episode' | 'batch';
    novelTitleKo: string | null;
    novelTitleJa: string;
    episodeNumber: number | null;
    modelName: string | null;
    status: 'running' | 'queued' | 'stalled';
    completedEpisodes: number;
    skippedEpisodes: number;
    failedEpisodes: number;
    totalEpisodes: number;
  }>;
}

const queueStatus = { running: '번역 중', queued: '대기', stalled: '멈춤' };

function PipelinePanel() {
  const client = useQueryClient();
  const online = useOnline();
  const queue = useQuery({
    queryKey: ['v2', 'inspector-queue'],
    queryFn: () => apiFetch<TranslationQueue>('/api/translations/queue?limit=50&offset=0'),
    refetchInterval: 10_000,
    enabled: online,
  });
  const recover = useMutation({
    mutationFn: v2Api.recoverStalledSession,
    onSuccess: () =>
      client.invalidateQueries({
        predicate: ({ queryKey }) =>
          queryKey[0] === 'v2' &&
          /queue|workbench|bootstrap|novel|library/.test(String(queryKey[1])),
      }),
  });

  if (!online) return <p className="insp-message">대기열은 온라인에서 확인할 수 있습니다.</p>;
  if (queue.isPending)
    return (
      <p className="insp-message" role="status">
        대기열을 불러오는 중…
      </p>
    );
  if (queue.error && !queue.data)
    return (
      <p className="v2-error" role="alert">
        {queue.error.message}
      </p>
    );

  return (
    <>
      {recover.error ? (
        <p className="v2-error" role="alert">
          {recover.error.message}
        </p>
      ) : null}
      {!queue.data?.items.length ? (
        <p className="insp-message">진행 중인 번역 작업이 없습니다.</p>
      ) : null}
      {queue.data?.items.map((item) => {
        const done = item.completedEpisodes + item.skippedEpisodes + item.failedEpisodes;
        const percent = item.totalEpisodes ? clamp((done / item.totalEpisodes) * 100, 0, 100) : 0;
        const stalled = item.status === 'stalled';
        return (
          <article className="insp-card" key={`${item.kind}-${item.id}`}>
            <div className="insp-line">
              <strong>{item.novelTitleKo || item.novelTitleJa}</strong>
              <span
                className={`v2-status-pill ${stalled ? 'v2-status-warn' : item.status === 'running' ? 'v2-status-run' : 'v2-status-dim'}`}
              >
                {queueStatus[item.status]}
              </span>
            </div>
            <p className="insp-note tnum">
              {[
                item.modelName,
                item.episodeNumber ? `제${item.episodeNumber}화` : null,
                `${done}/${item.totalEpisodes}화`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <div
              className="prog-track"
              role="progressbar"
              aria-label="회차 처리율"
              aria-valuenow={Math.round(percent)}
            >
              <div
                className={stalled ? 'prog-fill' : 'prog-fill progress-jade'}
                style={{ width: `${percent}%` }}
              />
            </div>
            {stalled && item.kind === 'session' ? (
              <button
                className="v2-btn-soft insp-action"
                disabled={recover.isPending}
                onClick={() => recover.mutate(item.id)}
              >
                즉시 복구
              </button>
            ) : null}
          </article>
        );
      })}
    </>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  display: string;
  onChange: (value: number) => void;
}

function Slider({ label, value, min, max, step, display, onChange }: SliderProps) {
  return (
    <label className="typo-slider">
      <span>
        {label}
        <output className="tnum">{display}</output>
      </span>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        aria-valuetext={display}
        onChange={(event) => onChange(event.target.valueAsNumber)}
      />
    </label>
  );
}

export function TypographyControls() {
  const prefs = usePrefs();
  return (
    <>
      <section className="insp-card">
        <h3 className="typo-label">글꼴 선택</h3>
        <div className="typo-options" role="group" aria-label="글꼴">
          {readerFonts.map((font) => (
            <button
              key={font.id}
              className="f-chip"
              style={{ fontFamily: font.family }}
              aria-pressed={font.id === prefs.readerFont}
              onClick={() => prefs.setReaderFont(font.id)}
            >
              {font.label}
            </button>
          ))}
        </div>
        <h3 className="typo-label typo-weight-label">글꼴 굵기</h3>
        <div className="typo-options" role="group" aria-label="글꼴 굵기">
          {fontWeights.map((weight) => (
            <button
              key={weight.id}
              type="button"
              className="f-chip"
              style={{ fontWeight: weight.css }}
              aria-pressed={weight.id === prefs.fontWeight}
              onClick={() => prefs.setFontWeight(weight.id)}
            >
              {weight.label}
            </button>
          ))}
        </div>
      </section>
      <section className="insp-card">
        <Slider
          label="글자 크기"
          value={prefs.fontSize}
          min={15}
          max={23}
          step={1}
          display={`${prefs.fontSize}px`}
          onChange={prefs.setFontSize}
        />
        <Slider
          label="줄 간격"
          value={prefs.lineHeight}
          min={1.55}
          max={2.25}
          step={0.01}
          display={prefs.lineHeight.toFixed(2)}
          onChange={prefs.setLineHeight}
        />
        <Slider
          label="지면 너비"
          value={prefs.proseWidth}
          min={560}
          max={820}
          step={10}
          display={`${prefs.proseWidth}px`}
          onChange={prefs.setProseWidth}
        />
      </section>
      <section className="insp-card">
        <h3 className="typo-label">지면 테마</h3>
        <div className="typo-options" role="group" aria-label="지면 테마">
          {themes.map((theme) => (
            <button
              className="f-chip"
              key={theme.id}
              aria-pressed={theme.id === prefs.theme}
              onClick={() => prefs.setTheme(theme.id)}
            >
              {theme.label}
            </button>
          ))}
        </div>
      </section>
      <section className="insp-card">
        <h3 className="typo-label">본문 용어 강조</h3>
        <div className="insp-typo-glossary">
          <GlossaryHighlightControl />
        </div>
      </section>
    </>
  );
}
