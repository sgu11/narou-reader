'use client';

import { useEffect, useState } from 'react';
import { useTranslation } from '@/lib/i18n/client';
import type { TranslationAttempt } from '@/modules/translation/api/schemas';

const statusKeys = {
  queued: 'translation.jobQueued',
  processing: 'translation.jobProcessing',
  available: 'translation.jobReady',
  failed: 'translation.jobFailed',
} as const;

const failureKeys = {
  rate_limited: 'translation.jobRateLimited',
  cancelled: 'translation.jobCancelled',
  interrupted: 'translation.jobInterrupted',
  incomplete: 'translation.jobIncomplete',
  residue_rejected: 'work.repairRejected',
  residue_failed: 'work.repairFailed',
  translation_error: 'translation.jobError',
  missing: 'translation.jobMissing',
} as const;

export function TranslationAttemptStatus({
  attempt,
  submittingModel,
  reconnecting,
  selectedId,
  readingModel,
  busy,
  onOpen,
  onRetry,
}: {
  attempt: TranslationAttempt | null;
  submittingModel: string | null;
  reconnecting: boolean;
  selectedId?: string;
  readingModel?: string;
  busy: boolean;
  onOpen: (id: string) => void;
  onRetry: (modelName: string) => void;
}) {
  const { t } = useTranslation();
  const startedAt = !submittingModel && attempt?.status === 'processing' ? attempt.startedAt : null;
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    if (!startedAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [startedAt]);

  const model = submittingModel ?? attempt?.modelName;
  const status = submittingModel
    ? t('translation.jobSubmitting')
    : reconnecting
      ? t('translation.jobReconnecting')
      : attempt && t(statusKeys[attempt.status]);
  const failure = !submittingModel && attempt?.failure ? t(failureKeys[attempt.failure]) : null;
  const elapsed = startedAt && now ? Math.floor((now - Date.parse(startedAt)) / 1000) : 0;

  return (
    <div
      data-translation-status
      className={
        model
          ? 'mx-auto flex max-w-6xl flex-wrap items-center gap-x-3 gap-y-1 px-3 pb-2 text-xs sm:px-6'
          : 'sr-only'
      }
    >
      {model && readingModel && (submittingModel || attempt?.id !== selectedId) && (
        <span className="min-w-0 break-all text-muted" title={readingModel}>
          {t('translation.jobReadingModel', {
            model: readingModel.split('/').pop() ?? readingModel,
          })}
        </span>
      )}
      <p role="status" className={failure ? 'min-w-0 text-error' : 'min-w-0 text-muted'}>
        {model && (
          <>
            <span title={model} className="break-all font-medium">
              {model.split('/').pop()}
            </span>
            {' · '}
            {status}
            {failure && ` · ${failure}`}
          </>
        )}
      </p>
      {elapsed >= 10 && (
        <span className="tabular-nums text-muted">
          {elapsed < 60
            ? t('translation.jobElapsedSeconds', { seconds: elapsed })
            : t('translation.jobElapsedMinutes', {
                minutes: Math.floor(elapsed / 60),
                seconds: elapsed % 60,
              })}
        </span>
      )}
      {!submittingModel && attempt?.status === 'available' && attempt.id !== selectedId && (
        <button
          type="button"
          className="btn-pill btn-secondary py-1 text-xs"
          onClick={() => onOpen(attempt.id)}
        >
          {t('translation.jobOpen')}
        </button>
      )}
      {!submittingModel &&
        attempt?.status === 'failed' &&
        attempt.failure !== 'residue_rejected' &&
        attempt.failure !== 'residue_failed' && (
          <button
            type="button"
            disabled={busy}
            className="btn-pill btn-secondary py-1 text-xs disabled:opacity-50"
            onClick={() => onRetry(attempt.modelName)}
          >
            {t('translation.jobRetry')}
          </button>
        )}
    </div>
  );
}
