'use client';

import Link from 'next/link';
import { CircleAlert, ListOrdered } from 'lucide-react';
import { useTranslation } from '@/lib/i18n/client';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { useTranslationQueue } from './queue-query';

export function QueueLink({
  menuItem = false,
  current = false,
}: {
  menuItem?: boolean;
  current?: boolean;
}) {
  const { t } = useTranslation();
  const query = useTranslationQueue(0);
  const count = query.data?.remainingEpisodes ?? 0;
  const fresh = !query.isError && query.fetchStatus !== 'paused';
  const stalled = fresh && (query.data?.stalled ?? 0) > 0;
  const label = stalled
    ? t('queue.navStalled', { count })
    : fresh && count > 0
      ? t('queue.navActive', { count })
      : t('queue.title');
  const Icon = stalled ? CircleAlert : ListOrdered;
  const content = (
    <Link
      href="/queue"
      prefetch={false}
      title={label}
      aria-label={label}
      aria-current={current ? 'page' : undefined}
      className={
        menuItem
          ? 'flex items-center gap-2'
          : 'inline-flex h-9 shrink-0 items-center justify-center gap-1 rounded-full border border-border px-2.5 text-secondary hover:bg-surface-strong aria-[current=page]:bg-surface-strong'
      }
    >
      <Icon className={stalled ? 'size-4 text-error' : 'size-4'} aria-hidden />
      {!menuItem && (
        <span className="hidden text-xs font-medium xl:inline">{t('queue.shortTitle')}</span>
      )}
      {menuItem && <span>{t('queue.title')}</span>}
      {fresh && count > 0 && (
        <span
          aria-hidden
          className={
            'rounded-full px-1.5 text-[11px] font-bold tabular-nums ' +
            (stalled ? 'bg-error text-white' : 'bg-accent text-accent-contrast')
          }
        >
          {count > 99 ? '99+' : count}
        </span>
      )}
    </Link>
  );
  return menuItem ? <DropdownMenuItem asChild>{content}</DropdownMenuItem> : content;
}
