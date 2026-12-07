'use client';

import Link from 'next/link';
import { ArrowLeftRight } from 'lucide-react';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useTranslation } from '@/lib/i18n/client';
import { readerHref } from '@/modules/reader/domain/reader-url';
import { useReaderMode } from './reader-mode';

export function CompareControl({
  episodeId,
  exitCompareHref,
  review,
  menuItem = false,
}: {
  episodeId: string;
  exitCompareHref?: string;
  review?: string;
  menuItem?: boolean;
}) {
  const { translation, editions } = useReaderMode();
  const { t } = useTranslation();
  const compare = editions.find(({ id }) => id !== translation?.id)?.id;
  const href =
    exitCompareHref ??
    (translation && compare
      ? readerHref(episodeId, { primary: translation.id, compare, review })
      : null);
  if (!href) return null;

  const label = t(exitCompareHref ? 'reader.exitCompare' : 'reader.compareTranslations');
  if (menuItem) {
    return (
      <DropdownMenuItem asChild>
        <Link href={href}>
          <ArrowLeftRight aria-hidden="true" className="mr-2 size-4" />
          {label}
        </Link>
      </DropdownMenuItem>
    );
  }

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <Link
            href={href}
            aria-label={label}
            className={`inline-flex size-8 items-center justify-center rounded-full border transition-colors ${
              exitCompareHref
                ? 'border-accent bg-accent/10 text-accent'
                : 'border-border text-muted hover:text-foreground'
            }`}
          >
            <ArrowLeftRight aria-hidden="true" className="size-4" />
          </Link>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
