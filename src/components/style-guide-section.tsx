'use client';

import { useId, useState } from 'react';
import { MAX_NOVEL_NOTES_CHARS } from '@/app/api/novels/[novelId]/glossary/limits';
import { useTranslation } from '@/lib/i18n/client';

interface StyleGuideSectionProps {
  novelId: string;
  glossary: string | null;
  onGlossaryChange: (glossary: string) => void;
  showToast: (message: string, type: 'success' | 'error') => void;
}

export function StyleGuideSection({
  novelId,
  glossary,
  onGlossaryChange,
  showToast,
}: StyleGuideSectionProps) {
  const { t, locale } = useTranslation();
  const inputId = useId();
  const [saving, setSaving] = useState(false);
  const length = glossary?.length ?? 0;
  const tooLong = length > MAX_NOVEL_NOTES_CHARS;
  const limit = MAX_NOVEL_NOTES_CHARS.toLocaleString(locale);

  async function saveNotes() {
    if (glossary === null || tooLong || saving) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/novels/${novelId}/glossary`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ glossary }),
      });
      if (!res.ok) throw new Error('Could not save translation notes');
      showToast(t('glossary.notesSaved'), 'success');
    } catch {
      showToast(t('glossary.saveFailed'), 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
      <h3 className="text-sm font-medium text-foreground">
        <label htmlFor={inputId}>{t('glossary.translationNotes')}</label>
      </h3>
      <p id={`${inputId}-hint`} className="text-xs text-muted">
        {t('glossary.translationNotesHint')}
      </p>
      <textarea
        id={inputId}
        value={glossary ?? ''}
        disabled={saving || glossary === null}
        onChange={(event) => onGlossaryChange(event.target.value)}
        aria-invalid={tooLong}
        aria-describedby={`${inputId}-hint ${inputId}-count${tooLong ? ` ${inputId}-warning` : ''}`}
        rows={6}
        className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm leading-relaxed text-foreground focus:border-border-strong focus:outline-none"
      />

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => void saveNotes()}
          disabled={saving || glossary === null || tooLong}
          className="btn-pill btn-accent text-xs"
        >
          {saving ? t('settings.saving') : t('glossary.save')}
        </button>
        <button
          type="button"
          onClick={() => {
            if (window.confirm(t('glossary.clearNotesConfirm'))) onGlossaryChange('');
          }}
          disabled={saving || !glossary}
          className="btn-pill btn-secondary text-xs"
        >
          {t('glossary.clearNotes')}
        </button>
        <p
          id={`${inputId}-count`}
          className={`ml-auto whitespace-nowrap text-xs tabular-nums ${tooLong ? 'text-error' : 'text-muted'}`}
        >
          {length.toLocaleString(locale)} / {limit}
        </p>
      </div>
      {tooLong ? (
        <p id={`${inputId}-warning`} className="text-xs text-error">
          {t('glossary.notesTooLong', { limit })}
        </p>
      ) : null}
    </section>
  );
}
