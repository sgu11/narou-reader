export function readerTextId(episodeId: string) {
  return `reader-text-${episodeId}`;
}

export function readerQualityBannerId(episodeId: string) {
  return `reader-quality-${episodeId}`;
}

export function getVisibleReaderText(episodeId: string) {
  return document
    .getElementById(readerTextId(episodeId))
    ?.querySelector(
      '[data-original-text]:not(.hidden), [data-reader-text]:not(.hidden), [data-bilingual-text]:not(.hidden)'
    );
}

export function getVisibleReaderParagraphs(episodeId: string): HTMLElement[] {
  const container = getVisibleReaderText(episodeId);
  return Array.from(container?.querySelectorAll<HTMLElement>('[data-reader-paragraph]') ?? []);
}
