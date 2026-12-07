'use client';

import type { ColumnDef } from '@tanstack/react-table';
import { AlertTriangle, Ban, Check, CheckCheck, Replace, RotateCcw, Star, X } from 'lucide-react';
import { useState, useCallback, useMemo } from 'react';
import { MAX_GLOSSARY_ENTRY_NOTES_CHARS } from '@/app/api/novels/[novelId]/glossary/limits';
import { DataTable } from '@/components/ui/data-table';
import { useTranslation } from '@/lib/i18n/client';
import { isGlossaryName } from '@/modules/translation/domain/glossary-entry';
import { supportsGlossarySpelling } from '@/modules/translation/domain/glossary-usage';
import { GlossarySpellingDialog } from './glossary-spelling-dialog';
import type { GlossaryEntry, Category, FilterTab } from './glossary-editor-types';
import {
  CATEGORIES,
  CATEGORY_I18N_KEYS,
  categoryColor,
  glossaryAlternativeSpellings,
  hasSuggestionConflicts,
  isReadyToConfirm,
  PAGE_SIZE,
  READY_TO_CONFIRM_CONFIDENCE,
  sortSuggestedEntries,
} from './glossary-editor-types';

const addInputClass =
  'min-w-0 rounded-md border border-border bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted/70 focus:border-border-strong focus:outline-none';
const inlineInputClass =
  'w-full rounded-sm border border-border bg-background px-2 py-1 text-sm placeholder:text-muted/70 focus:border-border-strong focus:outline-none';

interface GlossaryEntriesTableProps {
  novelId: string;
  entries: GlossaryEntry[];
  entriesLoading: boolean;
  onEntriesChange: (entries: GlossaryEntry[]) => void;
  onReloadEntries: () => Promise<unknown>;
  onRegenerateEntry?: (entryId: string) => void;
  regenerating?: boolean;
  showToast: (message: string, type: 'success' | 'error') => void;
}

export function GlossaryEntriesTable({
  novelId,
  entries,
  entriesLoading,
  onEntriesChange,
  onReloadEntries,
  onRegenerateEntry,
  regenerating,
  showToast,
}: GlossaryEntriesTableProps) {
  const { t } = useTranslation();

  const categoryLabel = useCallback((cat: Category) => t(CATEGORY_I18N_KEYS[cat]), [t]);

  const filterTabs = [
    { key: 'suggested' as const, label: t('glossary.suggestedTab') },
    ...CATEGORIES.map((key) => ({ key, label: categoryLabel(key) })),
    { key: 'rejected' as const, label: t('glossary.rejectedTab') },
  ];
  const [filterTab, setFilterTab] = useState<FilterTab>('suggested');
  const nameEntries = useMemo(() => entries.filter(isGlossaryName), [entries]);

  const [newTermJa, setNewTermJa] = useState('');
  const [newTermKo, setNewTermKo] = useState('');
  const [newReading, setNewReading] = useState('');
  const [newNotes, setNewNotes] = useState('');
  const [newCategory, setNewCategory] = useState<Category>('character');
  const [adding, setAdding] = useState(false);
  const [bulkConfirming, setBulkConfirming] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTermJa, setEditTermJa] = useState('');
  const [editTermKo, setEditTermKo] = useState('');
  const [editReading, setEditReading] = useState('');
  const [editNotes, setEditNotes] = useState('');
  const [editCategory, setEditCategory] = useState<Category>('character');
  const [editImportance, setEditImportance] = useState(3);
  const [editSaving, setEditSaving] = useState(false);
  const [spellingEntry, setSpellingEntry] = useState<GlossaryEntry | null>(null);
  const entriesById = useMemo(() => new Map(entries.map((entry) => [entry.id, entry])), [entries]);

  const editedEntry = editingId ? entriesById.get(editingId) : undefined;
  const readingChanged = editReading !== (editedEntry?.reading ?? '');
  const notesChanged = editNotes !== (editedEntry?.notes ?? '');
  const editNotesTooLong = notesChanged && editNotes.trim().length > MAX_GLOSSARY_ENTRY_NOTES_CHARS;

  const filteredEntries = useMemo(() => {
    if (filterTab === 'suggested')
      return sortSuggestedEntries(nameEntries.filter((entry) => entry.status === 'suggested'));
    if (filterTab === 'rejected') return nameEntries.filter((entry) => entry.status === 'rejected');
    return nameEntries.filter(
      (entry) => entry.category === filterTab && entry.status === 'confirmed'
    );
  }, [nameEntries, filterTab]);

  const readyToConfirmCount = useMemo(
    () => nameEntries.filter(isReadyToConfirm).length,
    [nameEntries]
  );
  const categoryCounts = useMemo(() => {
    const counts: Record<FilterTab, number> = { suggested: 0, character: 0, place: 0, rejected: 0 };
    for (const entry of nameEntries) {
      counts[entry.status === 'confirmed' ? (entry.category as Category) : entry.status] += 1;
    }
    return counts;
  }, [nameEntries]);

  const addEntry = useCallback(async () => {
    if (adding || !newTermJa.trim() || !newTermKo.trim()) return;
    setAdding(true);
    try {
      const res = await fetch(`/api/novels/${novelId}/glossary/entries`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          termJa: newTermJa.trim(),
          termKo: newTermKo.trim(),
          reading: newReading.trim(),
          notes: newNotes.trim(),
          category: newCategory,
          status: 'confirmed',
          importance: 3,
        }),
      });
      if (!res.ok) throw new Error('Failed to add entry');
      const data = await res.json();
      onEntriesChange([data.entry, ...entries]);
      setNewTermJa('');
      setNewTermKo('');
      setNewReading('');
      setNewNotes('');
      showToast(t('glossary.entryAdded'), 'success');
    } catch {
      showToast(t('glossary.entryAddFailed'), 'error');
    } finally {
      setAdding(false);
    }
  }, [
    adding,
    novelId,
    newTermJa,
    newTermKo,
    newReading,
    newNotes,
    newCategory,
    entries,
    onEntriesChange,
    showToast,
    t,
  ]);

  const startEdit = useCallback((entry: GlossaryEntry) => {
    setEditingId(entry.id);
    setEditTermJa(entry.termJa);
    setEditTermKo(entry.termKo);
    setEditReading(entry.reading ?? '');
    setEditNotes(entry.notes ?? '');
    setEditCategory(entry.category as Category);
    setEditImportance(entry.importance ?? 3);
  }, []);

  const cancelEdit = useCallback(() => {
    setEditingId(null);
  }, []);

  const saveEdit = useCallback(async () => {
    if (!editingId || editSaving || editNotesTooLong || !editTermJa.trim() || !editTermKo.trim())
      return;
    setEditSaving(true);
    try {
      const res = await fetch(`/api/novels/${novelId}/glossary/entries/${editingId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          termJa: editTermJa.trim(),
          termKo: editTermKo.trim(),
          ...(readingChanged && { reading: editReading.trim() }),
          ...(notesChanged && { notes: editNotes.trim() }),
          category: editCategory,
          importance: editImportance,
        }),
      });
      if (!res.ok) throw new Error('Failed to update entry');
      const data = await res.json();
      onEntriesChange(entries.map((e) => (e.id === editingId ? data.entry : e)));
      if (entries.some((e) => e.placeBaseId === editingId)) void onReloadEntries();
      setEditingId(null);
      showToast(t('glossary.entryUpdated'), 'success');
    } catch {
      showToast(t('glossary.entryUpdateFailed'), 'error');
    } finally {
      setEditSaving(false);
    }
  }, [
    novelId,
    editingId,
    editTermJa,
    editTermKo,
    editReading,
    editNotes,
    readingChanged,
    notesChanged,
    editNotesTooLong,
    editSaving,
    editCategory,
    editImportance,
    onReloadEntries,
    entries,
    onEntriesChange,
    showToast,
    t,
  ]);

  const confirmEntry = useCallback(
    async (entryId: string, overrideTermKo?: string) => {
      try {
        const res = await fetch(`/api/novels/${novelId}/glossary/entries/${entryId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            status: 'confirmed',
            confidence: 1,
            ...(overrideTermKo ? { termKo: overrideTermKo } : {}),
          }),
        });
        if (!res.ok) throw new Error('Failed to confirm');
        const data = await res.json();
        onEntriesChange(entries.map((e) => (e.id === entryId ? data.entry : e)));
        showToast(t('glossary.entryUpdated'), 'success');
      } catch {
        showToast(t('glossary.entryUpdateFailed'), 'error');
      }
    },
    [novelId, entries, onEntriesChange, showToast, t]
  );

  const rejectEntry = useCallback(
    async (entryId: string) => {
      try {
        const res = await fetch(`/api/novels/${novelId}/glossary/entries/${entryId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'rejected' }),
        });
        if (!res.ok) throw new Error('Failed to reject');
        const data = await res.json();
        onEntriesChange(entries.map((e) => (e.id === entryId ? data.entry : e)));
        showToast(t('glossary.entryRejected'), 'success');
      } catch {
        showToast(t('glossary.entryRejectFailed'), 'error');
      }
    },
    [novelId, entries, onEntriesChange, showToast, t]
  );

  const bulkConfirmReady = useCallback(async () => {
    if (readyToConfirmCount === 0) return;
    setBulkConfirming(true);
    try {
      const res = await fetch(`/api/novels/${novelId}/glossary/entries/bulk-confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minConfidence: READY_TO_CONFIRM_CONFIDENCE }),
      });
      if (!res.ok) throw new Error('Failed to bulk confirm');
      const data = (await res.json()) as { confirmed: number; entries: GlossaryEntry[] };
      const updatedById = new Map((data.entries ?? []).map((e) => [e.id, e]));
      if (updatedById.size > 0) {
        onEntriesChange(entries.map((e) => updatedById.get(e.id) ?? e));
      }
      showToast(t('glossary.bulkConfirmSuccess', { count: data.confirmed ?? 0 }), 'success');
    } catch {
      showToast(t('glossary.bulkConfirmFailed'), 'error');
    } finally {
      setBulkConfirming(false);
    }
  }, [novelId, readyToConfirmCount, entries, onEntriesChange, showToast, t]);

  const deleteEntry = useCallback(
    async (entryId: string) => {
      try {
        const res = await fetch(`/api/novels/${novelId}/glossary/entries/${entryId}`, {
          method: 'DELETE',
        });
        if (!res.ok) throw new Error('Failed to delete');
        onEntriesChange(entries.filter((e) => e.id !== entryId));
        if (editingId === entryId) setEditingId(null);
        showToast(t('glossary.entryDeleted'), 'success');
      } catch {
        showToast(t('glossary.entryDeleteFailed'), 'error');
      }
    },
    [novelId, entries, editingId, onEntriesChange, showToast, t]
  );

  const columns = useMemo<Array<ColumnDef<GlossaryEntry>>>(
    () => [
      {
        id: 'category',
        accessorKey: 'category',
        header: t('glossary.categoryShort'),
        meta: {
          className: 'w-14 sm:w-20',
          renderCell: ({ row }) => {
            const entry = row.original;
            if (editingId === entry.id) {
              return (
                <select
                  value={editCategory}
                  onChange={(e) => setEditCategory(e.target.value as Category)}
                  title="Category"
                  className="w-full rounded-sm border border-border bg-background px-1 py-1 text-xs focus:outline-none"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {categoryLabel(c)}
                    </option>
                  ))}
                </select>
              );
            }

            return (
              <span
                className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${categoryColor(entry.category)}`}
              >
                {CATEGORY_I18N_KEYS[entry.category as Category]
                  ? categoryLabel(entry.category as Category)
                  : entry.category}
              </span>
            );
          },
        },
      },
      {
        id: 'termJa',
        accessorKey: 'termJa',
        header: 'JP',
        enableSorting: false,
        meta: {
          renderCell: ({ row }) => {
            const entry = row.original;
            if (editingId === entry.id) {
              return (
                <div className="space-y-1">
                  <input
                    type="text"
                    value={editTermJa}
                    aria-label={t('glossary.termJa')}
                    onChange={(e) => setEditTermJa(e.target.value)}
                    className={inlineInputClass}
                  />
                  <input
                    type="text"
                    value={editReading}
                    aria-label={t('glossary.reading')}
                    placeholder={t('glossary.reading')}
                    maxLength={500}
                    onChange={(e) => setEditReading(e.target.value)}
                    className={inlineInputClass}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveEdit();
                    }}
                  />
                </div>
              );
            }

            return (
              <div className="[overflow-wrap:anywhere]">
                <span className="font-medium text-foreground">{entry.termJa}</span>
                {entry.reading ? <p className="text-xs text-muted">{entry.reading}</p> : null}
              </div>
            );
          },
        },
      },
      {
        id: 'termKo',
        accessorKey: 'termKo',
        header: 'KO',
        enableSorting: false,
        meta: {
          renderCell: ({ row }) => {
            const entry = row.original;
            if (editingId === entry.id) {
              return (
                <div className="space-y-1">
                  <input
                    type="text"
                    value={editTermKo}
                    aria-label={t('glossary.termKo')}
                    onChange={(e) => setEditTermKo(e.target.value)}
                    className={inlineInputClass}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveEdit();
                    }}
                  />
                  <input
                    type="text"
                    value={editNotes}
                    aria-label={t('glossary.notes')}
                    placeholder={t('glossary.entryNotesPlaceholder')}
                    title={t('glossary.entryNotesPlaceholder')}
                    maxLength={MAX_GLOSSARY_ENTRY_NOTES_CHARS}
                    onChange={(e) => setEditNotes(e.target.value)}
                    className={inlineInputClass}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) void saveEdit();
                    }}
                  />
                </div>
              );
            }

            const isSuggested = entry.status === 'suggested';
            const ready = isReadyToConfirm(entry);
            const hasConflicts = hasSuggestionConflicts(entry);
            const uniqueAlternates = glossaryAlternativeSpellings(entry);

            return (
              <div className="space-y-1 [overflow-wrap:anywhere]">
                <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-foreground">
                  <span>{entry.termKo}</span>
                  {entry.placeBaseId && entriesById.get(entry.placeBaseId) ? (
                    <span className="text-xs text-muted">
                      {t('glossary.spellingLinked', {
                        term: entriesById.get(entry.placeBaseId)!.termKo,
                      })}
                    </span>
                  ) : null}
                  {isSuggested && hasConflicts ? (
                    <span
                      className="inline-flex items-center gap-0.5 rounded-full bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning"
                      title={t('glossary.conflictBadge')}
                    >
                      <AlertTriangle aria-hidden="true" className="size-3" />
                      {t('glossary.conflictBadge')}
                    </span>
                  ) : isSuggested && ready ? (
                    <span
                      className="inline-flex items-center gap-0.5 rounded-full bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success"
                      title={
                        entry.confidence != null
                          ? `confidence ${entry.confidence.toFixed(2)}`
                          : undefined
                      }
                    >
                      {t('glossary.readyBadge')}
                      {entry.confidence != null ? ` ${entry.confidence.toFixed(1)}` : ''}
                    </span>
                  ) : isSuggested && entry.confidence != null ? (
                    <span
                      className="text-[10px] text-muted"
                      title={`confidence ${entry.confidence.toFixed(2)}`}
                    >
                      {entry.confidence.toFixed(1)}
                    </span>
                  ) : null}
                </div>
                {entry.notes ? <p className="text-xs text-muted">{entry.notes}</p> : null}
                {entry.sourceEvidence ? (
                  <details
                    className="max-w-sm text-xs text-muted"
                    onClick={(event) => event.stopPropagation()}
                  >
                    <summary className="cursor-pointer">
                      {t('glossary.savedEvidence', {
                        count: entry.sourceEvidence.occurrences.length,
                      })}
                    </summary>
                    {entry.sourceEvidence.review?.decision === 'needs_review' ? (
                      <p>{t('glossary.reviewNeeded')}</p>
                    ) : null}
                    {entry.sourceEvidence.review?.decision === 'trivial' ? (
                      <p>{t('glossary.excludedTrivial')}</p>
                    ) : null}
                    {entry.sourceEvidence.review?.decision === 'duplicate' ? (
                      <p>{t('glossary.excludedDuplicate')}</p>
                    ) : null}
                    <ul className="space-y-2 py-1">
                      {entry.sourceEvidence.occurrences.map((occurrence) => (
                        <li key={occurrence.episodeId} className="break-words">
                          <span>
                            {t('glossary.evidenceLocation', {
                              episode: occurrence.episodeNumber,
                              line: occurrence.line,
                            })}
                          </span>
                          <p lang="ja">
                            {occurrence.ja}
                            {occurrence.ruby ? `（${occurrence.ruby}）` : ''}
                          </p>
                          {occurrence.ko ? <p lang="ko">{occurrence.ko}</p> : null}
                        </li>
                      ))}
                    </ul>
                    {entry.sourceEvidence.review?.source ? (
                      <a
                        href={entry.sourceEvidence.review.source.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-accent underline"
                      >
                        {t('glossary.officialEvidence')}
                      </a>
                    ) : null}
                  </details>
                ) : null}
                {uniqueAlternates.length > 0 ? (
                  <div
                    className="flex flex-wrap items-center gap-1 text-[11px] text-muted"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <span>{t('glossary.alternatesLabel')}</span>
                    {uniqueAlternates.slice(0, 3).map((alt) => (
                      <button
                        key={alt}
                        type="button"
                        onClick={() => confirmEntry(entry.id, alt)}
                        className="rounded-full border border-border bg-surface-strong px-2 py-0.5 text-[10px] text-foreground transition-colors hover:border-accent hover:text-accent"
                        title={`${t('glossary.confirm')}: ${alt}`}
                      >
                        {alt}
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          },
        },
      },
      {
        id: 'status',
        accessorKey: 'status',
        header: t('glossary.status'),
        meta: {
          className: 'hidden w-20 text-center sm:table-cell',
          renderCell: ({ row }) => {
            const status = row.original.status;
            const label =
              status === 'confirmed'
                ? t('glossary.statusConfirmed')
                : status === 'rejected'
                  ? t('glossary.statusRejected')
                  : t('glossary.statusSuggested');
            return <span className="text-xs text-muted">{label}</span>;
          },
        },
      },
      {
        id: 'importance',
        accessorKey: 'importance',
        header: t('glossary.importance'),
        meta: {
          className: 'hidden w-20 text-center sm:table-cell',
          renderCell: ({ row }) => {
            const entry = row.original;
            if (editingId === entry.id) {
              return (
                <select
                  value={editImportance}
                  onChange={(e) => setEditImportance(Number(e.target.value))}
                  title="Importance"
                  className="w-full rounded-sm border border-border bg-background px-1 py-1 text-center text-xs focus:outline-none"
                >
                  {[1, 2, 3, 4, 5].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              );
            }

            const filled = Math.min(Math.max(entry.importance, 0), 5);
            return (
              <span
                className="inline-flex items-center justify-center gap-0.5 text-muted/60"
                aria-label={`${filled} / 5`}
              >
                {[1, 2, 3, 4, 5].map((n) => (
                  <Star
                    key={n}
                    aria-hidden="true"
                    className={`size-3 ${n <= filled ? 'fill-current text-accent/80' : 'opacity-30'}`}
                  />
                ))}
              </span>
            );
          },
        },
      },
      {
        id: 'actions',
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        meta: {
          className: 'w-24 sm:w-28',
          renderCell: ({ row }) => {
            const entry = row.original;
            if (editingId === entry.id) {
              return (
                <div
                  className="flex flex-wrap items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={saveEdit}
                    disabled={editSaving || editNotesTooLong}
                    className="rounded-sm px-2 py-1 text-xs text-accent transition-colors hover:bg-accent/10"
                    aria-label={t('glossary.save')}
                  >
                    {editSaving ? '...' : t('glossary.save')}
                  </button>
                  <button
                    type="button"
                    onClick={cancelEdit}
                    className="rounded-sm px-2 py-1 text-xs text-muted transition-colors hover:bg-surface-strong"
                    aria-label={t('glossary.cancel')}
                  >
                    {t('glossary.cancel')}
                  </button>
                </div>
              );
            }

            const isSuggested = entry.status === 'suggested';
            const isRejected = entry.status === 'rejected';
            return (
              <div
                className="flex flex-wrap items-center justify-end gap-1"
                onClick={(e) => e.stopPropagation()}
              >
                {onRegenerateEntry ? (
                  <button
                    type="button"
                    onClick={() => onRegenerateEntry(entry.id)}
                    disabled={regenerating}
                    className="rounded-sm p-1.5 text-muted transition-colors hover:bg-surface-strong disabled:opacity-50"
                    aria-label={t('glossary.regenerateEntry', { term: entry.termJa })}
                    title={t('glossary.regenerateEntry', { term: entry.termJa })}
                  >
                    <RotateCcw aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
                {entry.status === 'confirmed' &&
                !entry.placeBaseId &&
                supportsGlossarySpelling(entry) ? (
                  <button
                    type="button"
                    onClick={() => setSpellingEntry(entry)}
                    className="rounded-sm p-1.5 text-accent transition-colors hover:bg-accent/10"
                    aria-label={t('glossary.spellingAction')}
                    title={t('glossary.spellingAction')}
                  >
                    <Replace aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
                {isSuggested || isRejected ? (
                  <button
                    type="button"
                    onClick={() => confirmEntry(entry.id)}
                    className="rounded-sm p-1.5 text-success transition-colors hover:bg-success/10"
                    aria-label={t(isRejected ? 'glossary.restoreEntry' : 'glossary.confirm')}
                    title={t(isRejected ? 'glossary.restoreEntry' : 'glossary.confirm')}
                  >
                    <Check aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
                {isSuggested ? (
                  <button
                    type="button"
                    onClick={() => rejectEntry(entry.id)}
                    className="rounded-sm p-1.5 text-warning transition-colors hover:bg-warning/10"
                    aria-label={t('glossary.reject')}
                    title={t('glossary.reject')}
                  >
                    <Ban aria-hidden="true" className="size-3.5" />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => deleteEntry(entry.id)}
                  className="rounded-sm p-1.5 text-muted transition-colors hover:bg-error/10 hover:text-error"
                  aria-label={t('glossary.delete')}
                  title={t('glossary.delete')}
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </div>
            );
          },
        },
      },
    ],
    [
      cancelEdit,
      categoryLabel,
      confirmEntry,
      deleteEntry,
      editCategory,
      editImportance,
      editNotes,
      editNotesTooLong,
      editReading,
      editSaving,
      editTermJa,
      editTermKo,
      editingId,
      entriesById,
      rejectEntry,
      onRegenerateEntry,
      regenerating,
      saveEdit,
      t,
    ]
  );

  return (
    <div className="space-y-3">
      {spellingEntry ? (
        <GlossarySpellingDialog
          novelId={novelId}
          entry={spellingEntry}
          onClose={() => setSpellingEntry(null)}
          onApply={(count) => {
            showToast(t('glossary.spellingApplied', { count }), 'success');
            void onReloadEntries();
          }}
        />
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-medium text-foreground">
          {t('glossary.entries')}
          {!entriesLoading && (
            <span className="ml-2 text-xs font-normal text-muted">({filteredEntries.length})</span>
          )}
        </h3>
        {filterTab === 'suggested' && readyToConfirmCount > 0 && (
          <button
            type="button"
            onClick={bulkConfirmReady}
            disabled={bulkConfirming}
            className="btn-pill btn-accent inline-flex items-center gap-1.5 px-3 py-1 text-xs"
          >
            <CheckCheck aria-hidden="true" className="size-3.5" />
            {bulkConfirming
              ? t('glossary.bulkConfirming')
              : t('glossary.bulkConfirmReady', { count: readyToConfirmCount })}
          </button>
        )}
      </div>

      <form
        aria-label={t('glossary.addEntry')}
        className="flex flex-col gap-2 rounded-lg border border-border bg-surface p-3 sm:flex-row"
        onSubmit={(event) => {
          event.preventDefault();
          void addEntry();
        }}
      >
        <div className="grid min-w-0 flex-1 grid-cols-2 gap-2">
          <input
            type="text"
            value={newTermJa}
            onChange={(e) => setNewTermJa(e.target.value)}
            aria-label={t('glossary.termJa')}
            placeholder={t('glossary.termJa')}
            className={addInputClass}
          />
          <input
            type="text"
            value={newTermKo}
            onChange={(e) => setNewTermKo(e.target.value)}
            aria-label={t('glossary.termKo')}
            placeholder={t('glossary.termKo')}
            className={addInputClass}
          />
          <input
            type="text"
            value={newReading}
            onChange={(e) => setNewReading(e.target.value)}
            aria-label={t('glossary.reading')}
            placeholder={t('glossary.reading')}
            maxLength={500}
            className={addInputClass}
          />
          <input
            type="text"
            value={newNotes}
            onChange={(e) => setNewNotes(e.target.value)}
            aria-label={t('glossary.notes')}
            placeholder={t('glossary.entryNotesPlaceholder')}
            title={t('glossary.entryNotesPlaceholder')}
            maxLength={MAX_GLOSSARY_ENTRY_NOTES_CHARS}
            className={addInputClass}
          />
        </div>
        <div className="flex items-center justify-between gap-2 sm:shrink-0 sm:flex-col sm:items-stretch">
          <select
            value={newCategory}
            onChange={(e) => setNewCategory(e.target.value as Category)}
            aria-label={t('glossary.category')}
            className={addInputClass}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {categoryLabel(c)}
              </option>
            ))}
          </select>
          <button
            type="submit"
            disabled={adding || !newTermJa.trim() || !newTermKo.trim()}
            className="btn-pill btn-accent whitespace-nowrap px-4 py-2 text-xs"
          >
            {adding ? '...' : t('glossary.addEntry')}
          </button>
        </div>
      </form>

      <div className="flex flex-wrap gap-1">
        {filterTabs.map((tab) => (
          <button
            key={tab.key}
            type="button"
            onClick={() => setFilterTab(tab.key)}
            aria-pressed={filterTab === tab.key}
            className={`rounded-full px-3 py-1 text-xs font-medium transition-colors ${
              filterTab === tab.key
                ? 'bg-accent text-accent-contrast'
                : 'bg-surface-strong text-muted hover:text-foreground'
            }`}
          >
            {tab.label} <span className="ml-1 opacity-60">{categoryCounts[tab.key] ?? 0}</span>
          </button>
        ))}
      </div>

      {entriesLoading ? (
        <p className="py-4 text-center text-xs text-muted">{t('glossary.loading')}</p>
      ) : nameEntries.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted">{t('glossary.noEntries')}</p>
      ) : filteredEntries.length === 0 ? (
        <p className="py-6 text-center text-xs text-muted">
          {filterTab === 'suggested'
            ? t('glossary.noSuggestedEntries')
            : t('glossary.noMatchingEntries')}
        </p>
      ) : (
        <div className="min-w-0 overflow-x-auto [&_table]:table-fixed sm:[&_table]:table-auto">
          <DataTable
            columns={columns}
            data={filteredEntries}
            emptyLabel={t('glossary.noEntries')}
            defaultSorting={filterTab === 'suggested' ? [] : [{ id: 'importance', desc: true }]}
            pageSize={PAGE_SIZE}
            resetKey={filterTab}
            getRowClassName={(entry) =>
              editingId === entry.id
                ? 'border-accent/20 bg-accent/5'
                : hasSuggestionConflicts(entry)
                  ? 'border-warning/40 bg-warning/5 hover:bg-warning/10'
                  : isReadyToConfirm(entry)
                    ? 'border-success/30 bg-success/5 hover:bg-success/10'
                    : 'hover:bg-surface-strong/30'
            }
            onRowClick={(entry) => {
              if (editingId !== entry.id) startEdit(entry);
            }}
          />
        </div>
      )}
    </div>
  );
}
