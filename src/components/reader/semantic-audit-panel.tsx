'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ComponentProps,
  type RefObject,
} from 'react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { watchJob } from '@/lib/http/watch-job';
import { useTranslation } from '@/lib/i18n/client';
import { lineRepairResultSchema, type LineRepairResult } from '@/modules/reader/api/schemas';
import { readerLineKey, type ReaderLine } from '@/modules/reader/domain/warning-lines';
import type { SemanticAuditSnapshot } from '@/modules/translation/application/semantic-audit-jobs';
import { ReaderModeProvider, useReaderMode } from './reader-mode';
import { getVisibleReaderText } from './reader-paragraphs';

interface AuditDialogState {
  editionId: string;
  modelName: string;
  open: boolean;
  returnFocus: HTMLButtonElement;
  jumpToLine?: (position: ReaderLine) => void;
}

const AuditContext = createContext<{
  canAudit: boolean;
  reviewMode: boolean;
  open: (button: HTMLButtonElement, jumpToLine?: AuditDialogState['jumpToLine']) => void;
} | null>(null);

export function SemanticAuditReaderProvider({
  reviewMode,
  children,
  ...reader
}: ComponentProps<typeof ReaderModeProvider> & { reviewMode: boolean }) {
  return (
    <ReaderModeProvider {...reader}>
      <SemanticAuditPanel episodeId={reader.episodeId} reviewMode={reviewMode}>
        {children}
      </SemanticAuditPanel>
    </ReaderModeProvider>
  );
}

export function SemanticAuditTrigger({
  className,
  jumpToLine,
  focusTarget,
  onOpen,
}: {
  className?: string;
  jumpToLine?: AuditDialogState['jumpToLine'];
  focusTarget?: RefObject<HTMLButtonElement | null>;
  onOpen?: () => void;
}) {
  const panel = useContext(AuditContext);
  const { t } = useTranslation();
  if (!panel?.canAudit || (jumpToLine && !panel.reviewMode)) return null;
  return (
    <button
      type="button"
      aria-haspopup="dialog"
      className={className}
      onClick={(event) => {
        panel.open(focusTarget?.current ?? event.currentTarget, jumpToLine);
        onOpen?.();
      }}
    >
      {t('reader.semanticAuditTitle')}
    </button>
  );
}

function SemanticAuditPanel({
  episodeId,
  reviewMode,
  children,
}: {
  episodeId: string;
  reviewMode: boolean;
  children: React.ReactNode;
}) {
  const { translation, publishLineRepair: applyRepairedEdition } = useReaderMode();
  const [dialog, setDialog] = useState<AuditDialogState | null>(null);
  const canAudit = !!(
    translation?.translatedText &&
    translation.isCanonical &&
    translation.canRepairLines
  );

  function close() {
    setDialog((current) => current && { ...current, open: false });
  }

  function jumpToLine(line: number) {
    const position = { section: 'body', line } as const;
    close();
    if (dialog?.jumpToLine) {
      dialog.jumpToLine(position);
    } else {
      requestAnimationFrame(() => {
        getVisibleReaderText(episodeId)
          ?.querySelector<HTMLElement>(`[data-reader-line="${readerLineKey(position)}"]`)
          ?.scrollIntoView?.({
            block: 'center',
            behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
              ? 'instant'
              : 'smooth',
          });
      });
    }
  }

  return (
    <AuditContext.Provider
      value={{
        canAudit,
        reviewMode,
        open: (returnFocus, jump) => {
          if (translation && canAudit)
            setDialog({
              editionId: translation.id,
              modelName: translation.modelName,
              open: true,
              returnFocus,
              jumpToLine: jump,
            });
        },
      }}
    >
      {children}
      {dialog && (
        <SemanticAuditDialog
          key={dialog.editionId}
          episodeId={episodeId}
          dialog={dialog}
          editionChanged={translation?.id !== dialog.editionId || !canAudit}
          onClose={close}
          onJump={jumpToLine}
          onApplied={(result) => applyRepairedEdition(dialog.editionId, dialog.modelName, result)}
        />
      )}
    </AuditContext.Provider>
  );
}

type Suggestion = SemanticAuditSnapshot['suggestions'][number];
type EditableSuggestion = Suggestion & { selected: boolean };

async function fetchAudit(endpoint: string, query: string, signal?: AbortSignal) {
  const response = await fetch(`${endpoint}?${query}`, { signal, cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('audit_lookup_failed');
  return (await response.json()) as SemanticAuditSnapshot;
}

function editableSuggestions(snapshot: SemanticAuditSnapshot | null): EditableSuggestion[] {
  return snapshot?.suggestions.map((suggestion) => ({ ...suggestion, selected: true })) ?? [];
}

function SemanticAuditDialog({
  episodeId,
  dialog,
  editionChanged,
  onClose,
  onJump,
  onApplied,
}: {
  episodeId: string;
  dialog: AuditDialogState;
  editionChanged: boolean;
  onClose: () => void;
  onJump: (line: number) => void;
  onApplied: (result: LineRepairResult) => void;
}) {
  const { t } = useTranslation();
  const [audit, setAudit] = useState<SemanticAuditSnapshot | null>(null);
  const [patches, setPatches] = useState<EditableSuggestion[]>([]);
  const [loading, setLoading] = useState(true);
  const [progress, setProgress] = useState<{ processed: number; total: number } | null>(null);
  const [action, setAction] = useState<'start' | 'apply' | null>(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [staleResponse, setStaleResponse] = useState(false);
  const endpoint = `/api/translations/episodes/${episodeId}/semantic-audit`;
  const { editionId, open } = dialog;
  const stale = editionChanged || audit?.stale || staleResponse;
  const pendingId =
    !stale && (audit?.status === 'queued' || audit?.status === 'running') ? audit.jobId : null;

  useEffect(() => {
    const controller = new AbortController();
    fetchAudit(endpoint, `editionId=${editionId}`, controller.signal)
      .then((latest) => {
        if (controller.signal.aborted) return;
        setAudit(latest);
        setPatches(editableSuggestions(latest));
        setLoading(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setError('audit_lookup_failed');
        setLoading(false);
      });
    return () => controller.abort();
  }, [endpoint, editionId]);

  useEffect(() => {
    if (!pendingId || !open) return;
    return watchJob<{ processed: number | null; total: number | null }>({
      id: pendingId,
      intervalMs: 1_500,
      visibleOnly: true,
      startImmediately: true,
      onSnapshot: async (job, signal) => {
        if (job?.status === 'queued' || job?.status === 'running') {
          const processed = job.result?.processed;
          const total = job.result?.total;
          if (processed != null && total != null && total > 0) setProgress({ processed, total });
          setAudit(
            (current) =>
              current && { ...current, status: job.status === 'queued' ? 'queued' : 'running' }
          );
          return;
        }
        try {
          const latest = await fetchAudit(endpoint, `jobId=${pendingId}`, signal);
          if (signal.aborted) return;
          setAudit(latest);
          setPatches(editableSuggestions(latest));
          if (!latest) setError('audit_lookup_failed');
        } catch {
          if (signal.aborted) return;
          setAudit(null);
          setError('audit_lookup_failed');
        }
      },
    });
  }, [endpoint, open, pendingId]);

  async function submit(path: string, input: object) {
    const response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (response.status === 429) throw new Error('rate_limited');
    const receipt = await response.json();
    if (!response.ok)
      throw new Error(typeof receipt.error === 'string' ? receipt.error : 'request_failed');
    return receipt;
  }

  const selected = patches.filter(({ selected }) => selected);
  const invalidSelection = selected.some(
    ({ before, after }) =>
      !after.trim() || after.trim() === before.trim() || /[\r\n\u0000\u2028\u2029]/u.test(after)
  );

  async function start(force: boolean) {
    setAction('start');
    setError(null);
    setProgress(null);
    try {
      const { jobId } = await submit(endpoint, { editionId, force });
      const latest = await fetchAudit(endpoint, `jobId=${jobId}`);
      if (!latest) throw new Error('audit_lookup_failed');
      setAudit(latest);
      setPatches(editableSuggestions(latest));
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setAction(null);
    }
  }

  async function apply() {
    if (!audit || !selected.length || invalidSelection || stale) return;
    setAction('apply');
    setError(null);
    try {
      const receipt = lineRepairResultSchema.parse(
        await submit(`${endpoint}/apply`, {
          jobId: audit.jobId,
          patches: selected.map(({ line, before, after }) => ({ line, before, after })),
        })
      );
      setApplied(selected.length);
      onApplied(receipt);
    } catch (failure) {
      handleFailure(failure);
    } finally {
      setAction(null);
    }
  }

  function handleFailure(failure: unknown) {
    const code = failure instanceof Error ? failure.message : '';
    if (code === 'stale_edition' || code === 'stale_line') setStaleResponse(true);
    else setError(code);
  }

  function edit(line: number, change: Partial<Pick<EditableSuggestion, 'after' | 'selected'>>) {
    setPatches((current) =>
      current.map((patch) => (patch.line === line ? { ...patch, ...change } : patch))
    );
  }

  const reviewReady = audit?.status === 'completed' && !stale && applied === null;
  const canStart = !loading && !pendingId && !stale && applied === null;
  const retry = audit?.status === 'failed';
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && action !== 'apply') onClose();
      }}
    >
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] w-[min(calc(100vw-2rem),42rem)] flex-col"
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          dialog.returnFocus.focus({ preventScroll: true });
        }}
      >
        <header className="shrink-0">
          <DialogTitle>{t('reader.semanticAuditTitle')}</DialogTitle>
          <DialogDescription>{t('reader.semanticAuditDescription')}</DialogDescription>
        </header>
        <div className="my-3 min-h-0 space-y-3 overflow-y-auto overscroll-contain text-sm">
          {audit?.modelName && (
            <p className="break-words text-xs text-secondary">
              {t('reader.semanticAuditModel', { model: audit.modelName })}
            </p>
          )}
          {loading || action === 'start' ? (
            <p role="status">{t('reader.semanticAuditLoading')}</p>
          ) : applied !== null ? (
            <p role="status" className="text-accent">
              {t('reader.semanticAuditApplied', { count: applied })}
            </p>
          ) : stale ? (
            <p role="alert">{t('reader.semanticAuditStale')}</p>
          ) : pendingId ? (
            <p role="status">
              {audit?.status === 'queued'
                ? t('reader.semanticAuditQueued')
                : progress
                  ? t('reader.semanticAuditProgress', progress)
                  : t('reader.semanticAuditRunning')}
            </p>
          ) : retry ? (
            <p role="alert">{t('reader.semanticAuditFailed')}</p>
          ) : reviewReady && patches.length === 0 ? (
            <p role="status">{t('reader.semanticAuditEmpty')}</p>
          ) : null}
          {reviewReady && audit.checkedLines < audit.totalLines && (
            <p className="text-xs text-secondary">
              {t('reader.semanticAuditCoverage', {
                checked: audit.checkedLines,
                total: audit.totalLines,
              })}
            </p>
          )}
          {error && (
            <p role="alert" className="text-error">
              {t(
                error === 'active_translation'
                  ? 'reader.semanticAuditBusy'
                  : error === 'unaligned' || error === 'unsupported'
                    ? 'reader.semanticAuditUnavailable'
                    : error === 'invalid_replacement'
                      ? 'reader.semanticAuditInvalidPatch'
                      : error === 'rate_limited'
                        ? 'reader.semanticAuditRateLimited'
                        : 'reader.semanticAuditFailed'
              )}
            </p>
          )}
          {reviewReady &&
            patches.map(({ line, source, before, after, reason, category, selected }) => (
              <section key={line} className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="flex items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      checked={selected}
                      disabled={!!action}
                      onChange={(event) => edit(line, { selected: event.target.checked })}
                    />
                    {t('reader.semanticAuditLine', { line })}
                  </label>
                  <span className="rounded-full bg-accent/10 px-2 py-1 text-xs text-accent">
                    {t(`reader.semanticAuditCategory.${category}`)}
                  </span>
                  <Button variant="soft" size="sm" disabled={!!action} onClick={() => onJump(line)}>
                    {t('reader.semanticAuditJump')}
                  </Button>
                </div>
                <p className="break-words text-secondary" lang="ko">
                  {reason}
                </p>
                <div className="space-y-1 rounded-md bg-surface-strong p-2 [overflow-wrap:anywhere]">
                  <p className="whitespace-pre-wrap font-jp" lang="ja">
                    {source}
                  </p>
                  <p className="whitespace-pre-wrap" lang="ko">
                    {before}
                  </p>
                </div>
                <label className="block space-y-1 text-xs text-secondary">
                  <span>{t('reader.semanticAuditProposed', { line })}</span>
                  <textarea
                    lang="ko"
                    rows={2}
                    value={after}
                    disabled={!!action}
                    onChange={(event) => edit(line, { after: event.target.value })}
                    className="block w-full rounded-md border border-border bg-background p-2 text-sm text-foreground"
                  />
                </label>
              </section>
            ))}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button variant="soft" size="sm" onClick={onClose} disabled={action === 'apply'}>
            {t('reader.semanticAuditClose')}
          </Button>
          {canStart && (!audit || retry || reviewReady) && (
            <Button
              variant="soft"
              size="sm"
              disabled={!!action}
              onClick={() => void start(!!audit)}
            >
              {t(
                retry
                  ? 'reader.semanticAuditRetry'
                  : audit
                    ? 'reader.semanticAuditRerun'
                    : 'reader.semanticAuditStart'
              )}
            </Button>
          )}
          {reviewReady && patches.length > 0 && (
            <Button
              variant="solid"
              size="sm"
              disabled={!!action || selected.length === 0 || invalidSelection}
              onClick={() => void apply()}
            >
              {t(
                action === 'apply' ? 'reader.semanticAuditApplying' : 'reader.semanticAuditApply',
                { count: selected.length }
              )}
            </Button>
          )}
        </footer>
      </DialogContent>
    </Dialog>
  );
}
