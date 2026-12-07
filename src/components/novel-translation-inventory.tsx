'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { useTranslation } from '@/lib/i18n/client';

interface ModelCount {
  modelName: string;
  translatedEpisodes: number;
}

interface Props {
  novelId: string;
  translatedEpisodes: number;
  translatedByModel: ModelCount[];
}

function shortModelName(modelName: string): string {
  return modelName.split('/').pop() ?? modelName;
}

export function NovelTranslationInventory({
  novelId,
  translatedEpisodes,
  translatedByModel,
}: Props) {
  const router = useRouter();
  const { t } = useTranslation();
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manage, setManage] = useState(false);
  const [confirmTarget, setConfirmTarget] = useState<{ modelName?: string } | null>(null);

  async function executeDiscard(modelName?: string) {
    const key = modelName ?? 'all';
    setBusyKey(key);
    setError(null);

    try {
      const res = await fetch(`/api/novels/${novelId}/translations/discard`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(modelName ? { modelName } : {}),
      });

      if (res.ok) {
        router.refresh();
      } else {
        setError(t('translation.discardFailed'));
      }
    } catch {
      setError(t('translation.discardFailed'));
    } finally {
      setBusyKey(null);
    }
  }

  const confirmDescription = confirmTarget?.modelName
    ? t('translation.confirmDiscardModel', { model: shortModelName(confirmTarget.modelName) })
    : t('translation.confirmDiscardAll');

  return (
    <section className="surface-card space-y-4 rounded-xl p-6">
      <div className="space-y-1">
        <h2 className="text-base font-semibold text-foreground">
          {t('translation.inventoryTitle')}
        </h2>
        <p className="text-xs text-muted">{t('translation.inventorySubtitle')}</p>
      </div>

      {error ? (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}

      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-success/10 px-3 py-1 text-xs text-success">
          {t('translation.availableCount')} {translatedEpisodes}
        </span>
        <button
          type="button"
          className="btn-pill btn-secondary min-h-11 text-sm"
          aria-expanded={manage}
          onClick={() => setManage(!manage)}
        >
          {t('episodeWork.manageArchive')}
        </button>
        {manage ? (
          <button
            type="button"
            onClick={() => setConfirmTarget({})}
            disabled={translatedEpisodes === 0 || busyKey !== null}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-full border border-error/30 px-3 py-1 text-xs text-error transition-colors hover:bg-error/5 disabled:opacity-50"
          >
            <Trash2 aria-hidden="true" className="size-3" />
            <span>
              {busyKey === 'all' ? t('translation.discarding') : t('translation.discardAll')}
            </span>
          </button>
        ) : null}
      </div>
      {manage ? <p className="text-sm text-secondary">{t('episodeWork.archiveScope')}</p> : null}

      {translatedByModel.length === 0 ? (
        <p className="text-sm text-muted">{t('translation.inventoryEmpty')}</p>
      ) : (
        <div className="space-y-2">
          {translatedByModel.map((model) => (
            <div
              key={model.modelName}
              className="flex items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-3"
            >
              <div className="min-w-0">
                <p className="truncate text-sm text-foreground" title={model.modelName}>
                  {model.modelName}
                </p>
                <p className="text-xs text-muted">
                  {t('translation.availableCount')} {model.translatedEpisodes}
                </p>
              </div>

              <div className="flex flex-wrap justify-end gap-2">
                <Link
                  href={`/novels/${novelId}?tab=editions&model=${encodeURIComponent(model.modelName)}#archived-episodes`}
                  className="btn-pill btn-secondary min-h-11 text-xs"
                >
                  {t('episodeWork.browse')}
                </Link>
                {manage ? (
                  <button
                    type="button"
                    onClick={() => setConfirmTarget({ modelName: model.modelName })}
                    disabled={busyKey !== null}
                    className="inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border border-error/30 px-3 py-1 text-xs text-error transition-colors hover:bg-error/5 disabled:opacity-50"
                  >
                    <Trash2 aria-hidden="true" className="size-3" />
                    <span>
                      {busyKey === model.modelName
                        ? t('translation.discarding')
                        : t('translation.discardModel')}
                    </span>
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}

      <ConfirmDialog
        open={confirmTarget !== null}
        onOpenChange={(open) => {
          if (!open) setConfirmTarget(null);
        }}
        title={
          confirmTarget?.modelName ? t('translation.discardModel') : t('translation.discardAll')
        }
        description={confirmDescription}
        confirmLabel={t('common.delete')}
        tone="danger"
        busy={busyKey !== null}
        onConfirm={async () => {
          if (confirmTarget) {
            await executeDiscard(confirmTarget.modelName);
          }
        }}
      />
    </section>
  );
}
