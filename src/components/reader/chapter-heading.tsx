import { t } from '@/lib/i18n/dictionaries';

interface Props {
  episodeNumber: number;
  titleJa: string | null;
  titleKo: string | null;
  locale: 'en' | 'ko';
  charCount?: number | null;
}

function estimateReadMinutes(charCount: number): number {
  return Math.max(1, Math.round(charCount / 500));
}

function isRedundantEpisodeNumber(title: string | null, episodeNumber: number): boolean {
  if (!title) return true;
  const normalized = title.normalize('NFKC').trim();
  if (!normalized) return true;
  return (
    normalized === String(episodeNumber) ||
    normalized === `#${episodeNumber}` ||
    normalized === `제${episodeNumber}화` ||
    normalized === `제 ${episodeNumber}화` ||
    normalized === `第${episodeNumber}話` ||
    normalized.toLowerCase() === `chapter ${episodeNumber}` ||
    normalized.toLowerCase() === `episode ${episodeNumber}`
  );
}

export function ChapterHeading({ episodeNumber, titleJa, titleKo, locale, charCount }: Props) {
  const chapterLabel = locale === 'ko' ? `제 ${episodeNumber}화` : `Chapter ${episodeNumber}`;
  const readTime =
    charCount != null && charCount > 0
      ? t(locale, 'reader.readMinutes', { minutes: estimateReadMinutes(charCount) })
      : null;

  const rawPrimary = locale === 'ko' && titleKo ? titleKo : titleJa;
  const hasDistinctPrimary = Boolean(
    rawPrimary?.trim() && !isRedundantEpisodeNumber(rawPrimary, episodeNumber)
  );
  const headingText = hasDistinctPrimary ? rawPrimary!.trim() : chapterLabel;
  const showEyebrow = hasDistinctPrimary;

  const trimmedJa = titleJa?.trim() ?? '';
  const secondary =
    locale === 'ko' &&
    titleKo &&
    trimmedJa &&
    trimmedJa.normalize('NFKC') !== headingText.normalize('NFKC') &&
    !isRedundantEpisodeNumber(trimmedJa, episodeNumber)
      ? trimmedJa
      : null;

  return (
    <header className="mb-8 text-center">
      {showEyebrow ? (
        <div className="font-mono text-[11px] tracking-[0.14em] text-muted">
          {chapterLabel}
          {readTime ? ` · ${readTime}` : null}
        </div>
      ) : null}
      <h1
        lang={locale === 'ko' && (titleKo || !hasDistinctPrimary) ? 'ko' : 'ja'}
        className="mt-2 mb-1 font-serif text-2xl font-medium leading-snug tracking-tight text-foreground sm:text-3xl"
      >
        {headingText}
      </h1>
      {secondary ? (
        <div lang="ja" className="font-jp text-sm text-secondary">
          {secondary}
        </div>
      ) : null}
      {!showEyebrow && readTime ? (
        <div className="mt-1 font-mono text-[11px] tracking-[0.12em] text-muted">{readTime}</div>
      ) : null}
      <div className="mx-auto mt-4 h-px w-8 bg-border-strong" />
    </header>
  );
}
