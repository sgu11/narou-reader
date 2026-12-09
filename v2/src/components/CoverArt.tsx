import { useId, useState } from 'react';
import { extractKanjiMark, paletteForNovel, SOURCE_META, type CoverPalette } from '@v2/lib/covers';
import type { V2SourceType } from '@v2/types/api';

interface CoverNovel {
  novelId?: string;
  id?: string;
  sourceType?: V2SourceType;
  titleJa?: string;
  titleKo?: string | null;
  title?: string;
  authorName?: string | null;
  coverImageUrl?: string | null;
  isCompleted?: boolean;
  totalEpisodes?: number;
}

interface CoverArtProps extends CoverNovel {
  novel?: CoverNovel;
  className?: string;
  eager?: boolean;
}

function CoverMotif({ motif, c2, c3 }: CoverPalette) {
  switch (motif) {
    case 'botanical':
      return (
        <>
          <circle cx="145" cy="96" r="56" fill={c2} opacity="0.22" />
          <path
            d="M90 198 C94 140 128 98 168 62"
            stroke={c3}
            strokeWidth="1.6"
            fill="none"
            opacity="0.85"
          />
          <path
            d="M116 144 C94 134 86 112 96 96 C112 104 122 124 116 144 Z"
            fill={c3}
            opacity="0.32"
          />
          <path
            d="M138 110 C158 102 174 112 176 128 C158 132 142 124 138 110 Z"
            fill={c2}
            opacity="0.65"
          />
          <path
            d="M104 170 C124 164 140 172 144 186 C126 190 110 182 104 170 Z"
            fill={c3}
            opacity="0.24"
          />
          <circle cx="168" cy="62" r="4" fill={c3} opacity="0.9" />
        </>
      );
    case 'celestial':
      return (
        <>
          <circle
            cx="110"
            cy="112"
            r="58"
            stroke={c3}
            strokeWidth="0.9"
            fill="none"
            opacity="0.45"
          />
          <circle
            cx="110"
            cy="112"
            r="40"
            stroke={c2}
            strokeWidth="1.2"
            strokeDasharray="3 4"
            fill="none"
            opacity="0.8"
          />
          <circle cx="110" cy="112" r="16" fill={c2} opacity="0.5" />
          <path
            d="M110 38 L110 186 M36 112 L184 112"
            stroke={c3}
            strokeWidth="0.7"
            opacity="0.28"
          />
          <circle cx="151" cy="71" r="4.5" fill={c3} />
          <circle cx="66" cy="144" r="2.8" fill={c2} />
        </>
      );
    case 'lighthouse':
      return (
        <>
          <path d="M110 74 L210 36 L210 118 Z" fill={c2} opacity="0.28" />
          <path d="M110 74 L10 52 L10 98 Z" fill={c2} opacity="0.16" />
          <polygon points="102,78 118,78 125,188 95,188" fill={c3} opacity="0.22" />
          <circle cx="110" cy="74" r="7" fill={c2} />
          <path
            d="M24 188 Q68 176 110 188 T196 188"
            stroke={c3}
            strokeWidth="1.3"
            fill="none"
            opacity="0.5"
          />
          <path
            d="M24 202 Q68 192 110 202 T196 202"
            stroke={c3}
            strokeWidth="0.9"
            fill="none"
            opacity="0.3"
          />
        </>
      );
    case 'horology':
      return (
        <>
          <circle
            cx="110"
            cy="115"
            r="54"
            stroke={c2}
            strokeWidth="1.5"
            fill="none"
            opacity="0.75"
          />
          <circle
            cx="110"
            cy="115"
            r="44"
            stroke={c3}
            strokeWidth="0.7"
            strokeDasharray="2 6"
            fill="none"
            opacity="0.7"
          />
          <line
            x1="110"
            y1="115"
            x2="110"
            y2="74"
            stroke={c3}
            strokeWidth="1.6"
            strokeLinecap="round"
          />
          <line
            x1="110"
            y1="115"
            x2="142"
            y2="128"
            stroke={c2}
            strokeWidth="2"
            strokeLinecap="round"
          />
          <circle cx="110" cy="115" r="4" fill={c3} />
        </>
      );
    case 'crimson':
      return (
        <>
          <circle cx="118" cy="102" r="50" fill={c2} opacity="0.55" />
          <circle cx="136" cy="92" r="44" fill="#2A0E17" opacity="0.65" />
          <path
            d="M36 168 Q110 144 184 168"
            stroke={c3}
            strokeWidth="1"
            fill="none"
            opacity="0.5"
          />
          <circle cx="62" cy="64" r="2.2" fill={c3} opacity="0.8" />
          <circle cx="166" cy="150" r="3" fill={c3} opacity="0.55" />
        </>
      );
    case 'railway':
      return (
        <>
          <path d="M30 198 L104 82 M190 198 L116 82" stroke={c3} strokeWidth="1.2" opacity="0.55" />
          <line x1="68" y1="142" x2="152" y2="142" stroke={c2} strokeWidth="1" opacity="0.6" />
          <line x1="52" y1="168" x2="168" y2="168" stroke={c2} strokeWidth="1.2" opacity="0.5" />
          <circle cx="110" cy="70" r="22" fill={c2} opacity="0.35" />
          <circle cx="110" cy="70" r="6" fill={c3} opacity="0.9" />
        </>
      );
    case 'hearth':
      return (
        <>
          <path d="M58 184 A52 52 0 0 1 162 184 Z" fill={c2} opacity="0.34" />
          <path d="M76 184 A34 34 0 0 1 144 184 Z" fill={c3} opacity="0.28" />
          <circle cx="110" cy="86" r="24" stroke={c3} strokeWidth="1.2" fill="none" opacity="0.5" />
          <line x1="40" y1="184" x2="180" y2="184" stroke={c3} strokeWidth="1.2" opacity="0.6" />
        </>
      );
    default:
      return (
        <>
          <path
            d="M24 128 Q68 96 110 128 T196 128"
            stroke={c2}
            strokeWidth="1.8"
            fill="none"
            opacity="0.7"
          />
          <path
            d="M24 148 Q68 116 110 148 T196 148"
            stroke={c3}
            strokeWidth="1.1"
            fill="none"
            opacity="0.45"
          />
          <polygon points="110,58 124,96 110,134 96,96" fill={c3} opacity="0.26" />
          <circle cx="110" cy="96" r="4" fill={c3} />
        </>
      );
  }
}

export function CoverArt({ novel, className, eager = false, ...details }: CoverArtProps) {
  const book = novel ?? details;
  const title = book.titleKo || book.titleJa || book.title || '작품 표지';
  const source = SOURCE_META[book.sourceType ?? 'unknown'];
  const palette = paletteForNovel(book.novelId ?? book.id ?? title, book.sourceType);
  const { c1, c2, c3 } = palette;
  const uid = useId();
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const coverUrl = book.coverImageUrl;
  if (coverUrl && failedUrl !== coverUrl) {
    return (
      <img
        className={['cover-art', className].filter(Boolean).join(' ')}
        src={coverUrl}
        alt={title}
        width={220}
        height={308}
        loading={eager ? 'eager' : 'lazy'}
        decoding="async"
        onError={() => setFailedUrl(coverUrl)}
      />
    );
  }

  const characters = Array.from(title);
  const shortTitle = characters.length > 16 ? characters.slice(0, 15).join('') + '…' : title;
  const author = book.authorName ? Array.from(book.authorName).slice(0, 15).join('') + ' · ' : '';

  return (
    <svg
      className={['cover-art', className].filter(Boolean).join(' ')}
      viewBox="0 0 220 308"
      role="img"
      aria-label={title}
    >
      <defs>
        <linearGradient id={uid + '-bg'} x2="1" y2="1">
          <stop offset="0%" stopColor={c1} />
          <stop offset="100%" stopColor="#141312" />
        </linearGradient>
        <linearGradient id={uid + '-spine'} x2="1" y2="0">
          <stop offset="0%" stopOpacity=".32" />
          <stop offset="8%" stopColor="#fff" stopOpacity=".14" />
          <stop offset="14%" stopOpacity="0" />
        </linearGradient>
      </defs>
      <rect width="220" height="308" fill={`url(#${uid}-bg)`} />
      <CoverMotif {...palette} />
      <text
        x="192"
        y="72"
        fill={c3}
        fontFamily="var(--font-serif)"
        fontSize="42"
        fontWeight="700"
        opacity=".18"
        textAnchor="end"
      >
        {extractKanjiMark(book.titleJa ?? '', title)}
      </text>
      <rect y="218" width="220" height="72" fill="#FBF8F1" opacity=".96" />
      <rect y="218" width="6" height="72" fill={c2} />
      <text
        x="18"
        y="242"
        fill="#181614"
        fontFamily="var(--font-serif)"
        fontSize="12.5"
        fontWeight="700"
      >
        {shortTitle}
      </text>
      <text x="18" y="261" fill="#6B6258" fontFamily="var(--font-ui)" fontSize="9.5">
        {author}
        {source.label}
      </text>
      <text
        x="18"
        y="278"
        fill="#C83E2B"
        fontFamily="var(--font-mono)"
        fontSize="8.5"
        fontWeight="600"
      >
        {book.isCompleted === undefined ? source.short : book.isCompleted ? '완결' : '연재'}
        {book.totalEpisodes != null ? ` · ${book.totalEpisodes}화` : ''}
      </text>
      <rect width="220" height="308" fill={`url(#${uid}-spine)`} />
    </svg>
  );
}
