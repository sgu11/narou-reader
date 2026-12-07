'use client';

import { useTranslation } from '@/lib/i18n/client';

export default function LibraryError({ retry }: { retry: () => void }) {
  const { t } = useTranslation();
  return (
    <main className="mx-auto w-full max-w-6xl px-4 py-10">
      <h1 className="text-2xl font-semibold">{t('library.loadError')}</h1>
      <button type="button" onClick={retry} className="btn-pill btn-primary mt-4">
        {t('library.retry')}
      </button>
    </main>
  );
}
