'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { LocaleSwitcher } from '@/components/locale-switcher';
import { ProfileSwitcher } from '@/components/profile-switcher';
import { QueueLink } from '@/components/queue/queue-link';
import { ThemeToggle } from '@/components/theme-toggle';
import { useTranslation, type TranslationKey } from '@/lib/i18n/client';

interface NavItem {
  href: string;
  match: RegExp;
  labelKey: TranslationKey;
}

const NAV: NavItem[] = [
  { href: '/library', match: /^\/library/, labelKey: 'nav.library' },
  { href: '/ranking', match: /^\/ranking/, labelKey: 'nav.ranking' },
  { href: '/register', match: /^\/register/, labelKey: 'nav.register' },
  { href: '/settings', match: /^\/settings/, labelKey: 'nav.settings' },
  { href: '/profiles', match: /^\/profiles/, labelKey: 'nav.profiles' },
];

function resolveV2Href(pathname: string): string {
  if (/^\/ranking(?:\/|$)/.test(pathname)) return '/v2/ranking';
  if (/^\/queue(?:\/|$)/.test(pathname)) return '/v2/workbench';
  if (/^\/settings(?:\/|$)/.test(pathname)) return '/v2/settings';
  if (/^\/profiles(?:\/|$)/.test(pathname)) return '/v2/settings#settings-profile';
  const novelMatch = pathname.match(/^\/novels\/([^/]+)/);
  if (novelMatch) return `/v2/novels/${novelMatch[1]}`;
  return '/v2';
}

export function Masthead() {
  const pathname = usePathname() ?? '/';
  const { t } = useTranslation();

  if (/^\/(?:offline\/)?reader(?:\/|$)/.test(pathname)) {
    return null;
  }

  return (
    <header className="site-masthead sticky top-0 z-30 border-b border-border bg-background/88 backdrop-blur-sm">
      <div className="mx-auto grid w-full max-w-6xl grid-cols-[auto_minmax(0,1fr)] items-center gap-x-2 gap-y-2 px-4 py-2.5 md:flex md:gap-5 md:px-6">
        <Link href="/" className="flex shrink-0 items-center gap-2.5" aria-label={t('nav.brand')}>
          <span
            aria-hidden
            className="grid h-7 w-7 place-items-center rounded-[10px] bg-foreground text-[13px] font-bold text-background"
          >
            N
          </span>
          <span className="hidden text-[15px] font-semibold tracking-tight text-foreground sm:block">
            {t('nav.brand')}
          </span>
        </Link>

        <nav
          className="no-scrollbar order-last col-span-2 flex w-full min-w-0 items-center gap-1 overflow-x-auto md:order-none md:w-auto md:flex-1"
          aria-label="primary"
        >
          {NAV.map((item) => {
            const active = item.match.test(pathname);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? 'page' : undefined}
                className={`whitespace-nowrap rounded-full px-3.5 py-1.5 text-[13px] transition-colors ${
                  active
                    ? 'bg-surface-strong font-semibold text-foreground'
                    : 'text-muted hover:text-foreground'
                }`}
              >
                {t(item.labelKey)}
              </Link>
            );
          })}
        </nav>

        <div className="flex min-w-0 items-center justify-end gap-1.5">
          <a
            href={resolveV2Href(pathname)}
            aria-label="v2로 전환"
            className="inline-flex h-8 shrink-0 items-center gap-1 whitespace-nowrap rounded-full bg-foreground px-2.5 text-xs font-semibold text-background transition-opacity hover:opacity-85"
          >
            <span>v2</span>
            <span aria-hidden className="text-[11px]">
              ↗
            </span>
          </a>
          <QueueLink current={pathname === '/queue'} />
          <ProfileSwitcher />
          <ThemeToggle />
          <LocaleSwitcher />
        </div>
      </div>
    </header>
  );
}
