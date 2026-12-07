'use client';

import { useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { useTranslation } from '@/lib/i18n/client';

export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'default' | 'danger';
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  cancelLabel,
  tone = 'default',
  busy = false,
  onConfirm,
}: ConfirmDialogProps) {
  const { t } = useTranslation();
  const [submitting, setSubmitting] = useState(false);
  const isBusy = busy || submitting;

  async function handleConfirm() {
    if (isBusy) return;
    setSubmitting(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (isBusy) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent>
        <DialogTitle>{title}</DialogTitle>
        {description ? <DialogDescription>{description}</DialogDescription> : null}
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            disabled={isBusy}
            onClick={() => onOpenChange(false)}
            className="btn-pill btn-secondary min-h-11 text-xs disabled:opacity-50"
          >
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            type="button"
            disabled={isBusy}
            onClick={() => void handleConfirm()}
            className={
              tone === 'danger'
                ? 'inline-flex min-h-11 items-center justify-center rounded-full border border-error/40 bg-error px-4 py-2 text-xs font-medium text-error-contrast transition-opacity hover:opacity-90 disabled:opacity-50'
                : 'btn-pill btn-primary min-h-11 text-xs disabled:opacity-50'
            }
          >
            {isBusy ? '…' : (confirmLabel ?? t('common.confirm'))}
          </button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
