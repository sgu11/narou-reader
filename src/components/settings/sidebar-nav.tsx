'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useTranslation } from '@/lib/i18n/client';
import type { TranslationKey } from '@/lib/i18n';

export type SettingsSection = 'account' | 'reading' | 'translation' | 'data';

interface Props {
  current: SettingsSection;
}

const SECTIONS: Array<{
  id: SettingsSection;
  label: TranslationKey;
}> = [
  { id: 'reading', label: 'settings.sectionReading' },
  { id: 'translation', label: 'settings.sectionTranslation' },
  { id: 'data', label: 'settings.sectionData' },
  { id: 'account', label: 'settings.sectionAccount' },
];

export function SidebarNav({ current }: Props) {
  const { t } = useTranslation();
  const searchParams = useSearchParams();

  return (
    <nav
      className="no-scrollbar flex flex-row gap-1 overflow-x-auto border-b border-border md:sticky md:top-[4.5rem] md:flex-col md:gap-0 md:self-start md:overflow-visible md:border-b-0"
      aria-label="Settings sections"
    >
      {SECTIONS.map((section) => {
        const active = current === section.id;
        const params = new URLSearchParams(searchParams);
        params.set('section', section.id);
        return (
          <Link
            key={section.id}
            href={`/settings?${params.toString()}`}
            aria-current={active ? 'page' : undefined}
            className={`relative flex shrink-0 items-center whitespace-nowrap border-b-2 px-3 py-2.5 text-[13px] transition-colors md:border-b md:border-border md:px-0 md:pr-3 ${
              active
                ? 'border-foreground font-semibold text-foreground md:border-border'
                : 'border-transparent font-medium text-muted hover:text-foreground'
            }`}
          >
            <span>{t(section.label)}</span>
            {active ? (
              <span
                aria-hidden="true"
                className="hidden md:block absolute right-0 top-1/2 h-[22px] w-[3px] -translate-y-1/2 rounded-full bg-foreground"
              />
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
