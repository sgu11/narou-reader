'use client';

import { useEffect, useMemo, useState } from 'react';
import { watchJob } from '@/lib/http/watch-job';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import {
  deriveImplicitShortNameForEntry,
  formatGlossaryNameSpacing,
} from '@/modules/translation/domain/glossary-matching';
import { useTranslation } from '@/lib/i18n/client';
import type {
  GlossaryPreviewPages,
  GlossarySpellingReviewResult,
  GlossarySpellingPreview,
  GlossarySpellingScope,
} from '@/modules/translation/application/glossary-spelling';
import { glossaryAlternativeSpellings, type GlossaryEntry } from './glossary-editor-types';

export function GlossarySpellingDialog({
  novelId,
  entry,
  onClose,
  onApply,
}: {
  novelId: string;
  entry: GlossaryEntry;
  onClose: () => void;
  onApply: (count: number) => void;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<GlossarySpellingScope>('entry');
  const [shortName, setShortName] = useState<{ termJa: string; termKo: string } | null>(null);
  const [previous, setPrevious] = useState('');
  const [preview, setPreview] = useState<GlossarySpellingPreview | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reviewJob, setReviewJob] = useState<{ id: string; digest: string } | null>(null);
  const [reviewRows, setReviewRows] = useState<GlossarySpellingReviewResult[]>([]);
  const [reviewProgress, setReviewProgress] = useState<{ processed: number; total: number } | null>(
    null
  );
  const [reviewActive, setReviewActive] = useState(false);
  const [reviewFailed, setReviewFailed] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [includeVerified, setIncludeVerified] = useState(true);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [changesOpen, setChangesOpen] = useState(true);
  const fullSpelling = formatGlossaryNameSpacing(entry).termKo;
  const current = (scope === 'short-name' ? shortName?.termKo : fullSpelling) ?? fullSpelling;
  const earlierSpellings =
    scope === 'entry'
      ? glossaryAlternativeSpellings(entry).filter((term) => term.length <= 128 && term !== current)
      : [];
  const canDeriveShortName = Boolean(deriveImplicitShortNameForEntry(entry, []));
  const path = `/api/novels/${novelId}/glossary/entries/${entry.id}/spelling`;

  const byKey = useMemo(
    () =>
      new Map(
        reviewRows.map((row) => [
          `${row.location.episodeId}:${row.location.section}:${row.location.line}`,
          row,
        ])
      ),
    [reviewRows]
  );
  const readyKeys = Array.from(byKey)
    .filter(([, row]) => row.status === 'ready')
    .map(([key]) => key);
  const failedCount = reviewRows.filter((row) => row.status === 'failed').length;
  const verifiedAvailable = Boolean(preview && (preview.applicable || preview.related.length));

  useEffect(() => {
    if (!canDeriveShortName) return;
    const controller = new AbortController();
    void fetch(path + '?scope=short-name', { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const { shortName } = await response.json();
        if (!controller.signal.aborted) setShortName(shortName);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [canDeriveShortName, path]);

  useEffect(() => {
    if (!reviewJob) return;
    return watchJob<{ processed?: number | null; total?: number | null }>({
      id: reviewJob.id,
      intervalMs: 1500,
      startImmediately: true,
      async onSnapshot(job, signal) {
        if (!job || job.status === 'failed') {
          setReviewActive(false);
          setReviewFailed(true);
          return;
        }
        if (job.status !== 'completed') {
          const { processed, total } = job.result ?? {};
          if (total) setReviewProgress({ processed: processed ?? 0, total });
          return;
        }
        try {
          const reply = await fetch(path + '?jobId=' + reviewJob.id, { signal });
          if (!reply.ok) throw new Error('Review result unavailable');
          const result = await reply.json();
          if (signal.aborted) return;
          if (result.digest !== reviewJob.digest || result.stage === 'stale') {
            setPreview(null);
            setSelected(new Set());
            setError(t('glossary.spellingStale'));
          } else {
            setReviewRows(result.rows);
            setReviewOpen(true);
          }
        } catch {
          if (!signal.aborted) setReviewFailed(true);
        } finally {
          if (!signal.aborted) setReviewActive(false);
        }
      },
    });
  }, [path, reviewJob, t]);

  function attachReview(id: string, digest: string) {
    setReviewJob({ id, digest });
    setReviewProgress(null);
    setReviewActive(true);
    setReviewFailed(false);
    setReviewOpen(true);
    setChangesOpen(false);
  }

  function resetReview() {
    setReviewJob(null);
    setReviewRows([]);
    setReviewProgress(null);
    setReviewActive(false);
    setReviewFailed(false);
    setSelected(new Set());
    setIncludeVerified(true);
    setReviewOpen(false);
    setChangesOpen(true);
  }

  async function submit(
    input: {
      digest?: string;
      pages?: GlossaryPreviewPages;
      action?: 'start-review' | 'apply-reviewed';
      retry?: boolean;
      selection?: { jobId: string; keys: string[]; includeVerified: boolean };
    } = {}
  ) {
    setWorking(true);
    setError(null);
    try {
      const request = (body: object) =>
        fetch(path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ previous, ...(scope === 'short-name' && { scope }), ...body }),
        });
      const response = await request(input);
      const result = await response.json();
      if (!response.ok) {
        if (result.error === 'stale') {
          setPreview(null);
          resetReview();
          setError(t('glossary.spellingStale'));
        } else if (result.error === 'session-active' || result.error === 'translation-active') {
          setError(t('glossary.spellingActive'));
        } else if (result.error === 'unsupported' || result.error === 'invalid') {
          setError(t('glossary.spellingUnsupported'));
        } else if (result.error === 'invalid-review') {
          setError(t('glossary.spellingReviewUnavailable'));
        } else {
          setError(t('glossary.spellingFailed'));
        }
        return;
      }
      if (input.action === 'start-review' && input.digest) {
        attachReview(result.jobId, input.digest);
      } else if (input.digest) {
        onApply(result.applied);
        resetReview();
        setPreview(null);
        const current = await request({});
        if (current.ok) setPreview(await current.json());
      } else {
        if (preview?.digest !== result.digest) resetReview();
        setPreview(result);
        if (result.reviewJobId && reviewJob?.id !== result.reviewJobId)
          attachReview(result.reviewJobId, result.digest);
      }
    } catch {
      setError(t('glossary.spellingFailed'));
    } finally {
      setWorking(false);
    }
  }

  function apply() {
    if (!preview) return;
    if (reviewJob && selected.size) {
      void submit({
        digest: preview.digest,
        action: 'apply-reviewed',
        selection: { jobId: reviewJob.id, keys: [...selected], includeVerified },
      });
    } else {
      void submit({ digest: preview.digest });
    }
  }

  function changePrevious(value: string) {
    if (value === previous) return;
    setPrevious(value);
    setPreview(null);
    setError(null);
    resetReview();
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) onClose();
      }}
    >
      <DialogContent className="flex max-h-[85dvh] w-[min(calc(100vw-2rem),42rem)] flex-col">
        <DialogTitle>{t('glossary.spellingTitle')}</DialogTitle>
        <DialogDescription>
          {t('glossary.spellingDescription', { term: preview?.current ?? current })}
        </DialogDescription>
        {shortName ? (
          <div
            className="mt-4 flex flex-wrap gap-2"
            role="group"
            aria-label={t('glossary.spellingScope')}
          >
            {(['entry', 'short-name'] as const).map((option) => (
              <button
                key={option}
                type="button"
                disabled={working}
                aria-pressed={scope === option}
                className={`btn-pill text-xs ${scope === option ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => {
                  if (scope === option) return;
                  setScope(option);
                  setPrevious('');
                  setPreview(null);
                  setError(null);
                  resetReview();
                }}
              >
                {option === 'entry'
                  ? t('glossary.spellingFullName')
                  : t('glossary.spellingShortName', shortName)}
              </button>
            ))}
          </div>
        ) : null}
        <form
          className="mt-4 flex flex-wrap items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="min-w-32 flex-1 text-sm">
            {t('glossary.spellingPrevious')}
            <input
              className="mt-1 w-full rounded-sm border border-border bg-background px-2 py-1.5 text-sm"
              value={previous}
              maxLength={128}
              disabled={working}
              required
              onChange={(event) => changePrevious(event.target.value)}
            />
          </label>
          <Button
            type="submit"
            disabled={working || !previous.trim() || previous.trim() === current}
          >
            {t('glossary.spellingPreview')}
          </Button>
        </form>
        {earlierSpellings.length ? (
          <div className="flex flex-wrap gap-1.5">
            {earlierSpellings.map((term) => (
              <button
                key={term}
                type="button"
                onClick={() => changePrevious(term)}
                disabled={working}
                aria-pressed={term === previous}
                className="rounded-full border border-border bg-surface-strong px-2.5 py-1 text-xs hover:border-accent aria-pressed:border-accent aria-pressed:text-accent disabled:opacity-50"
              >
                {term}
              </button>
            ))}
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="mt-3 text-sm text-error">
            {error}
          </p>
        ) : null}
        {preview ? (
          <div className="mt-4 min-h-0 space-y-3 overflow-auto pr-1 text-sm" aria-live="polite">
            <p>
              {t('glossary.spellingCounts', {
                changes: preview.applicable,
                episodes: preview.episodes,
                review: preview.needsReview,
              })}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {preview.reviewable &&
              !reviewActive &&
              (!reviewRows.length || reviewFailed || failedCount) ? (
                <Button
                  size="sm"
                  disabled={working}
                  onClick={() =>
                    void submit({
                      digest: preview.digest,
                      action: 'start-review',
                      retry: reviewFailed || failedCount > 0 || Boolean(reviewJob),
                    })
                  }
                >
                  {reviewFailed || failedCount
                    ? t('glossary.spellingRetryReview')
                    : t('glossary.spellingBatchReview', { count: preview.reviewable })}
                </Button>
              ) : null}
              {reviewActive && (
                <div className="space-y-1">
                  <p role="status" className="text-secondary">
                    {t('glossary.spellingReviewProgress', {
                      processed: reviewProgress?.processed ?? 0,
                      total: reviewProgress?.total ?? preview.reviewable,
                    })}
                  </p>
                  <p className="text-xs text-muted">{t('glossary.spellingReviewResume')}</p>
                </div>
              )}
              {reviewFailed && (
                <p role="status" className="text-error">
                  {t('glossary.spellingFailed')}
                </p>
              )}
              {reviewRows.length > 0 && !reviewActive && (
                <p role="status" className="text-secondary">
                  {t('glossary.spellingReviewTotals', {
                    ready: readyKeys.length,
                    failed: failedCount,
                  })}
                </p>
              )}
            </div>
            {preview.related.length ? (
              <ul
                aria-label={t('glossary.spellingRelated')}
                className="space-y-1 rounded-sm border border-border p-2"
              >
                {preview.related.map(({ termJa, before, after }) => (
                  <li key={termJa}>
                    <span lang="ja">{termJa}</span> ·{' '}
                    {before === after ? (
                      after
                    ) : (
                      <>
                        {before} → {after}
                      </>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
            {(
              [
                ['changes', preview.applicable, t('glossary.spellingChanges')],
                ['review', preview.needsReview, t('glossary.reviewNeeded')],
              ] as const
            ).map(([group, count, label]) =>
              count > 0 ? (
                <details
                  key={group}
                  open={group === 'changes' ? changesOpen : reviewOpen}
                  onToggle={(event) => {
                    if (group === 'review') setReviewOpen(event.currentTarget.open);
                    else setChangesOpen(event.currentTarget.open);
                  }}
                >
                  <summary className="cursor-pointer rounded-sm py-1 font-medium">{label}</summary>
                  {group === 'review' && readyKeys.length ? (
                    <div className="flex flex-wrap items-center gap-2 py-2">
                      <Button
                        size="sm"
                        disabled={working || selected.size === readyKeys.length}
                        onClick={() => setSelected(new Set(readyKeys))}
                      >
                        {t('glossary.spellingSelectAll')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={working || !selected.size}
                        onClick={() => setSelected(new Set())}
                      >
                        {t('glossary.spellingClearSelection')}
                      </Button>
                    </div>
                  ) : null}
                  <ul className="divide-y divide-border">
                    {preview[group].map((row) => {
                      const key = `${row.episodeId}:${row.section}:${row.line}`;
                      const result = byKey.get(key);
                      return (
                        <li
                          key={`${row.episodeId}:${row.section}:${row.line}`}
                          className="space-y-1 py-2 [overflow-wrap:anywhere]"
                        >
                          <a
                            className="text-xs text-accent hover:underline"
                            href={`/reader/${row.episodeId}?review=quality`}
                          >
                            {t('glossary.evidenceLocation', {
                              episode: row.episodeNumber,
                              line: row.line,
                            })}
                            {' · '}
                            {t(`glossary.spellingSection.${row.section}`)}
                          </a>
                          {row.source ? (
                            <p lang="ja" className="text-xs text-muted">
                              {row.source}
                            </p>
                          ) : null}
                          <p className={row.after ? 'text-secondary line-through' : ''}>
                            {row.before}
                          </p>
                          {row.after ? <p>{row.after}</p> : null}
                          {result?.status === 'ready' && result.candidate ? (
                            <label className="flex cursor-pointer items-start gap-2 rounded-sm border border-border p-2">
                              <input
                                type="checkbox"
                                className="mt-1 accent-accent"
                                checked={selected.has(key)}
                                disabled={working}
                                aria-label={t('glossary.spellingSelectLine', {
                                  line: row.line,
                                  episode: row.episodeNumber,
                                })}
                                onChange={(event) => {
                                  const { checked } = event.target;
                                  setSelected((current) => {
                                    const next = new Set(current);
                                    if (checked) next.add(key);
                                    else next.delete(key);
                                    return next;
                                  });
                                }}
                              />
                              <span>{result.candidate}</span>
                            </label>
                          ) : result ? (
                            <p className="text-xs text-muted">
                              {t(
                                result.status === 'failed'
                                  ? 'glossary.spellingLineFailed'
                                  : 'glossary.spellingNoReviewChange'
                              )}
                            </p>
                          ) : group === 'review' && !row.canReview ? (
                            <p className="text-xs text-muted">
                              {t('glossary.spellingReviewUnavailable')}
                            </p>
                          ) : null}
                        </li>
                      );
                    })}
                  </ul>
                  {preview.totalPages[group] > 1 ? (
                    <div className="flex items-center justify-end gap-2 py-2">
                      <span className="text-xs text-muted">
                        {t('glossary.spellingPage', {
                          page: preview.pages[group] + 1,
                          total: preview.totalPages[group],
                        })}
                      </span>
                      <Button
                        size="sm"
                        disabled={working || preview.pages[group] === 0}
                        onClick={() =>
                          void submit({
                            pages: { ...preview.pages, [group]: preview.pages[group] - 1 },
                          })
                        }
                      >
                        {t('glossary.spellingPreviousPage')}
                      </Button>
                      <Button
                        size="sm"
                        disabled={working || preview.pages[group] + 1 >= preview.totalPages[group]}
                        onClick={() =>
                          void submit({
                            pages: { ...preview.pages, [group]: preview.pages[group] + 1 },
                          })
                        }
                      >
                        {t('glossary.spellingNextPage')}
                      </Button>
                    </div>
                  ) : null}
                </details>
              ) : null
            )}
          </div>
        ) : null}
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          {verifiedAvailable && readyKeys.length > 0 ? (
            <label className="mr-auto flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={includeVerified}
                disabled={working}
                onChange={(event) => setIncludeVerified(event.target.checked)}
              />
              {t('glossary.spellingIncludeVerified', { count: preview?.applicable ?? 0 })}
            </label>
          ) : null}
          <Button onClick={onClose} disabled={working}>
            {t(reviewJob ? 'glossary.spellingClose' : 'glossary.cancel')}
          </Button>
          <Button
            variant="solid"
            onClick={apply}
            disabled={
              working ||
              reviewActive ||
              !preview ||
              (!(includeVerified && verifiedAvailable) && !selected.size)
            }
          >
            {selected.size
              ? t('glossary.spellingApplySelected', {
                  count: selected.size + (includeVerified ? (preview?.applicable ?? 0) : 0),
                })
              : t('glossary.spellingApply')}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
