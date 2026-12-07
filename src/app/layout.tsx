import type { Metadata, Viewport } from 'next';
import type { CSSProperties } from 'react';
import { cookies } from 'next/headers';
import { Masthead } from '@/components/masthead';
import { LocaleProvider } from '@/components/locale-provider';
import { RegisterSW } from '@/components/register-sw';
import { OfflineBadge } from '@/components/offline-badge';
import { OfflineProgressSync } from '@/components/offline-progress-sync';
import { OfflineProfileSync } from '@/components/offline-profile-sync';
import { SWUpdateBanner } from '@/components/sw-update-banner';
import { QueryProvider } from '@/components/query-provider';
import { getLocale } from '@/lib/i18n';
import { resolveActiveProfileContext } from '@/modules/identity/application/profiles';
import { GUEST_OFFLINE_PROFILE_KEY } from '@/lib/offline/profile';
import {
  getReaderPrefsCssVars,
  parseReaderPrefsCookie,
  readerFontStylesheet,
  READER_PREFS_COOKIE,
} from '@/lib/reader-prefs';
import './globals.css';

export const metadata: Metadata = {
  title: 'Shosetu Reader',
  description: 'Calm web reader for Syosetu novels with resume and translation flows.',
  manifest: '/manifest.webmanifest',
};

export const viewport: Viewport = {
  themeColor: '#f1e2c7',
};

type ThemeValue = 'paper' | 'sepia' | 'night' | 'system';

function readThemeCookie(value: string | undefined): ThemeValue {
  if (value === 'paper' || value === 'sepia' || value === 'night' || value === 'system') {
    return value;
  }
  return 'sepia';
}

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [locale, cookieStore, activeProfile] = await Promise.all([
    getLocale(),
    cookies(),
    resolveActiveProfileContext(),
  ]);
  const theme = readThemeCookie(cookieStore.get('theme')?.value);
  const readerPrefs = parseReaderPrefsCookie(cookieStore.get(READER_PREFS_COOKIE)?.value);
  const fontStylesheet = readerFontStylesheet(readerPrefs.fontFamily);
  const offlineProfileKey = activeProfile?.userId ?? GUEST_OFFLINE_PROFILE_KEY;

  return (
    <html
      suppressHydrationWarning
      lang={locale}
      data-theme={theme}
      data-style="cozy"
      data-offline-profile={offlineProfileKey}
      className="h-full antialiased"
      style={getReaderPrefsCssVars(readerPrefs) as CSSProperties}
    >
      <head>
        <link rel="preconnect" href="https://cdn.jsdelivr.net" crossOrigin="anonymous" />
        <link
          rel="stylesheet"
          crossOrigin="anonymous"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.min.css"
        />
        <link
          rel="stylesheet"
          crossOrigin="anonymous"
          href="https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-jp-dynamic-subset.min.css"
        />
        {fontStylesheet ? <link rel="stylesheet" href={fontStylesheet} /> : null}
      </head>
      <body className="min-h-full flex flex-col">
        <LocaleProvider locale={locale}>
          <QueryProvider>
            <RegisterSW />
            <OfflineProfileSync profileKey={offlineProfileKey} locale={locale} />
            <OfflineProgressSync />
            <OfflineBadge />
            <SWUpdateBanner />
            <Masthead />
            {children}
          </QueryProvider>
        </LocaleProvider>
      </body>
    </html>
  );
}
