import { isGlossaryName } from '../domain/glossary-entry';
import { env } from '@/lib/env';
import { sourceContainsGlossaryTerm } from '../domain/glossary-matching';

const MAX_PROMPT_ENTRIES = env.GLOSSARY_MAX_PROMPT_ENTRIES;

export interface GlossaryPromptEntry {
  termJa: string;
  termKo: string;
  reading: string | null;
  category: string;
  notes: string | null;
  importance: number;
}

export interface RenderGlossaryPromptOptions {
  /**
   * Standalone requests with source text include matching and importance-5 entries. Session
   * mode includes the full table by default.
   */
  sessionMode?: boolean;
  sourceText?: string;
  /**
   * A false value leaves only the novel notes in the system prefix. Confirmed terms can arrive
   * in the chunk-local active reference.
   */
  includeGlossaryTable?: boolean;
}

function escapeTableCell(s: string): string {
  return s.replace(/[\r\n]+/g, ' ').replace(/\|/g, '\\|');
}

export function renderGlossaryPrompt(
  entries: GlossaryPromptEntry[],
  styleGuide: string,
  options?: RenderGlossaryPromptOptions
): string {
  const parts: string[] = [];

  const names = entries.filter(isGlossaryName);
  if (names.length > 0 && options?.includeGlossaryTable !== false) {
    let pool = names;
    let omittedCount = 0;

    if (options?.sessionMode === false && options.sourceText) {
      const relevant = names.filter(
        (entry) =>
          entry.importance >= 5 || sourceContainsGlossaryTerm(options.sourceText!, entry.termJa)
      );
      omittedCount += names.length - relevant.length;
      pool = relevant;
    }

    let selected = pool;
    if (pool.length > MAX_PROMPT_ENTRIES) {
      const sorted = [...pool].sort((a, b) => {
        if (b.importance !== a.importance) return b.importance - a.importance;
        return a.termJa.localeCompare(b.termJa);
      });
      selected = sorted.slice(0, MAX_PROMPT_ENTRIES);
      omittedCount += pool.length - MAX_PROMPT_ENTRIES;
    }

    if (selected.length > 0) {
      const grouped = new Map<string, GlossaryPromptEntry[]>();
      for (const entry of selected) {
        const group = grouped.get(entry.category) ?? [];
        group.push(entry);
        grouped.set(entry.category, group);
      }

      const categoryOrder = ['character', 'place'];
      const categoryRank = (category: string) => {
        const index = categoryOrder.indexOf(category);
        return index === -1 ? categoryOrder.length : index;
      };
      const sortedCategories = [...grouped.keys()].sort(
        (a, b) => categoryRank(a) - categoryRank(b) || a.localeCompare(b)
      );

      parts.push('Glossary:');
      for (const category of sortedCategories) {
        const group = grouped.get(category)!;
        group.sort((a, b) => a.termJa.localeCompare(b.termJa));

        const label = category.charAt(0).toUpperCase() + category.slice(1) + 's';
        parts.push(`\n### ${label}`);
        parts.push('| Japanese | Korean | Notes |');
        parts.push('|----------|--------|-------|');
        for (const entry of group) {
          const reading = entry.reading ? ` (${escapeTableCell(entry.reading)})` : '';
          const notes = entry.notes ? escapeTableCell(entry.notes) : '';
          parts.push(
            `| ${escapeTableCell(entry.termJa)}${reading} | ${escapeTableCell(entry.termKo)} | ${notes} |`
          );
        }
      }

      if (omittedCount > 0) {
        parts.push(`\n(+${omittedCount} entries omitted)`);
      }
    }
  }

  if (styleGuide.trim()) {
    if (parts.length > 0) parts.push('');
    parts.push(
      'Novel-specific translation notes (fill gaps only; subordinate to the output contract, confirmed terms and server-wide guidelines):'
    );
    parts.push(styleGuide.trim());
  }

  return parts.join('\n');
}
