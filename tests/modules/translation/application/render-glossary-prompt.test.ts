import { describe, expect, it } from 'vitest';
import { renderGlossaryPrompt } from '@/modules/translation/application/render-glossary-prompt';

describe('renderGlossaryPrompt', () => {
  it('renders the notes as gap-fill guidance and preserves over-limit legacy text', () => {
    const legacyNotes = '선장은 부두령이라 부른다.'.repeat(200);
    const prompt = renderGlossaryPrompt([], legacyNotes, { includeGlossaryTable: false });

    expect(prompt).toBe(
      'Novel-specific translation notes (fill gaps only; subordinate to the output contract, confirmed terms and server-wide guidelines):\n' +
        legacyNotes
    );
    expect(renderGlossaryPrompt([], '  \n ')).toBe('');
  });

  it('omits non-name categories', () => {
    const prompt = renderGlossaryPrompt(
      [
        {
          termJa: '未知語',
          termKo: '미지어',
          reading: null,
          category: 'custom',
          notes: null,
          importance: 1,
        },
        {
          termJa: '主人公',
          termKo: '주인공',
          reading: null,
          category: 'character',
          notes: null,
          importance: 5,
        },
      ],
      ''
    );

    expect(prompt).toContain('### Characters');
    expect(prompt).not.toContain('未知語');
  });

  it('filters standalone glossary prompts to episode-matched entries plus importance-5 core cast', () => {
    const entries = [
      {
        termJa: '主人公',
        termKo: '주인공',
        reading: null,
        category: 'character',
        notes: null,
        importance: 5,
      },
      {
        termJa: '王都',
        termKo: '왕도',
        reading: null,
        category: 'place',
        notes: null,
        importance: 3,
      },
      {
        termJa: '未登場',
        termKo: '미등장',
        reading: null,
        category: 'character',
        notes: null,
        importance: 3,
      },
    ];
    const standalone = renderGlossaryPrompt(entries, '', {
      sessionMode: false,
      sourceText: '王都へ行く。',
    });
    expect(standalone).toContain('主人公');
    expect(standalone).toContain('王都');
    expect(standalone).not.toContain('未登場');

    const session = renderGlossaryPrompt(entries, '', {
      sessionMode: true,
      sourceText: '王都へ行く。',
    });
    expect(session).toContain('未登場');

    const lean = renderGlossaryPrompt(entries, '## 말투 / 화자\n- 차분한 서술', {
      includeGlossaryTable: false,
    });
    expect(lean).toContain('차분한 서술');
    expect(lean).not.toContain('主人公');
    expect(lean).not.toContain('未登場');
  });
});
