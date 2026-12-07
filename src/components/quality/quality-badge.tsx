import { t, type Locale, type TranslationKey } from '@/lib/i18n';
import type { QualityWarning } from '@/modules/translation/application/quality-validation';

interface Props {
  warnings: QualityWarning[] | null | undefined;
  compact?: boolean;
  locale?: Locale;
}

function severityOf(warnings: QualityWarning[]): 'error' | 'warning' | 'info' | null {
  if (warnings.some((w) => w.severity === 'error')) return 'error';
  if (warnings.some((w) => w.severity === 'warning')) return 'warning';
  if (warnings.some((w) => w.severity === 'info')) return 'info';
  return null;
}

const STYLES: Record<'error' | 'warning' | 'info', string> = {
  error:
    'inline-flex items-center rounded-full border border-error/25 bg-error/10 px-2 py-0.5 text-xs font-medium text-error',
  warning:
    'inline-flex items-center rounded-full border border-warning/25 bg-warning/10 px-2 py-0.5 text-xs font-medium text-warning',
  info: 'inline-flex items-center rounded-full border border-border-strong bg-surface-strong px-2 py-0.5 text-xs font-medium text-secondary',
};

const LABEL_KEYS: Record<'error' | 'warning' | 'info', TranslationKey> = {
  error: 'quality.badge.error',
  warning: 'quality.badge.warning',
  info: 'quality.badge.info',
};

export function QualityBadge({ warnings, compact, locale = 'en' }: Props) {
  if (!warnings || warnings.length === 0) return null;
  const sev = severityOf(warnings);
  if (!sev) return null;
  const label = t(locale, LABEL_KEYS[sev]);
  const title = warnings.map((w) => `[${w.severity}] ${w.code}: ${w.message}`).join('\n');
  return (
    <span className={STYLES[sev]} title={title} aria-label={`${label}: ${warnings.length}`}>
      {compact ? warnings.length : `${label} ${warnings.length}`}
    </span>
  );
}
