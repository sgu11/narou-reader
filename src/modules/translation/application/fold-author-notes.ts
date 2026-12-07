const MARKERS = {
  preface: { open: '<<<PREFACE>>>', close: '<<<END PREFACE>>>' },
  main: { open: '<<<MAIN>>>', close: '<<<END MAIN>>>' },
  afterword: { open: '<<<AFTERWORD>>>', close: '<<<END AFTERWORD>>>' },
} as const;

export function buildFoldedSource(input: {
  mainText: string;
  prefaceText?: string | null;
  afterwordText?: string | null;
}): string {
  const sections: string[] = [];

  if (input.prefaceText?.trim()) {
    sections.push(`${MARKERS.preface.open}\n${input.prefaceText}\n${MARKERS.preface.close}`);
  }

  sections.push(`${MARKERS.main.open}\n${input.mainText}\n${MARKERS.main.close}`);

  if (input.afterwordText?.trim()) {
    sections.push(`${MARKERS.afterword.open}\n${input.afterwordText}\n${MARKERS.afterword.close}`);
  }

  return sections.join('\n\n');
}

export interface ParsedFoldedTranslation {
  main: string;
  preface: string | null;
  afterword: string | null;
}

function extractSection(text: string, marker: { open: string; close: string }): string | null {
  const openIdx = text.indexOf(marker.open);
  if (openIdx === -1) return null;
  const closeIdx = text.indexOf(marker.close, openIdx + marker.open.length);
  if (closeIdx === -1) return null;
  const raw = text.slice(openIdx + marker.open.length, closeIdx);
  return raw.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
}

export function parseFoldedTranslation(
  translatedText: string,
  expected: { hasPreface: boolean; hasAfterword: boolean }
): ParsedFoldedTranslation | null {
  const main = extractSection(translatedText, MARKERS.main);
  if (main == null || main.trim().length === 0) return null;

  const preface = extractSection(translatedText, MARKERS.preface);
  if (expected.hasPreface && !preface?.trim()) return null;

  const afterword = extractSection(translatedText, MARKERS.afterword);
  if (expected.hasAfterword && !afterword?.trim()) return null;

  return {
    main,
    preface: expected.hasPreface ? preface : null,
    afterword: expected.hasAfterword ? afterword : null,
  };
}
