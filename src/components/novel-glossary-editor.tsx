'use client';

import { ChevronDown } from 'lucide-react';
import { useState, useEffect, useCallback, useRef } from 'react';
import { useTranslation } from '@/lib/i18n/client';
import { watchJob } from '@/lib/http/watch-job';
import type { GlossaryEntry } from './glossary-editor-types';
import { GlossaryEntriesTable } from './glossary-entries-table';
import { StyleGuideSection } from './style-guide-section';

interface Props {
  novelId: string;
  initiallyOpen?: boolean;
}

type GlossaryJobResult = {
  entriesImported?: number | null;
  processed?: number;
  proposed?: number;
  excluded?: number;
  missingEvidence?: number;
  stale?: number;
};

export function NovelGlossaryEditor({ novelId, initiallyOpen = false }: Props) {
  const { t } = useTranslation();

  const [expanded, setExpanded] = useState(false);
  const open = initiallyOpen || expanded;

  const [entries, setEntries] = useState<GlossaryEntry[]>([]);
  const [entriesLoading, setEntriesLoading] = useState(false);
  const entriesRequest = useRef(0);
  const [pendingSuggestionsCount, setPendingSuggestionsCount] = useState(0);

  const [extraction, setExtraction] = useState<{
    kind: 'bootstrap' | 'translated';
    jobId?: string;
  } | null>(null);
  const [regenerationId, setRegenerationId] = useState<string | null>(null);
  const [regenerationPending, setRegenerationPending] = useState(false);
  const [regenerationModel, setRegenerationModel] = useState<'deepseek' | 'muse'>('deepseek');
  const [regenerationModels, setRegenerationModels] = useState({ deepseek: false, muse: false });
  const regenerationPath = `/api/novels/${novelId}/glossary/regenerate`;

  const [toast, setToast] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const [glossary, setGlossary] = useState<string | null>(null);

  const showToast = useCallback((message: string, type: 'success' | 'error') => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    setToast({ message, type });
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => () => clearTimeout(toastTimer.current), []);

  const syncEntries = useCallback((next: GlossaryEntry[]) => {
    setEntries(next);
    setPendingSuggestionsCount(next.filter((entry) => entry.status === 'suggested').length);
  }, []);

  const loadEntries = useCallback(
    async (signal?: AbortSignal) => {
      const request = ++entriesRequest.current;
      setEntriesLoading(true);
      try {
        const res = await fetch(`/api/novels/${novelId}/glossary/entries`, { signal });
        if (!res.ok) throw new Error('Failed to load entries');
        const data = await res.json();
        if (signal?.aborted || request !== entriesRequest.current) return false;
        syncEntries(data.entries ?? []);
        return true;
      } catch {
        if (
          request === entriesRequest.current &&
          (!signal?.aborted || signal.reason?.name === 'TimeoutError')
        ) {
          showToast(t('glossary.entriesLoadFailed'), 'error');
        }
        return false;
      } finally {
        if (request === entriesRequest.current) setEntriesLoading(false);
      }
    },
    [novelId, showToast, syncEntries, t]
  );

  useEffect(() => {
    if (open) return;
    const controller = new AbortController();
    fetch(`/api/novels/${novelId}/glossary/entries?status=suggested`, {
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data) return;
        setPendingSuggestionsCount(Array.isArray(data.entries) ? data.entries.length : 0);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [novelId, open]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(`/api/novels/${novelId}/glossary`, { signal: controller.signal })
      .then((res) => {
        if (!res.ok) throw new Error('Could not load translation notes');
        return res.json();
      })
      .then((data) => {
        if (controller.signal.aborted) return;
        setGlossary(data.glossary ?? '');
        if (typeof data.activeJob?.id === 'string') {
          setExtraction((current) => current ?? { kind: 'translated', jobId: data.activeJob.id });
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) showToast(t('glossary.notesLoadFailed'), 'error');
      });
    return () => controller.abort();
  }, [novelId, showToast, t]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void loadEntries(controller.signal);
    return () => controller.abort();
  }, [open, loadEntries]);

  async function extractEntries(kind: 'bootstrap' | 'translated') {
    setExtraction({ kind });
    const path = `/api/novels/${novelId}/glossary${kind === 'bootstrap' ? '/bootstrap' : ''}`;
    try {
      const res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || typeof data.jobId !== 'string') {
        showToast(
          t(kind === 'bootstrap' ? 'glossary.bootstrapFailed' : 'glossary.extractionFailed'),
          'error'
        );
        setExtraction(null);
        return;
      }
      setExtraction({ kind, jobId: data.jobId });
    } catch {
      showToast(t('glossary.networkError'), 'error');
      setExtraction(null);
    }
  }

  const extractionJobId = extraction?.jobId;
  const extractionKind = extraction?.kind;
  useEffect(() => {
    if (!extractionJobId) return;

    return watchJob<GlossaryJobResult>({
      id: extractionJobId,
      intervalMs: 5000,
      startImmediately: true,
      visibleOnly: true,
      onSnapshot: async (outcome, signal) => {
        if (outcome && outcome.status !== 'completed' && outcome.status !== 'failed') return;
        if (outcome?.status === 'completed') {
          const loaded = await loadEntries(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
          if (signal.aborted) return;
          if (loaded) {
            showToast(
              t('glossary.extractionResult', { count: outcome.result?.entriesImported ?? 0 }),
              'success'
            );
          }
        } else {
          showToast(
            t(
              extractionKind === 'bootstrap'
                ? 'glossary.bootstrapFailed'
                : 'glossary.extractionFailed'
            ),
            'error'
          );
        }
        setExtraction(null);
      },
    });
  }, [extractionJobId, extractionKind, loadEntries, showToast, t]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetch(regenerationPath, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (controller.signal.aborted || !data?.models) return;
        setRegenerationModels(data.models);
        setRegenerationModel((current) =>
          data.models[current] ? current : data.models.deepseek ? 'deepseek' : 'muse'
        );
        if (typeof data.jobId === 'string') setRegenerationId(data.jobId);
      })
      .catch(() => {});
    return () => controller.abort();
  }, [open, regenerationPath]);

  const regenerate = useCallback(
    async (entryId?: string) => {
      setRegenerationPending(true);
      try {
        const response = await fetch(regenerationPath, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model: regenerationModel, entryId }),
          signal: AbortSignal.timeout(10_000),
        });
        const receipt = await response.json();
        if (typeof receipt.jobId !== 'string')
          throw new Error('Glossary regeneration was not queued');
        setRegenerationId(receipt.jobId);
      } catch {
        showToast(t('glossary.regenerationFailed'), 'error');
      } finally {
        setRegenerationPending(false);
      }
    },
    [regenerationModel, regenerationPath, showToast, t]
  );

  useEffect(() => {
    if (!regenerationId) return;
    return watchJob<GlossaryJobResult>({
      id: regenerationId,
      intervalMs: 3000,
      startImmediately: true,
      visibleOnly: true,
      onSnapshot: async (outcome, signal) => {
        if (outcome && outcome.status !== 'completed' && outcome.status !== 'failed') return;
        if (outcome?.status === 'completed') {
          const loaded = await loadEntries(AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
          if (signal.aborted) return;
          if (loaded)
            showToast(
              t('glossary.regenerationResult', {
                processed: outcome.result?.processed ?? 0,
                proposed: outcome.result?.proposed ?? 0,
                excluded: outcome.result?.excluded ?? 0,
                missing: outcome.result?.missingEvidence ?? 0,
                stale: outcome.result?.stale ?? 0,
              }),
              'success'
            );
        } else {
          showToast(t('glossary.regenerationFailed'), 'error');
        }
        setRegenerationId(null);
      },
    });
  }, [loadEntries, regenerationId, showToast, t]);

  const regenerationAvailable = regenerationModels.deepseek || regenerationModels.muse;
  const regenerating = regenerationPending || Boolean(regenerationId);

  const heading = (
    <div className="min-w-0">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-medium">{t('glossary.title')}</h2>
        {pendingSuggestionsCount > 0 && (
          <span className="rounded-full bg-accent/15 px-2 py-0.5 text-xs font-medium text-accent">
            {t('glossary.pendingSuggestions', { count: pendingSuggestionsCount })}
          </span>
        )}
      </div>
      <p className="text-xs text-muted">{t('glossary.subtitle')}</p>
    </div>
  );

  return (
    <section className="surface-card space-y-3 rounded-xl p-6">
      {toast && (
        <div
          role={toast.type === 'error' ? 'alert' : 'status'}
          className={`fixed inset-x-4 bottom-4 z-50 max-w-sm rounded-lg sm:left-auto px-4 py-2 text-sm shadow-pop transition-all ${
            toast.type === 'error'
              ? 'bg-error text-error-contrast'
              : 'bg-accent/90 text-accent-contrast'
          }`}
        >
          {toast.message}
        </div>
      )}

      {initiallyOpen ? (
        heading
      ) : (
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-3 text-left"
        >
          {heading}
          <ChevronDown
            aria-hidden="true"
            className={`size-4 shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      )}

      {open && (
        <div className="space-y-6 pt-2">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => void extractEntries('bootstrap')}
              disabled={extraction !== null || regenerating}
              className="btn-pill btn-secondary px-3 py-2 text-xs"
              title={t('glossary.bootstrapHint')}
            >
              {t(
                extractionKind === 'bootstrap' ? 'glossary.extracting' : 'glossary.bootstrapFromJa'
              )}
            </button>
            <button
              type="button"
              onClick={() => void extractEntries('translated')}
              disabled={extraction !== null || regenerating || glossary === null}
              className="btn-pill btn-secondary px-3 py-2 text-xs"
            >
              {t(
                extractionKind === 'translated'
                  ? 'glossary.extracting'
                  : 'glossary.extractFromTranslations'
              )}
            </button>
          </div>

          {regenerationAvailable && entries.length > 0 ? (
            <div className="flex flex-wrap items-end gap-2 rounded-lg border border-border bg-surface p-3">
              <label className="grid min-w-0 gap-1 text-xs text-muted">
                {t('glossary.regenerationModel')}
                <select
                  className="rounded-md border border-border bg-background px-2 py-2 text-sm text-foreground"
                  value={regenerationModel}
                  disabled={regenerating}
                  onChange={(event) =>
                    setRegenerationModel(event.target.value === 'muse' ? 'muse' : 'deepseek')
                  }
                >
                  {regenerationModels.deepseek ? (
                    <option value="deepseek">DeepSeek Flash · high</option>
                  ) : null}
                  {regenerationModels.muse ? (
                    <option value="muse">Muse Spark · medium</option>
                  ) : null}
                </select>
              </label>
              <button
                type="button"
                className="btn-pill btn-secondary px-3 py-2 text-xs"
                disabled={regenerating || extraction !== null || pendingSuggestionsCount === 0}
                onClick={() => void regenerate()}
              >
                {regenerating ? t('glossary.regenerating') : t('glossary.regenerateSuggestions')}
              </button>
              <p className="basis-full text-xs text-muted">{t('glossary.regenerationHint')}</p>
            </div>
          ) : null}

          <GlossaryEntriesTable
            novelId={novelId}
            entries={entries}
            entriesLoading={entriesLoading}
            onEntriesChange={syncEntries}
            onReloadEntries={loadEntries}
            onRegenerateEntry={regenerationAvailable ? regenerate : undefined}
            regenerating={regenerating || extraction !== null}
            showToast={showToast}
          />

          <div className="border-t border-border" />

          <StyleGuideSection
            novelId={novelId}
            glossary={glossary}
            onGlossaryChange={setGlossary}
            showToast={showToast}
          />
        </div>
      )}
    </section>
  );
}
