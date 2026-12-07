'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslation } from '@/lib/i18n/client';
import type { Locale } from '@/lib/i18n/dictionaries';

function setLocaleCookie(value: Locale) {
  document.cookie = `locale=${value};path=/;max-age=${60 * 60 * 24 * 365};SameSite=Lax`;
}

export function LocaleSwitcher() {
  const router = useRouter();
  const { locale, t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  async function switchLocale(newLocale: Locale) {
    if (busy || newLocale === locale) return;
    const previousLocale = locale;
    setBusy(true);
    setError(false);
    setLocaleCookie(newLocale);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ locale: newLocale }),
      });
      if (!res.ok) {
        setLocaleCookie(previousLocale);
        setError(true);
        return;
      }
      router.refresh();
    } catch {
      if (typeof navigator !== 'undefined' && navigator.onLine) {
        setLocaleCookie(previousLocale);
        setError(true);
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="relative flex items-center">
      {error ? (
        <span
          role="alert"
          className="absolute right-0 top-full z-30 mt-2 w-56 rounded-lg border border-error bg-surface p-3 text-xs text-error shadow-pop"
        >
          {t('settings.localeSaveFailed')}
        </span>
      ) : null}
      <div className="flex rounded-full border border-border p-0.5">
        <button
          type="button"
          disabled={busy}
          onClick={() => void switchLocale('en')}
          className={`rounded-full px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
            locale === 'en'
              ? 'bg-surface-strong text-foreground'
              : 'text-muted hover:text-foreground'
          }`}
        >
          EN
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void switchLocale('ko')}
          className={`rounded-full px-3 py-1 text-xs font-medium transition-colors disabled:opacity-50 ${
            locale === 'ko'
              ? 'bg-surface-strong text-foreground'
              : 'text-muted hover:text-foreground'
          }`}
        >
          KO
        </button>
      </div>
    </div>
  );
}
