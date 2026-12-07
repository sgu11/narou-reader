'use client';

import Link from 'next/link';
import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { ChevronDown, Languages, TriangleAlert } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n/client';
import { readerHref } from '@/modules/reader/domain/reader-url';
import { readerTranslationResultSchema } from '@/modules/reader/api/schemas';
import { normalizeOptionalText, useReaderMode } from './reader/reader-mode';
import { readerQualityBannerId } from './reader/reader-paragraphs';
import { EditionDetails } from './reader/edition-details';
import { SemanticAuditTrigger } from './reader/semantic-audit-panel';
import {
  translationRequestReceiptSchema,
  type TranslationAttempt,
} from '@/modules/translation/api/schemas';
import { useTranslationAttempt } from './reader/use-translation-attempt';
import { TranslationAttemptStatus } from './reader/translation-attempt-status';

interface Props {
  episodeId: string;
  review?: string;
  sourceChecksum?: string | null;
  configuredModel: string;
  favoriteModels: string[];
  initialAttempt: TranslationAttempt | null;
  previousControl?: ReactNode;
  nextControl?: ReactNode;
  children?: ReactNode;
}

export function TranslationToggle({
  episodeId,
  review,
  sourceChecksum,
  configuredModel,
  favoriteModels,
  initialAttempt,
  previousControl,
  nextControl,
  children,
}: Props) {
  const { t, locale } = useTranslation();
  const {
    mode,
    translation,
    update,
    editions: available,
    setEditions: setAvailable,
    warningsOpen,
    setWarningsOpen,
  } = useReaderMode();
  const reviewMode =
    review === 'novel' ||
    review === 'workbench' ||
    review === 'quality' ||
    review === 'editions' ||
    review === 'episode';
  const language: 'ja' | 'ko' = mode === 'ja' ? 'ja' : 'ko';
  const [submittingModel, setSubmittingModel] = useState<string | null>(null);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  const [pendingDiscardId, setPendingDiscardId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ tone: 'info' | 'error'; message: string } | null>(
    null
  );
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const modelTriggerRef = useRef<HTMLButtonElement>(null);
  const resultLoad = useRef<AbortController | null>(null);
  const submitting = useRef(false);
  const discarding = useRef(false);

  const rememberAvailable = useCallback(
    ({ id, modelName, completedAt, replacesTranslationId }: TranslationAttempt) => {
      setAvailable((current) =>
        current.some((record) => record.id === id)
          ? current
          : [
              {
                id,
                modelName,
                completedAt,
                origin: replacesTranslationId ? 'retranslation' : 'initial',
              },
              ...current,
            ]
      );
    },
    [setAvailable]
  );
  const { attempt, watching, reconnecting, track, dismiss } = useTranslationAttempt(
    episodeId,
    initialAttempt,
    rememberAvailable
  );
  const busy = submittingModel !== null || watching;
  const hasTranslation = translation !== null;
  const showWarning = Boolean(translation?.qualityWarnings?.length);
  const displayModel = translation?.modelName ?? configuredModel;
  const shortModel = displayModel.split('/').pop() ?? displayModel;
  const modelButtonLabel = t(hasTranslation ? 'translation.model' : 'translation.translate');
  const requestModels = [...new Set([configuredModel, ...favoriteModels])];

  useEffect(() => () => resultLoad.current?.abort(), []);

  useEffect(() => {
    function handleClick(e: MouseEvent) {
      if (modelMenuRef.current && !modelMenuRef.current.contains(e.target as Node)) {
        setModelMenuOpen(false);
      }
    }
    if (modelMenuOpen) document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, [modelMenuOpen]);

  async function requestTranslation(modelName: string) {
    if (submitting.current || busy) return;
    submitting.current = true;
    setSubmittingModel(modelName);
    setFeedback(null);
    try {
      const existingForModel =
        translation && modelName === translation.modelName
          ? translation.id
          : available.find((record) => record.modelName === modelName)?.id;
      const replacesTranslationId = reviewMode ? translation?.id : existingForModel;
      const res = await fetch(`/api/translations/episodes/${episodeId}/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          modelName,
          ...(replacesTranslationId ? { replacesTranslationId } : {}),
          ...(reviewMode && replacesTranslationId ? { correction: true } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        setFeedback({
          tone: 'error',
          message: await readErrorMessage(res, t('translation.requestFailed')),
        });
        return;
      }
      const receipt = translationRequestReceiptSchema.parse(await res.json());
      window.dispatchEvent(new Event('translation-queue-changed'));
      track({
        id: receipt.translationId,
        status: receipt.status,
        modelName,
        startedAt: null,
        completedAt: null,
        failure: null,
      });
    } catch {
      setFeedback({ tone: 'error', message: t('translation.requestUnconfirmed') });
    } finally {
      submitting.current = false;
      setSubmittingModel(null);
    }
  }

  function handleToggle(next: 'ja' | 'ko' | 'both') {
    update(next, translation);
  }

  function toggleWarnings() {
    if (reviewMode || !warningsOpen) {
      if (mode === 'ja') update('both', translation);
      setWarningsOpen(true);
      requestAnimationFrame(() => {
        document.getElementById(readerQualityBannerId(episodeId))?.scrollIntoView?.({
          block: 'nearest',
          behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
            ? 'instant'
            : 'smooth',
        });
      });
    } else {
      setWarningsOpen(false);
    }
  }

  async function openTranslation(id: string, fallbackMode?: typeof mode) {
    if (discarding.current && fallbackMode === undefined) return;
    setModelMenuOpen(false);
    resultLoad.current?.abort();
    const controller = new AbortController();
    resultLoad.current = controller;
    if (fallbackMode === undefined) setFeedback(null);
    try {
      const res = await fetch(`/api/reader/episodes/${episodeId}?primary=${id}`, {
        cache: 'no-store',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      });
      if (!res.ok) throw new Error('Translation result unavailable');
      const payload = await res.json();
      if (payload.translation?.status !== 'available') throw new Error('Translation unavailable');
      const record = readerTranslationResultSchema.parse(payload.translation);
      if (controller.signal.aborted) return;
      if (record.id !== id) throw new Error('Translation result ID mismatch');
      setAvailable((current) =>
        current.map((edition) => {
          if (edition.id === id) {
            return {
              ...edition,
              isCanonical: record.isCanonical,
              origin: record.origin,
              hasWarnings: record.hasWarnings,
              completedAt: record.completedAt ?? edition.completedAt,
            };
          }
          return record.isCanonical && edition.isCanonical
            ? { ...edition, isCanonical: false }
            : edition;
        })
      );
      setWarningsOpen(false);
      update((current) => fallbackMode ?? (current === 'both' ? 'both' : 'ko'), {
        ...record,
        canRepairLines:
          record.canRepairLines && !!sourceChecksum && record.sourceChecksum === sourceChecksum,
        translatedText: normalizeOptionalText(record.translatedText),
        translatedPreface: normalizeOptionalText(record.translatedPreface),
        translatedAfterword: normalizeOptionalText(record.translatedAfterword),
      });
    } catch {
      if (!controller.signal.aborted) {
        setFeedback({ tone: 'error', message: t('translation.loadFailed') });
      }
    } finally {
      if (resultLoad.current === controller) resultLoad.current = null;
    }
  }

  async function discardTranslation(translationId: string) {
    if (discarding.current) return;
    discarding.current = true;
    resultLoad.current?.abort();
    try {
      const res = await fetch(`/api/translations/episodes/${episodeId}/discard`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ translationId }),
      });
      if (!res.ok) {
        setFeedback({
          tone: 'error',
          message: await readErrorMessage(res, t('translation.discardFailed')),
        });
        return;
      }
      const remaining = available.filter((record) => record.id !== translationId);
      setAvailable((current) => current.filter((record) => record.id !== translationId));
      dismiss(translationId);
      setFeedback({ tone: 'info', message: t('translation.discardSuccess') });
      if (translation?.id === translationId) {
        update('ja', null);
        if (remaining[0]) {
          await openTranslation(remaining[0].id, mode);
        }
      }
    } catch {
      setFeedback({ tone: 'error', message: t('translation.discardFailed') });
    } finally {
      discarding.current = false;
    }
  }

  return (
    <>
      <div className="mx-auto flex max-w-6xl items-center justify-between gap-1 px-1.5 py-1.5 sm:gap-2 sm:px-6">
        {previousControl}
        <div className="flex min-w-0 items-center gap-1 sm:gap-2">
          <div className="flex min-w-0 items-center gap-1 sm:gap-2">
            <div className="flex shrink-0 rounded-full border border-border p-0.5">
              <button
                type="button"
                onClick={() => handleToggle('ja')}
                aria-pressed={mode === 'ja'}
                className={`min-h-9 min-w-6 rounded-full px-1.5 text-xs font-medium transition-colors sm:min-h-0 sm:px-3 sm:py-1 ${
                  mode === 'ja'
                    ? 'bg-surface-strong text-foreground'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                JA
              </button>
              <button
                type="button"
                onClick={() => handleToggle('ko')}
                disabled={!translation?.translatedText}
                aria-pressed={mode === 'ko'}
                className={`min-h-9 min-w-6 rounded-full px-1.5 text-xs font-medium transition-colors sm:min-h-0 sm:px-3 sm:py-1 ${
                  mode === 'ko'
                    ? 'bg-surface-strong text-foreground'
                    : translation?.translatedText
                      ? 'text-muted hover:text-foreground'
                      : 'cursor-not-allowed text-muted/30'
                }`}
              >
                KO
              </button>
              <button
                type="button"
                onClick={() => handleToggle('both')}
                disabled={!hasTranslation}
                title={t('translation.bilingual')}
                aria-pressed={mode === 'both'}
                className={`inline-flex min-h-9 min-w-6 items-center gap-1 rounded-full px-1.5 text-xs font-medium transition-colors sm:min-h-0 sm:px-3 sm:py-1 ${
                  mode === 'both'
                    ? 'bg-surface-strong text-foreground'
                    : hasTranslation
                      ? 'text-muted hover:text-foreground'
                      : 'cursor-not-allowed text-muted/30'
                }`}
              >
                JA·KO
              </button>
              {showWarning && (
                <button
                  type="button"
                  onClick={toggleWarnings}
                  aria-controls={
                    reviewMode || warningsOpen ? readerQualityBannerId(episodeId) : undefined
                  }
                  aria-expanded={reviewMode || warningsOpen}
                  aria-label={t('reader.qualityWarningTitle')}
                  title={t('reader.qualityWarningTitle')}
                  className="inline-flex min-h-9 w-7 items-center justify-center rounded-full text-warning hover:bg-warning/10 sm:min-h-0 sm:w-8"
                >
                  <TriangleAlert aria-hidden="true" className="size-4" />
                </button>
              )}
            </div>

            <div
              className="flex shrink-0 items-center sm:relative sm:min-w-0 sm:shrink"
              ref={modelMenuRef}
              onBlur={(event) => {
                if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) {
                  setModelMenuOpen(false);
                }
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Escape' || !modelMenuOpen) return;
                event.preventDefault();
                setModelMenuOpen(false);
                modelTriggerRef.current?.focus();
              }}
            >
              <button
                ref={modelTriggerRef}
                type="button"
                onClick={() => setModelMenuOpen(!modelMenuOpen)}
                aria-expanded={modelMenuOpen}
                aria-label={`${modelButtonLabel} ${shortModel}`}
                className={`inline-flex size-9 min-w-0 items-center justify-center rounded-full text-xs transition-colors min-[360px]:size-10 sm:h-8 sm:w-auto sm:gap-1.5 sm:px-3 ${
                  hasTranslation
                    ? 'border border-border text-muted hover:bg-surface-strong hover:text-foreground'
                    : 'border border-accent/35 bg-accent/10 font-medium text-accent hover:bg-accent/15'
                }`}
                title={`${modelButtonLabel} · ${displayModel}`}
              >
                <Languages aria-hidden="true" className="size-4 sm:hidden" />
                <span className="hidden whitespace-nowrap sm:inline">{modelButtonLabel}</span>
                <span className="hidden truncate sm:inline">{shortModel}</span>
                <ChevronDown
                  aria-hidden="true"
                  className={`hidden size-3 shrink-0 transition-transform sm:block ${modelMenuOpen ? 'rotate-180' : ''}`}
                />
              </button>

              {modelMenuOpen && (
                <div
                  role="group"
                  aria-label={t('translation.currentModel')}
                  className="absolute inset-x-3 top-full z-30 mt-2 max-h-[calc(100dvh-7rem)] space-y-1 overflow-y-auto overscroll-contain rounded-lg border border-border bg-surface p-1.5 shadow-pop sm:inset-x-auto sm:right-0 sm:mt-1 sm:max-h-[min(24rem,60dvh)] sm:w-64"
                >
                  {requestModels.map((modelName) => (
                    <button
                      key={modelName}
                      type="button"
                      onClick={() => {
                        setModelMenuOpen(false);
                        void requestTranslation(modelName);
                      }}
                      disabled={busy}
                      className={`flex w-full items-center gap-1.5 rounded-md px-3 py-2 text-left text-xs text-accent transition-colors disabled:opacity-50 ${
                        modelName === configuredModel
                          ? 'bg-accent/10 font-medium hover:bg-accent/15'
                          : 'hover:bg-surface-strong'
                      }`}
                      title={modelName}
                    >
                      <span className="shrink-0">
                        {t(hasTranslation ? 'translation.retranslate' : 'translation.translate')}
                      </span>
                      <span className="truncate">{modelName.split('/').pop() ?? modelName}</span>
                    </button>
                  ))}
                  <div className="border-t border-border" />

                  <div className="rounded-md border border-border bg-background px-3 py-2 text-xs text-muted">
                    <div>{t('translation.currentModel')}</div>
                    <div className="mt-1 truncate text-foreground" title={displayModel}>
                      {displayModel}
                    </div>
                  </div>

                  {available.length > 0 ? (
                    available.map((tr) => {
                      const isActive = tr.id === translation?.id;

                      return (
                        <div
                          key={tr.id}
                          className={`flex items-center gap-1 rounded-md px-1 py-1 ${
                            isActive ? 'bg-surface-strong' : ''
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => openTranslation(tr.id)}
                            className={`flex min-w-0 flex-1 items-center justify-between rounded-md px-2 py-2 text-left text-xs transition-colors ${
                              isActive
                                ? 'text-foreground'
                                : 'text-muted hover:bg-surface-strong hover:text-foreground'
                            }`}
                            title={tr.modelName}
                          >
                            <EditionDetails edition={tr} locale={locale} />
                            {isActive && (
                              <span aria-hidden="true" className="ml-2 shrink-0 text-accent">
                                &#10003;
                              </span>
                            )}
                          </button>
                          {translation && !isActive && (
                            <Link
                              href={readerHref(episodeId, {
                                primary: translation.id,
                                compare: tr.id,
                                review,
                              })}
                              className="rounded-md px-2 py-2 text-xs text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
                              aria-label={t('reader.compareWithActive')}
                              title={t('reader.compareWithActive')}
                            >
                              <span aria-hidden="true">vs</span>
                            </Link>
                          )}
                          <button
                            type="button"
                            onClick={() => {
                              setModelMenuOpen(false);
                              setPendingDiscardId(tr.id);
                            }}
                            className="rounded-md px-2 py-2 text-xs text-error transition-colors hover:bg-error/5"
                            title={t('translation.discardSingle')}
                          >
                            {t('translation.discardShort')}
                          </button>
                        </div>
                      );
                    })
                  ) : (
                    <p className="px-3 py-2 text-xs text-muted">
                      {t('translation.noSavedTranslations')}
                    </p>
                  )}

                  <div className="border-t border-border" />

                  <SemanticAuditTrigger
                    className="block w-full rounded-md px-3 py-2 text-left text-xs text-accent transition-colors hover:bg-surface-strong"
                    focusTarget={modelTriggerRef}
                    onOpen={() => setModelMenuOpen(false)}
                  />
                  <Link
                    href="/settings?section=translation"
                    className="block rounded-md px-3 py-2 text-xs text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
                  >
                    {t('translation.openSettings')}
                  </Link>
                </div>
              )}
            </div>
          </div>
          {children}
        </div>
        {nextControl}
      </div>
      <TranslationAttemptStatus
        attempt={attempt}
        submittingModel={submittingModel}
        reconnecting={reconnecting}
        selectedId={translation?.id}
        readingModel={language === 'ko' ? translation?.modelName : undefined}
        busy={busy}
        onOpen={(id) => void openTranslation(id)}
        onRetry={(modelName) =>
          void requestTranslation(requestModels.includes(modelName) ? modelName : configuredModel)
        }
      />
      <div
        role="status"
        className={feedback ? 'mx-auto max-w-6xl px-3 pb-2 text-xs sm:px-6' : 'sr-only'}
      >
        <p className={feedback?.tone === 'error' ? 'text-error' : 'text-muted'}>
          {feedback?.message}
        </p>
      </div>

      <Dialog
        open={pendingDiscardId !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDiscardId(null);
        }}
      >
        <DialogContent>
          <DialogTitle>{t('reader.confirmDiscardTitle')}</DialogTitle>
          <DialogDescription>{t('translation.confirmDiscardSingle')}</DialogDescription>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="soft" size="sm" onClick={() => setPendingDiscardId(null)}>
              {t('reader.cancel')}
            </Button>
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                const targetId = pendingDiscardId;
                setPendingDiscardId(null);
                if (targetId) void discardTranslation(targetId);
              }}
            >
              {t('reader.confirmDiscardAction')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

async function readErrorMessage(response: Response, fallback: string) {
  try {
    const data = await response.json();
    if (typeof data.error === 'string' && data.error.length > 0) {
      return data.error;
    }
  } catch {}

  return fallback;
}
