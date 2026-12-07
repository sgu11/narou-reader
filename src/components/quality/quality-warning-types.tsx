'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/lib/i18n/client';
import type { WarningSummaryRow } from '@/modules/translation/application/quality-warnings-aggregation';
import type { NovelPunctuationCleanupSummary } from '@/modules/translation/application/cleanup-novel-punctuation';
import type { NovelGlossaryRepairReceipt } from '@/modules/translation/application/glossary-repair-jobs';
import type { NovelQualityRescanSummary } from '@/modules/translation/application/rescan-novel-quality';
import type { NovelResidueRepairSummary } from '@/modules/translation/application/queue-novel-residue-repairs';

type WarningAction = {
  kind: 'scan' | 'repair' | 'retranslate' | 'cleanup-punctuation' | 'repair-glossary';
  code: string;
  label: string;
};
type Action = WarningAction | { kind: 'rescan'; code?: never };
type Result = { code?: string; status: string; error?: string; queued?: number };

const RESIDUE = 'UNTRANSLATED_SEGMENTS';
const infoActions = {
  JAPANESE_PUNCTUATION_LEAK: {
    kind: 'cleanup-punctuation',
    label: 'quality.cleanupPunctuation',
    confirm: 'quality.cleanupPunctuationConfirm',
  },
  GLOSSARY_MISMATCH: {
    kind: 'repair-glossary',
    label: 'quality.repairGlossary',
    confirm: 'quality.repairGlossaryConfirm',
  },
} as const;

function infoAction(code?: string) {
  if (code === 'JAPANESE_PUNCTUATION_LEAK' || code === 'GLOSSARY_MISMATCH')
    return infoActions[code];
}

export function QualityWarningTypes({
  novelId,
  rows,
  selectedCode,
}: {
  novelId: string;
  rows: (WarningSummaryRow & { label: string })[];
  selectedCode?: string;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [confirmation, setConfirmation] = useState<WarningAction | null>(null);
  const [pending, setPending] = useState<Action | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const qualityPath = `/novels/${novelId}/quality`;

  async function submit(action: Action) {
    if (pending) return;
    setConfirmation(null);
    setPending(action);
    setResult(null);
    const { code, kind } = action;
    const paths = {
      rescan: 'quality/rescan',
      scan: 'residue/scan',
      repair: 'residue/repair?scope=flagged',
      retranslate: `quality/retranslate?code=${encodeURIComponent(code ?? '')}`,
      'cleanup-punctuation': 'quality/cleanup-punctuation',
      'repair-glossary': 'quality/repair-glossary',
    };
    try {
      const response = await fetch(`/api/novels/${novelId}/${paths[kind]}`, { method: 'POST' });
      if (response.status === 409) {
        const conflict = await response.json().catch(() => null);
        const activeSession = kind === 'retranslate' || conflict?.code === 'active_session';
        setResult({
          code,
          status: '',
          error: t(activeSession ? 'quality.batchActiveSession' : 'quality.batchBusy'),
        });
        return;
      }
      if (!response.ok) throw new Error('Quality action failed');
      if (kind === 'rescan') {
        const receipt: NovelQualityRescanSummary = await response.json();
        setResult({ status: t('quality.rescanComplete', { ...receipt }) });
        router.refresh();
      } else if (kind === 'cleanup-punctuation') {
        const { updated, cleared }: NovelPunctuationCleanupSummary = await response.json();
        setResult({ status: t('quality.cleanupPunctuationComplete', { updated, cleared }) });
        router.refresh();
      } else if (kind === 'repair-glossary') {
        const receipt: NovelGlossaryRepairReceipt = await response.json();
        setResult({
          code,
          queued: receipt.queued + receipt.alreadyQueued,
          status: t('quality.partialReceipt', {
            queued: receipt.queued,
            skipped: receipt.skippedUnrepairable,
            alreadyQueued: receipt.alreadyQueued,
          }),
        });
      } else if (kind === 'scan') {
        const { scanned, flagged } = await response.json();
        setResult({ code, status: t('quality.residueScanned', { scanned, flagged }) });
        router.refresh();
      } else if (kind === 'repair') {
        const receipt: NovelResidueRepairSummary = await response.json();
        setResult({
          code,
          queued: receipt.queued + receipt.alreadyQueued,
          status: t('quality.partialReceipt', {
            queued: receipt.queued,
            skipped: receipt.skippedUnrepairable,
            alreadyQueued: receipt.alreadyQueued,
          }),
          error:
            receipt.failed > 0 ? t('quality.partialFailure', { count: receipt.failed }) : undefined,
        });
      } else {
        const { queued } = await response.json();
        setResult({
          code,
          queued,
          status: queued > 0 ? t('work.queuedCount', { total: queued }) : t('quality.batchEmpty'),
        });
      }
    } catch {
      setResult({
        code,
        status: '',
        error: t(
          kind === 'cleanup-punctuation'
            ? 'quality.cleanupPunctuationFailed'
            : 'quality.actionFailed'
        ),
      });
    } finally {
      setPending(null);
      if (kind === 'repair' || kind === 'retranslate' || kind === 'repair-glossary') {
        window.dispatchEvent(new Event('translation-queue-changed'));
      }
    }
  }

  const infoConfirmation = infoAction(confirmation?.code);

  return (
    <section className="surface-card space-y-3 rounded-xl p-4 sm:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-foreground">{t('quality.byCode')}</h2>
          <span className="text-xs text-muted">{t('quality.byCodeNote')}</span>
        </div>
        <button
          type="button"
          disabled={!!pending}
          className="btn-pill btn-secondary text-xs"
          onClick={() => void submit({ kind: 'rescan' })}
        >
          {t('quality.rescanAll')}
        </button>
      </div>
      {pending?.kind === 'rescan' && (
        <p role="status" className="text-xs text-secondary">
          {t('quality.rescanning')}
        </p>
      )}
      {result &&
        result.code === undefined &&
        (result.error ? (
          <p role="alert" className="text-xs text-error">
            {result.error}
          </p>
        ) : (
          <p role="status" className="text-xs text-secondary">
            {result.status}
          </p>
        ))}
      <ul className="divide-y divide-border/70 text-sm">
        {rows.map((row) => {
          const info = infoAction(row.code);
          return (
            <li key={row.code} className="space-y-2 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                <Link
                  href={
                    selectedCode === row.code
                      ? qualityPath
                      : `${qualityPath}?code=${encodeURIComponent(row.code)}`
                  }
                  aria-current={selectedCode === row.code ? 'page' : undefined}
                  className="flex min-h-8 min-w-0 flex-wrap items-center gap-x-2 text-foreground hover:text-accent aria-[current=page]:font-semibold"
                >
                  <span className="text-xs text-muted">
                    {t(
                      row.severity === 'error'
                        ? 'quality.errors'
                        : row.severity === 'warning'
                          ? 'quality.warnings'
                          : 'quality.info'
                    )}
                  </span>
                  <span>{row.label}</span>
                  <span className="font-mono text-xs text-muted num-vert">
                    {t('quality.countUnit', { count: row.count })}
                  </span>
                </Link>
                <div className="flex flex-wrap gap-2">
                  {info && row.count > 0 && (
                    <button
                      type="button"
                      disabled={!!pending}
                      className="btn-pill btn-secondary text-xs"
                      onClick={() => setConfirmation({ ...row, kind: info.kind })}
                    >
                      {t(info.label)}
                    </button>
                  )}
                  {row.code === RESIDUE && (
                    <button
                      type="button"
                      disabled={!!pending}
                      className="btn-pill btn-secondary text-xs"
                      onClick={() => void submit({ ...row, kind: 'scan' })}
                    >
                      {t('quality.residueScan')}
                    </button>
                  )}
                  {row.code === RESIDUE && row.count > 0 && row.severity !== 'info' && (
                    <button
                      type="button"
                      disabled={!!pending}
                      className="btn-pill btn-secondary text-xs"
                      onClick={() => setConfirmation({ ...row, kind: 'repair' })}
                    >
                      {t('quality.partialRepair')}
                    </button>
                  )}
                  {row.count > 0 && row.severity !== 'info' && (
                    <button
                      type="button"
                      disabled={!!pending}
                      className="btn-pill btn-secondary text-xs"
                      aria-label={t('quality.batchLabel', { type: row.label })}
                      onClick={() => setConfirmation({ ...row, kind: 'retranslate' })}
                    >
                      {t('quality.batchRetranslate')}
                    </button>
                  )}
                </div>
              </div>
              {pending?.code === row.code && (
                <p role="status" className="text-xs text-secondary">
                  {t(
                    pending.kind === 'scan'
                      ? 'quality.residueScanning'
                      : pending.kind === 'cleanup-punctuation'
                        ? 'quality.cleanupPunctuationBusy'
                        : 'quality.batchQueueing'
                  )}
                </p>
              )}
              {result?.code === row.code && (
                <div className="space-y-2 text-xs text-secondary">
                  {result.status && <p role="status">{result.status}</p>}
                  {result.error && (
                    <p role="alert" className="text-error">
                      {result.error}
                    </p>
                  )}
                  {!!result.queued && (
                    <Link className="text-accent underline" href="/queue">
                      {t('work.queue')}
                    </Link>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <ConfirmDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
        title={
          infoConfirmation && confirmation?.kind === infoConfirmation.kind
            ? t(infoConfirmation.label)
            : confirmation?.kind === 'repair'
              ? t('quality.partialLabel')
              : t('quality.batchLabel', { type: confirmation?.label ?? '' })
        }
        description={t(
          infoConfirmation && confirmation?.kind === infoConfirmation.kind
            ? infoConfirmation.confirm
            : confirmation?.kind === 'repair'
              ? 'quality.partialConfirm'
              : 'quality.batchConfirm'
        )}
        confirmLabel={t(
          infoConfirmation && confirmation?.kind === infoConfirmation.kind
            ? infoConfirmation.label
            : confirmation?.kind === 'repair'
              ? 'quality.partialRepair'
              : 'quality.batchRetranslate'
        )}
        onConfirm={() => {
          if (confirmation) void submit(confirmation);
        }}
      />
    </section>
  );
}
