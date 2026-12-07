'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/lib/i18n/client';
import { lineRepairResultSchema, type LineRepairResult } from '@/modules/reader/api/schemas';
import type { ReaderLine } from '@/modules/reader/domain/warning-lines';

const errors: Record<string, TranslationKey> = {
  active_translation: 'reader.lineRepairActive',
  stale_edition: 'reader.lineRepairStale',
  stale_line: 'reader.lineRepairStale',
  invalid_replacement: 'reader.lineRepairInvalid',
  invalid_input: 'reader.lineRepairInvalid',
  unaligned: 'reader.lineRepairUnaligned',
};

export function ReaderLineEditor({
  episodeId,
  position,
  editionId,
  before,
  onSaved,
  onCancel,
}: {
  episodeId: string;
  position: ReaderLine;
  editionId: string;
  before: string;
  onSaved: (result: LineRepairResult) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [after, setAfter] = useState(before);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const submitted = useRef(false);
  const valid = !!after.trim() && after !== before && !/[\r\n\u0000\u2028\u2029]/u.test(after);
  useEffect(() => textarea.current?.focus({ preventScroll: true }), []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || submitted.current) return;
    submitted.current = true;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/translations/episodes/${episodeId}/line-repair`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ editionId, ...position, before, after }),
        signal: AbortSignal.timeout(20_000),
      });
      const data = await res.json();
      if (!res.ok) {
        const code = typeof data?.error === 'string' ? data.error : '';
        setError(Object.hasOwn(errors, code) ? errors[code] : 'reader.lineRepairFailed');
        return;
      }
      onSaved(lineRepairResultSchema.parse(data));
    } catch {
      setError('reader.lineRepairFailed');
    } finally {
      submitted.current = false;
      setSaving(false);
    }
  }

  return (
    <form
      onSubmit={save}
      aria-busy={saving}
      className="my-2 space-y-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
    >
      <textarea
        ref={textarea}
        aria-label={t('reader.lineRepairInput')}
        lang="ko"
        rows={2}
        readOnly={saving}
        value={after}
        onChange={(event) => setAfter(event.target.value)}
        className="block w-full resize-y rounded-md border border-border bg-background px-2.5 py-2 text-foreground focus-visible:outline-2 focus-visible:outline-accent"
      />
      {error && (
        <p role="alert" className="text-xs text-error">
          {t(error)}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" variant="solid" disabled={!valid || saving}>
          {t(saving ? 'reader.lineRepairSaving' : 'reader.lineRepairSave')}
        </Button>
        <Button size="sm" onClick={onCancel} disabled={saving}>
          {t('reader.cancel')}
        </Button>
      </div>
    </form>
  );
}
