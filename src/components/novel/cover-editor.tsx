'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ImagePlus, Pencil } from 'lucide-react';
import { useTranslation } from '@/lib/i18n/client';

interface Props {
  novelId: string;
  initialUrl: string | null;
  startOpen?: boolean;
  onDone?: () => void;
}

export function CoverEditor({ novelId, initialUrl, startOpen = false, onDone }: Props) {
  const router = useRouter();
  const { t } = useTranslation();
  const [open, setOpen] = useState(startOpen);
  const [value, setValue] = useState(initialUrl ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(nextUrl: string | null) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/novels/${novelId}/cover`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ coverImageUrl: nextUrl }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(typeof data.error === 'string' && data.error ? data.error : t('cover.saveFailed'));
        return;
      }
      setOpen(false);
      onDone?.();
      router.refresh();
    } catch {
      setError(t('cover.networkError'));
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 self-start rounded-full border border-border-strong px-3 py-1.5 text-xs text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
      >
        {initialUrl ? (
          <Pencil aria-hidden="true" className="size-3.5" />
        ) : (
          <ImagePlus aria-hidden="true" className="size-3.5" />
        )}
        <span>{initialUrl ? t('cover.edit') : t('cover.add')}</span>
      </button>
    );
  }

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-surface p-3">
      <input
        type="url"
        value={value}
        onChange={(e) => setValue(e.target.value)}
        placeholder={t('cover.placeholder')}
        aria-label={t('cover.placeholder')}
        disabled={busy}
        className="rounded-md border border-border bg-background px-2.5 py-1.5 font-mono text-xs text-foreground placeholder:text-muted/60 focus:border-border-strong focus:outline-none"
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void save(value.trim() || null)}
          disabled={busy}
          className="btn-pill btn-primary !px-3 !py-1 text-xs"
        >
          {busy ? '…' : t('cover.save')}
        </button>
        {initialUrl ? (
          <button
            type="button"
            onClick={() => void save(null)}
            disabled={busy}
            className="rounded-full border border-error/40 px-3 py-1 text-xs text-error transition-colors hover:bg-error/10 disabled:opacity-40"
          >
            {t('cover.remove')}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => {
            setOpen(false);
            onDone?.();
            setValue(initialUrl ?? '');
            setError(null);
          }}
          className="rounded-full border border-border-strong px-3 py-1 text-xs text-muted transition-colors hover:bg-surface-strong hover:text-foreground"
        >
          {t('cover.cancel')}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-xs text-error">
          {error}
        </p>
      ) : null}
    </div>
  );
}
