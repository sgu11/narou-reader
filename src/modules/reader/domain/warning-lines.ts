export const readerSections = ['body', 'preface', 'afterword'] as const;

export type ReaderLine = { section: (typeof readerSections)[number]; line: number };

export function readerLineKey({ section, line }: ReaderLine) {
  return `${section}:${line}`;
}

export function warningLines(message: string): ReaderLine[] {
  const lines = new Map<string, ReaderLine>();
  for (const match of message.matchAll(
    /\b(lines?|body|preface|afterword)\s+(\d+(?:\s*,\s*\d+)*)/gi
  )) {
    const label = match[1].toLowerCase();
    const section = label === 'preface' || label === 'afterword' ? label : 'body';
    for (const value of match[2].split(',')) {
      const line = Number(value);
      if (!Number.isSafeInteger(line) || line < 1) continue;
      const position: ReaderLine = { section, line };
      lines.set(readerLineKey(position), position);
    }
  }
  return [...lines.values()];
}
