'use client';

import { Check, PencilLine } from 'lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useTranslation } from '@/lib/i18n/client';
import { useReaderMode } from './reader-mode';

export function InspectLinesControl({ menuItem = false }: { menuItem?: boolean }) {
  const { mode, translation, inspectLines, setInspectLines } = useReaderMode();
  const { t } = useTranslation();
  if (mode !== 'ko' || !translation?.translatedText) return null;
  const label = t('reader.inspectLines');
  if (menuItem) {
    return (
      <DropdownMenuItem
        role="menuitemcheckbox"
        aria-checked={inspectLines}
        onSelect={() => setInspectLines((shown) => !shown)}
      >
        {inspectLines ? (
          <Check aria-hidden="true" className="mr-2 size-4" />
        ) : (
          <PencilLine aria-hidden="true" className="mr-2 size-4" />
        )}
        {label}
      </DropdownMenuItem>
    );
  }
  return (
    <button
      type="button"
      aria-pressed={inspectLines}
      onClick={() => setInspectLines((shown) => !shown)}
      className="inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-border px-2.5 text-xs text-muted hover:text-foreground aria-pressed:border-accent aria-pressed:bg-accent/10 aria-pressed:text-accent"
    >
      <PencilLine aria-hidden="true" className="size-3.5" />
      {label}
    </button>
  );
}
