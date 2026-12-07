import Image from 'next/image';

interface Props {
  jp?: string | null;
  kr?: string | null;
  width?: number;
  height?: number;
  ncode?: string | null;
  rank?: number;
  coverImageUrl?: string | null;
  className?: string;
}

const BOOK_CLOTH_PALETTE = [
  '#4d6b4f',
  '#9c7338',
  '#4d6278',
  '#945646',
  '#6e506b',
  '#636c48',
] as const;

function hashTitle(input: string): number {
  let h = 0;
  for (const c of input) h = (h * 31 + c.charCodeAt(0)) | 0;
  return Math.abs(h);
}

export function stripLeadingBrackets(raw: string): string {
  let text = raw.trim();
  const bracketPrefix = /^(?:【[^】]*】|［[^］]*］|\[[^\]]*\]|（[^）]*）|\([^)]*\)|[『「“"])+\s*/;
  let next = text.replace(bracketPrefix, '');
  while (next !== text && next.length > 0) {
    text = next;
    next = text.replace(bracketPrefix, '');
  }
  return text || raw.trim();
}

function pickMonogram(kr?: string | null, jp?: string | null): string {
  for (const candidate of [kr, jp]) {
    if (!candidate) continue;
    const cleaned = stripLeadingBrackets(candidate);
    const match = cleaned.match(/[가-힣ぁ-ゟァ-ヿ一-鿿A-Za-z0-9]/);
    if (match) return match[0].toUpperCase();
  }
  return '書';
}

export function NovelCover({
  jp,
  kr,
  width = 92,
  height = 132,
  ncode,
  rank,
  coverImageUrl,
  className = '',
}: Props) {
  if (coverImageUrl) {
    return (
      <div
        className={`relative shrink-0 overflow-hidden rounded-sm border border-border bg-surface shadow-card ${className}`}
        style={{ width, height }}
      >
        <Image
          src={coverImageUrl}
          alt={kr || jp || 'cover'}
          width={width}
          height={height}
          unoptimized={false}
          className="h-full w-full object-cover"
          sizes={`${width}px`}
        />
      </div>
    );
  }

  const seed = jp || kr || '?';
  const hash = hashTitle(seed);
  const cloth = BOOK_CLOTH_PALETTE[hash % BOOK_CLOTH_PALETTE.length];
  const glyph = pickMonogram(kr, jp);
  const rankLabel = rank != null ? String(rank).padStart(2, '0') : '';
  const ncodeShort = ncode ? ncode.slice(0, 10) : '';
  const isMicro = width < 60;
  const spineOffset = isMicro ? 5 : 8;

  return (
    <div
      aria-hidden="true"
      className={`relative shrink-0 overflow-hidden rounded-sm shadow-card ${className}`}
      style={{
        width,
        height,
        background: `linear-gradient(155deg, color-mix(in oklab, ${cloth} 24%, var(--surface)), color-mix(in oklab, ${cloth} 14%, var(--surface)))`,
        border: `1px solid color-mix(in oklab, ${cloth} 34%, var(--border))`,
      }}
    >
      <span
        className="absolute inset-y-0"
        style={{
          left: spineOffset,
          width: 1,
          background: `color-mix(in oklab, ${cloth} 38%, var(--border-strong))`,
        }}
      />
      {!isMicro ? (
        <span
          className="pointer-events-none absolute rounded-[2px]"
          style={{
            top: 4,
            right: 4,
            bottom: 4,
            left: spineOffset + 4,
            border: `1px solid color-mix(in oklab, ${cloth} 20%, transparent)`,
          }}
        />
      ) : null}
      <span
        className="absolute font-serif font-medium leading-none"
        style={{
          left: spineOffset + (isMicro ? 5 : 10),
          right: isMicro ? 4 : 8,
          top: isMicro ? '28%' : '26%',
          textAlign: 'center',
          fontSize: Math.max(15, Math.min(width * 0.36, 36)),
          color: `color-mix(in oklab, ${cloth} 52%, var(--foreground))`,
        }}
      >
        {glyph}
      </span>
      {rankLabel ? (
        <span
          className="absolute bottom-1.5 font-mono leading-none num-vert"
          style={{
            left: spineOffset + (isMicro ? 5 : 8),
            fontSize: isMicro ? 9 : 10,
            color: 'var(--muted)',
            letterSpacing: '0.06em',
          }}
        >
          {rankLabel}
        </span>
      ) : ncodeShort && !isMicro ? (
        <span
          className="absolute bottom-2 truncate font-mono uppercase leading-none"
          style={{
            left: spineOffset + 9,
            right: 8,
            fontSize: 8.5,
            color: 'var(--muted)',
            letterSpacing: '0.12em',
          }}
        >
          {ncodeShort}
        </span>
      ) : null}
    </div>
  );
}
