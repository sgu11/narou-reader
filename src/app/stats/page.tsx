import Link from 'next/link';
import { PageHeader } from '@/components/page-header';
import { getLocale, t, type Locale } from '@/lib/i18n';
import { resolveUserId } from '@/modules/identity/application/resolve-user-context';
import {
  getReadingStats,
  type WeeklyBucket,
  type TopModelRow,
  type PerNovelRow,
} from '@/modules/library/application/get-reading-stats';

interface Props {
  searchParams: Promise<{ range?: string }>;
}

type StatsRange = '30d' | '90d' | 'all';

function coerceRange(raw: string | undefined): StatsRange {
  if (raw === '30d' || raw === '90d' || raw === 'all') return raw;
  return '90d';
}

const RANGE_LABELS: Record<StatsRange, 'stats.range30d' | 'stats.range90d' | 'stats.rangeAll'> = {
  '30d': 'stats.range30d',
  '90d': 'stats.range90d',
  all: 'stats.rangeAll',
};

export default async function StatsPage({ searchParams }: Props) {
  const [{ range: rangeRaw }, locale, userId] = await Promise.all([
    searchParams,
    getLocale(),
    resolveUserId(),
  ]);
  const range = coerceRange(rangeRaw);
  const stats = await getReadingStats(userId, range);

  return (
    <main className="frame-paper paper-grain flex flex-1 flex-col">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-6 sm:px-8 md:py-10">
        <PageHeader
          backLink={
            <Link
              href="/library"
              className="text-sm text-secondary transition-colors hover:text-foreground"
            >
              ← {t(locale, 'novel.backToLibrary')}
            </Link>
          }
          title={t(locale, 'stats.title')}
          subtitle={t(locale, 'stats.summary', {
            opens: stats.totalEpisodesRead,
            unique: stats.uniqueEpisodes,
          })}
          actions={
            <nav
              aria-label={t(locale, 'stats.title')}
              className="surface-card flex gap-1 rounded-full p-1 text-xs"
            >
              {(['30d', '90d', 'all'] as const).map((r) => (
                <Link
                  key={r}
                  href={`/stats?range=${r}`}
                  aria-current={range === r ? 'page' : undefined}
                  className={`rounded-full px-3 py-1.5 font-medium transition-colors ${
                    range === r
                      ? 'bg-deep text-accent-contrast'
                      : 'text-secondary hover:bg-surface-strong hover:text-foreground'
                  }`}
                >
                  {t(locale, RANGE_LABELS[r])}
                </Link>
              ))}
            </nav>
          }
        />

        <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <StatTile label={t(locale, 'stats.episodesRead')} value={String(stats.uniqueEpisodes)} />
          <StatTile
            label={t(locale, 'stats.currentStreak')}
            value={t(locale, 'stats.daysUnit', { days: stats.currentStreakDays })}
          />
          <StatTile
            label={t(locale, 'stats.longestStreak')}
            value={t(locale, 'stats.daysUnit', { days: stats.longestStreakDays })}
          />
          <StatTile
            label={t(locale, 'stats.novelsTouched')}
            value={String(stats.perNovel.length)}
          />
        </section>

        <WeeklyChart buckets={stats.weeklyBuckets} locale={locale} />

        <TopModelsTable rows={stats.topModels} locale={locale} />

        <PerNovelList rows={stats.perNovel} locale={locale} />
      </div>
    </main>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="surface-card rounded-xl p-4">
      <div className="text-2xl font-semibold tracking-tight text-foreground num-vert">{value}</div>
      <div className="mt-1 text-xs text-muted">{label}</div>
    </div>
  );
}

function WeeklyChart({ buckets, locale }: { buckets: WeeklyBucket[]; locale: Locale }) {
  if (buckets.length === 0) {
    return (
      <section className="surface-card rounded-xl p-5">
        <h2 className="text-sm font-semibold text-foreground">
          {t(locale, 'stats.weeklyActivity')}
        </h2>
        <p className="mt-2 text-sm text-muted">{t(locale, 'stats.noActivity')}</p>
      </section>
    );
  }
  const max = Math.max(...buckets.map((b) => b.episodes), 1);
  const sparse = buckets.length <= 4;
  const barWidth = sparse ? 36 : 22;
  const gap = sparse ? 16 : 6;
  const topPad = 18;
  const plotHeight = 120;
  const baselineY = topPad + plotHeight;
  const contentWidth = buckets.length * (barWidth + gap) - gap;
  const width = Math.max(contentWidth + 16, 280);
  const startX = sparse ? Math.max(8, Math.floor((width - contentWidth) / 2)) : 8;
  const showValueLabels = buckets.length <= 8;

  return (
    <section className="surface-card space-y-3 rounded-xl p-5">
      <div className="flex items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-foreground">
          {t(locale, 'stats.weeklyActivity')}
        </h2>
        <span className="font-mono text-[11px] text-muted num-vert">
          max {max} {t(locale, 'library.eps')}
        </span>
      </div>
      <div className="overflow-x-auto">
        <svg
          width={width}
          height={baselineY + 24}
          className="block max-w-full text-accent"
          role="img"
          aria-label={t(locale, 'stats.weeklyActivity')}
        >
          <line
            x1={0}
            y1={topPad + plotHeight / 2}
            x2={width}
            y2={topPad + plotHeight / 2}
            stroke="var(--border)"
            strokeDasharray="3 3"
          />
          <line x1={0} y1={baselineY} x2={width} y2={baselineY} stroke="var(--border-strong)" />
          {buckets.map((b, i) => {
            const h = Math.max(4, (b.episodes / max) * plotHeight);
            const x = startX + i * (barWidth + gap);
            const y = baselineY - h;
            const tooltip = `${b.weekStart}: ${b.episodes} ${t(locale, 'library.eps')}`;
            return (
              <g key={b.weekStart}>
                <rect x={x} y={y} width={barWidth} height={h} fill="currentColor" rx={4}>
                  <title>{tooltip}</title>
                </rect>
                {showValueLabels ? (
                  <text
                    x={x + barWidth / 2}
                    y={y - 5}
                    textAnchor="middle"
                    className="fill-current text-secondary num-vert"
                    style={{ fontSize: 10 }}
                  >
                    {b.episodes}
                  </text>
                ) : null}
                <text
                  x={x + barWidth / 2}
                  y={baselineY + 16}
                  textAnchor="middle"
                  className="fill-current text-muted"
                  style={{ fontSize: 9.5 }}
                >
                  {b.weekStart.slice(5)}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </section>
  );
}

function TopModelsTable({ rows, locale }: { rows: TopModelRow[]; locale: Locale }) {
  if (rows.length === 0) return null;
  return (
    <section className="surface-card space-y-3 rounded-xl p-5">
      <h2 className="text-sm font-semibold text-foreground">{t(locale, 'stats.topModels')}</h2>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted">
            <th className="pb-2 font-medium">{t(locale, 'stats.modelCol')}</th>
            <th className="pb-2 text-right font-medium">{t(locale, 'stats.episodesCol')}</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-border/70">
          {rows.map((r) => (
            <tr key={r.modelName}>
              <td className="py-2">
                <span className="font-mono text-xs text-foreground" title={r.modelName}>
                  {r.modelName.split('/').pop()}
                </span>
              </td>
              <td className="py-2 text-right font-mono text-xs text-secondary num-vert">
                {r.episodesRead}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function PerNovelList({ rows, locale }: { rows: PerNovelRow[]; locale: Locale }) {
  if (rows.length === 0) return null;
  return (
    <section className="surface-card space-y-2 rounded-xl p-5">
      <h2 className="text-sm font-semibold text-foreground">{t(locale, 'stats.novelsRead')}</h2>
      <ul className="divide-y divide-border/70">
        {rows.map((r) => (
          <li key={r.novelId} className="flex items-center justify-between gap-3 py-2.5">
            <Link
              href={`/novels/${r.novelId}`}
              className="truncate text-sm text-foreground transition-colors hover:text-accent"
            >
              {r.titleKo ?? r.titleJa}
            </Link>
            <span className="shrink-0 font-mono text-xs text-muted num-vert">
              {r.episodesRead} {t(locale, 'library.eps')}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
