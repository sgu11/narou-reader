import type { SourceSite } from '@/modules/source/domain/source-adapter';

export function R18Pill({ className }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-sm border px-1.5 py-[2px] font-mono text-[10px] font-semibold tracking-wider ${className ?? ''}`}
      style={{
        color: 'var(--src-nocturne-ink)',
        borderColor: 'color-mix(in oklab, var(--src-nocturne) 45%, transparent)',
        background: 'var(--src-nocturne-tint)',
      }}
      aria-label="Adult content"
    >
      R-18
    </span>
  );
}

interface SiteMeta {
  short: string;
  full: string;
  mark: string;
  bg: string;
  ink: string;
  markBg: string;
}

const META: Record<SourceSite, SiteMeta> = {
  syosetu: {
    short: 'なろう',
    full: 'Syosetu',
    mark: 'な',
    bg: 'var(--src-syosetu-tint)',
    ink: 'var(--src-syosetu-ink)',
    markBg: 'var(--src-syosetu)',
  },
  nocturne: {
    short: 'ノクタ',
    full: 'Nocturne',
    mark: 'ノ',
    bg: 'var(--src-nocturne-tint)',
    ink: 'var(--src-nocturne-ink)',
    markBg: 'var(--src-nocturne)',
  },
  kakuyomu: {
    short: 'カクヨム',
    full: 'Kakuyomu',
    mark: 'カ',
    bg: 'var(--src-kakuyomu-tint)',
    ink: 'var(--src-kakuyomu-ink)',
    markBg: 'var(--src-kakuyomu)',
  },
  alphapolis: {
    short: 'α',
    full: 'AlphaPolis',
    mark: 'α',
    bg: 'var(--src-alphapolis-tint)',
    ink: 'var(--src-alphapolis-ink)',
    markBg: 'var(--src-alphapolis)',
  },
  tales: {
    short: 'TALES',
    full: 'TALES',
    mark: 'T',
    bg: 'color-mix(in oklab, var(--accent) 12%, var(--surface))',
    ink: 'var(--foreground)',
    markBg: '#367662',
  },
};

interface Props {
  site: SourceSite;
  variant?: 'short' | 'full';
  className?: string;
}

export function SourcePill({ site, variant = 'short', className }: Props) {
  const m = META[site];
  if (!m) return null;
  return (
    <span
      title={m.full}
      className={`inline-flex items-center gap-1.5 rounded-sm py-[3px] pl-1.5 pr-2 text-[10.5px] font-semibold leading-[1.3] tracking-wide ${className ?? ''}`}
      style={{ background: m.bg, color: m.ink }}
    >
      <span
        aria-hidden
        className="grid h-3.5 w-3.5 place-items-center rounded-xs font-jp text-[10px] font-bold leading-none text-white"
        style={{ background: m.markBg, letterSpacing: 0 }}
      >
        {m.mark}
      </span>
      <span>{variant === 'full' ? m.full : m.short}</span>
    </span>
  );
}
