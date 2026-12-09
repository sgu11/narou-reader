import type { V2SourceType } from '@v2/types/api';

export interface CoverPalette {
  c1: string;
  c2: string;
  c3: string;
  motif:
    | 'botanical'
    | 'celestial'
    | 'lighthouse'
    | 'horology'
    | 'crimson'
    | 'railway'
    | 'hearth'
    | 'ocean';
}

const PALETTES: CoverPalette[] = [
  { c1: '#2D4A3E', c2: '#C88D55', c3: '#E8DFCA', motif: 'botanical' },
  { c1: '#1B2A4A', c2: '#4E7AB5', c3: '#D6E4F0', motif: 'celestial' },
  { c1: '#182635', c2: '#D9A75A', c3: '#F3E7C9', motif: 'lighthouse' },
  { c1: '#3A281E', c2: '#C67B42', c3: '#EFE0CC', motif: 'horology' },
  { c1: '#3B1522', c2: '#B84461', c3: '#F2D8DF', motif: 'crimson' },
  { c1: '#1D2238', c2: '#7868B8', c3: '#E2DFF5', motif: 'railway' },
  { c1: '#4A3724', c2: '#D49A4A', c3: '#F7EAD2', motif: 'hearth' },
  { c1: '#13353A', c2: '#3B9B96', c3: '#D6F0EE', motif: 'ocean' },
];

export const SOURCE_META: Record<V2SourceType, { label: string; short: string; color: string }> = {
  syosetu: { label: '소설가가 되자', short: '나로우', color: '#4B7B52' },
  kakuyomu: { label: '카쿠요무', short: '카쿠요무', color: '#2F6B9A' },
  alphapolis: { label: '알파폴리스', short: '알파', color: '#A36B2C' },
  tales: { label: 'TALES', short: 'TALES', color: '#367662' },
  nocturne: { label: '녹턴 노벨즈', short: '녹턴', color: '#993D5E' },
  unknown: { label: '웹소설', short: '웹소설', color: '#6E685F' },
};

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return Math.abs(h);
}

export function paletteForNovel(novelId: string, sourceType?: V2SourceType): CoverPalette {
  const idx = hashSeed(`${novelId}:${sourceType ?? 'unknown'}`) % PALETTES.length;
  return PALETTES[idx];
}

export function applyAmbientAura(novelId: string, sourceType?: V2SourceType): void {
  const p = paletteForNovel(novelId, sourceType);
  document.documentElement.style.setProperty('--aura-1', p.c1);
  document.documentElement.style.setProperty('--aura-2', p.c2);
}

export function extractKanjiMark(titleJa: string, titleKo?: string | null): string {
  const kanjiMatch = titleJa.match(/[\u4E00-\u9FFF]/);
  if (kanjiMatch) return kanjiMatch[0];
  const fallback = (titleKo || titleJa).trim();
  return fallback.slice(0, 1) || '栞';
}
