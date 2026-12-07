import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { episodes, novels, novelGlossaryEntries, translations } from '@/lib/db/schema';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  lookupCachedTranslations: vi.fn(),
}));

vi.mock('@/lib/db/client', () => ({ getDb: mocks.getDb }));
vi.mock('@/lib/rate-limit', () => ({ rateLimit: async () => null }));
vi.mock('@/lib/translate-cache', () => ({
  lookupCachedTranslations: mocks.lookupCachedTranslations,
}));

import { buildEpub } from '@/modules/export/application/build-epub';
import { GET } from '@/app/api/novels/[novelId]/export/route';

async function streamToBuffer(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) chunks.push(value);
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c)));
}

describe('buildEpub', () => {
  const novelId = '00000000-0000-4000-8000-000000000010';
  const ep1Id = '00000000-0000-4000-8000-000000000011';

  beforeEach(() => {
    vi.resetAllMocks();
    mocks.lookupCachedTranslations.mockResolvedValue(new Map([['第一話', '제1화 시작']]));
    const novel = {
      id: novelId,
      titleJa: '元の小説',
      titleKo: '번역 소설',
      authorName: '作者',
      sourceSite: 'syosetu',
      sourceId: 'n1234ab',
    };
    const epRows = [
      {
        id: ep1Id,
        episodeNumber: 1,
        titleJa: '第一話',
        normalizedTextJa: '原文本文',
        prefaceJa: null,
        afterwordJa: '',
      },
    ];
    const trRows = [
      {
        episodeId: ep1Id,
        modelName: 'test/model',
        translatedText: '번역 본문',
        translatedPreface: null,
        translatedAfterword: '   ',
      },
    ];

    mocks.getDb.mockReturnValue({
      select: () => ({
        from: (table: unknown) => ({
          where: () => {
            if (table === novels) return { limit: async () => [novel] };
            if (table === episodes) return { orderBy: () => ({ limit: async () => epRows }) };
            if (table === novelGlossaryEntries) return { orderBy: async () => [] };
            return { limit: async () => [] };
          },
        }),
      }),
      selectDistinctOn: () => ({
        from: (table: unknown) => ({
          where: () => ({
            orderBy: async () => (table === translations ? trRows : []),
          }),
        }),
      }),
    });
  });

  it('omits empty preface/afterword sections, keeps URN stable, and uses cached Korean titles', async () => {
    const first = await buildEpub({ novelId, lang: 'ko' });
    const second = await buildEpub({ novelId, lang: 'ko' });

    const zip1 = await JSZip.loadAsync(await streamToBuffer(first.stream));
    const zip2 = await JSZip.loadAsync(await streamToBuffer(second.stream));

    const opf1 = await zip1.file('OEBPS/content.opf')!.async('string');
    const opf2 = await zip2.file('OEBPS/content.opf')!.async('string');
    const nav1 = await zip1.file('OEBPS/nav.xhtml')!.async('string');
    const chap1 = await zip1.file('OEBPS/chapter-1.xhtml')!.async('string');

    expect(opf1).toContain('<dc:identifier id="uid">urn:shosetu:n1234ab</dc:identifier>');
    expect(opf2).toContain('<dc:identifier id="uid">urn:shosetu:n1234ab</dc:identifier>');
    expect(nav1).toContain('제1화 시작');
    expect(chap1).toContain('<h1>제1화 시작</h1>');
    expect(chap1).not.toContain('class="preface"');
    expect(chap1).not.toContain('class="afterword"');
    expect(chap1).toContain('<p>번역 본문</p>');
  });

  it('downloads a Korean EPUB from the workbench URL without a model', async () => {
    const response = await GET(
      new NextRequest(`http://localhost/api/novels/${novelId}/export?format=epub&lang=ko`),
      { params: Promise.resolve({ novelId }) }
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('Content-Type')).toBe('application/epub+zip');
    const bytes = Buffer.from(await response.arrayBuffer());
    expect(bytes.readUInt16LE(6) & 8).toBe(0);
    expect(bytes.readUInt16LE(8)).toBe(0);
    expect(bytes.toString('ascii', 30, 38)).toBe('mimetype');
    expect(bytes.readUInt16LE(28)).toBe(0);
    expect(bytes.toString('ascii', 38, 58)).toBe('application/epub+zip');
    const contents = await JSZip.loadAsync(bytes);
    expect(await contents.file('OEBPS/chapter-1.xhtml')!.async('string')).toContain('번역 본문');
  });
});
