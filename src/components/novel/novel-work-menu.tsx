'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronDown } from 'lucide-react';
import { CoverEditor } from '@/components/novel/cover-editor';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/lib/i18n/client';

export function NovelWorkMenu({
  novelId,
  coverUrl,
  exportLanguage,
}: {
  novelId: string;
  coverUrl: string | null;
  exportLanguage?: 'ja' | 'ko';
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const [cover, setCover] = useState(false);
  const [reingest, setReingest] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error?: true } | null>(null);

  async function reingestOriginals() {
    setFeedback(null);
    try {
      const response = await fetch(`/api/novels/${novelId}/reingest-all`, { method: 'POST' });
      if (!response.ok) throw new Error();
      window.dispatchEvent(new Event('translation-queue-changed'));
      setFeedback({ message: t('episodeWork.collectStarted') });
      router.refresh();
    } catch {
      setFeedback({ message: t('work.collectFailed'), error: true });
    }
  }

  async function refreshEpisodes() {
    setFeedback(null);
    try {
      const response = await fetch(`/api/novels/${novelId}/episodes?refresh=1`, { method: 'POST' });
      if (!response.ok) throw new Error();
      window.dispatchEvent(new Event('translation-queue-changed'));
      setFeedback({ message: t('episodeWork.listRefreshed') });
      router.refresh();
    } catch {
      setFeedback({ message: t('novel.discoverEpisodesFailed'), error: true });
    }
  }

  return (
    <>
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <button type="button" className="btn-pill btn-secondary min-h-11 text-sm">
            {t('episodeWork.novelMenu')} <ChevronDown aria-hidden="true" className="size-4" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="min-h-11" onSelect={() => setCover(true)}>
            {t(coverUrl ? 'cover.edit' : 'cover.add')}
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-11" onSelect={() => void refreshEpisodes()}>
            {t('episodeWork.refreshList')}
          </DropdownMenuItem>
          {exportLanguage ? (
            <>
              <DropdownMenuItem asChild className="min-h-11">
                <a
                  href={`/api/novels/${novelId}/export?format=epub&lang=${exportLanguage}`}
                  download
                >
                  {t('novel.exportEpub')}
                </a>
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-11" onSelect={() => setReingest(true)}>
                {t('ingest.reingestAll')}
              </DropdownMenuItem>
            </>
          ) : null}
          <DropdownMenuItem className="min-h-11" asChild>
            <Link href={`/novels/${novelId}/quality`}>{t('quality.title')}</Link>
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-11" asChild>
            <Link href="/settings?section=translation">{t('novel.workbenchSettings')}</Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {feedback ? (
        <p className="text-xs text-secondary" role={feedback.error ? 'alert' : 'status'}>
          {feedback.message}
        </p>
      ) : null}
      <Dialog open={cover} onOpenChange={setCover}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>{t(coverUrl ? 'cover.edit' : 'cover.add')}</DialogTitle>
          <div className="mt-3">
            <CoverEditor
              novelId={novelId}
              initialUrl={coverUrl}
              startOpen
              onDone={() => setCover(false)}
            />
          </div>
        </DialogContent>
      </Dialog>
      <ConfirmDialog
        open={reingest}
        onOpenChange={setReingest}
        title={t('ingest.reingestConfirmTitle')}
        description={t('ingest.reingestConfirm')}
        confirmLabel={t('ingest.reingestAll')}
        tone="danger"
        onConfirm={reingestOriginals}
      />
    </>
  );
}
