import { TriangleAlert } from 'lucide-react';
import { t, type Locale } from '@/lib/i18n/dictionaries';
import type { ReaderEdition } from '@/modules/reader/api/schemas';

const timestampFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Seoul',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function formatTimestamp(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return null;
  const parts = new Map(
    timestampFormat.formatToParts(date).map(({ type, value }) => [type, value])
  );
  return `${parts.get('month')}.${parts.get('day')} ${parts.get('hour')}:${parts.get('minute')}`;
}

export function EditionDetails({
  edition,
  locale,
}: {
  edition: Partial<Omit<ReaderEdition, 'modelName'>> & { modelName: string | null };
  locale: Locale;
}) {
  const { modelName, completedAt, origin, isCanonical, hasWarnings } = edition;
  const time = completedAt && formatTimestamp(completedAt);
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5">
      <span className="min-w-0 truncate font-medium" title={modelName ?? undefined}>
        {modelName?.split('/').at(-1) ?? '—'}
      </span>
      {isCanonical && (
        <span className="rounded-full bg-accent/10 px-1.5 text-[10px] font-medium text-accent">
          {t(locale, 'reader.canonicalEdition')}
        </span>
      )}
      {origin && (
        <span className="text-[10px] text-muted">{t(locale, `reader.origin.${origin}`)}</span>
      )}
      {time && (
        <time
          dateTime={completedAt ?? undefined}
          className="whitespace-nowrap text-[10px] tabular-nums text-muted"
        >
          {time}
        </time>
      )}
      {hasWarnings && (
        <TriangleAlert
          role="img"
          aria-label={t(locale, 'reader.qualityWarning')}
          className="size-3 shrink-0 text-warning"
        />
      )}
    </span>
  );
}
