'use client';

import Link from 'next/link';
import { useTranslation } from '@/lib/i18n/client';

export function RankingLibraryAction({
  novelId,
  onRegister,
  registering,
  subscribed,
}: {
  novelId: string | null;
  onRegister: () => void;
  registering: boolean;
  subscribed?: boolean;
}) {
  const { t } = useTranslation();
  if (novelId && subscribed)
    return (
      <Link href={`/novels/${novelId}`} className="btn-pill btn-secondary min-h-9 text-xs">
        {t('ranking.details')}
      </Link>
    );
  return (
    <button
      type="button"
      onClick={onRegister}
      disabled={registering}
      className="btn-pill btn-primary min-h-9 text-xs disabled:opacity-50"
    >
      {t(registering ? 'ranking.registering' : 'ranking.addToLibrary')}
    </button>
  );
}
