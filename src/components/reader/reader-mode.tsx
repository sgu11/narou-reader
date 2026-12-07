'use client';

import {
  createContext,
  useContext,
  useLayoutEffect,
  useEffect,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type {
  LineRepairResult,
  ReaderEdition,
  ReaderTranslationResult,
} from '@/modules/reader/api/schemas';
import { normalizeNewlines } from '@/modules/translation/domain/line-structure';
import {
  captureOfflineProfileSnapshot,
  isOfflineProfileSnapshotCurrent,
} from '@/lib/offline/profile';
import { readSessionForRestore } from '@/lib/offline/reading-session';
import { getVisibleReaderParagraphs } from './reader-paragraphs';

export type ReaderMode = 'ja' | 'ko' | 'both';

interface Presentation {
  mode: ReaderMode;
  translation: ReaderTranslationResult | null;
}

interface ReaderModeContext extends Presentation {
  editions: ReaderEdition[];
  setEditions: Dispatch<SetStateAction<ReaderEdition[]>>;
  inspectLines: boolean;
  setInspectLines: Dispatch<SetStateAction<boolean>>;
  warningsOpen: boolean;
  setWarningsOpen: Dispatch<SetStateAction<boolean>>;
  publishLineRepair: (previousId: string, modelName: string, result: LineRepairResult) => void;
  update: (
    mode: ReaderMode | ((current: ReaderMode) => ReaderMode),
    translation: ReaderTranslationResult | null
  ) => void;
}

interface Position {
  anchor: string | undefined;
  index: number;
  count: number;
  top: number;
  mode: ReaderMode;
}

const Context = createContext<ReaderModeContext | null>(null);
const emptyEditions: ReaderEdition[] = [];

export function useOptionalReaderMode() {
  return useContext(Context);
}

export function useReaderMode() {
  const value = useContext(Context);
  if (!value) throw new Error('Missing ReaderModeProvider');
  return value;
}

export function ReaderModeProvider({
  episodeId,
  initialMode,
  initialTranslation,
  initialEditions = emptyEditions,
  lastReadAt,
  restoreSession = true,
  children,
}: {
  episodeId: string;
  initialMode: ReaderMode;
  initialTranslation: ReaderTranslationResult | null;
  initialEditions?: ReaderEdition[];
  lastReadAt?: string | null;
  restoreSession?: boolean;
  children: ReactNode;
}) {
  const [presentation, setPresentation] = useState<Presentation>({
    mode: initialMode,
    translation: initialTranslation,
  });
  const [editions, setEditions] = useState(initialEditions);
  const [inspectLines, setInspectLines] = useState(false);
  const [warningsOpen, setWarningsOpen] = useState(false);
  useEffect(() => {
    if (!restoreSession) return;
    const profile = captureOfflineProfileSnapshot();
    const saved = profile && readSessionForRestore(profile.profileKey, episodeId, lastReadAt);
    if (!profile || !saved || !initialTranslation || saved.translationId !== initialTranslation.id)
      return;
    const mode = saved.mode === 'ko' && !initialTranslation.translatedText ? 'ja' : saved.mode;
    let canceled = false;
    queueMicrotask(() => {
      if (!canceled && isOfflineProfileSnapshotCurrent(profile)) {
        setPresentation({ mode, translation: initialTranslation });
      }
    });
    return () => {
      canceled = true;
    };
  }, [episodeId, initialTranslation, lastReadAt, restoreSession]);
  const committed = useRef(presentation);
  const pending = useRef<{ position: Position | null } | null>(null);

  const update: ReaderModeContext['update'] = (nextMode, translation) => {
    const current = committed.current;
    const requestedMode = typeof nextMode === 'function' ? nextMode(current.mode) : nextMode;
    const mode =
      !translation || (requestedMode === 'ko' && !translation.translatedText)
        ? 'ja'
        : requestedMode;
    if (mode === current.mode && translation === current.translation) return;
    const paragraphs = getVisibleReaderParagraphs(episodeId);
    let top = 0;
    const index = paragraphs.findIndex((paragraph) => {
      const rect = paragraph.getBoundingClientRect();
      top = rect.top;
      return rect.bottom > 0 && top < window.innerHeight;
    });
    pending.current = {
      position:
        index < 0
          ? null
          : {
              anchor: paragraphs[index].dataset.readerParagraph,
              index,
              count: paragraphs.length,
              top,
              mode: current.mode,
            },
    };
    setPresentation({ mode, translation });
  };

  function publishLineRepair(previousId: string, modelName: string, result: LineRepairResult) {
    const metadata = {
      id: result.editionId,
      modelName,
      isCanonical: true,
      origin: result.origin,
      completedAt: result.completedAt,
      hasWarnings: result.qualityWarnings.length > 0,
    };
    setEditions((current) => [
      metadata,
      ...current.map((edition) =>
        edition.isCanonical ? { ...edition, isCanonical: false } : edition
      ),
    ]);
    const current = committed.current;
    if (current.translation?.id !== previousId) {
      if (current.translation?.canRepairLines) {
        update(current.mode, { ...current.translation, canRepairLines: false, isCanonical: false });
      }
      return;
    }
    update(current.mode, {
      ...current.translation,
      ...metadata,
      translatedText: normalizeOptionalText(result.translatedText),
      translatedPreface: normalizeOptionalText(result.translatedPreface),
      translatedAfterword: normalizeOptionalText(result.translatedAfterword),
      qualityWarnings: result.qualityWarnings,
    });
  }

  useLayoutEffect(() => {
    committed.current = presentation;
    const change = pending.current;
    if (!change) return;
    pending.current = null;
    const { position } = change;
    if (position) {
      const paragraphs = getVisibleReaderParagraphs(episodeId);
      const bothUseSourceIndexes = position.mode !== 'ko' && presentation.mode !== 'ko';
      const exact =
        bothUseSourceIndexes || position.count === paragraphs.length
          ? paragraphs.find((paragraph) => paragraph.dataset.readerParagraph === position.anchor)
          : undefined;
      const fraction = position.index / Math.max(1, position.count - 1);
      const target = exact ?? paragraphs[Math.round(fraction * (paragraphs.length - 1))];
      if (target) {
        window.scrollBy({
          top: target.getBoundingClientRect().top - position.top,
          behavior: 'instant',
        });
      }
    }

    window.dispatchEvent(
      new CustomEvent('reader-language-change', {
        detail: {
          episodeId,
          mode: presentation.mode,
          translationId: presentation.translation?.id ?? null,
          language: presentation.mode === 'ja' ? 'ja' : 'ko',
        },
      })
    );
  }, [episodeId, presentation]);

  return (
    <Context.Provider
      value={{
        ...presentation,
        update,
        editions,
        setEditions,
        inspectLines,
        setInspectLines,
        warningsOpen,
        setWarningsOpen,
        publishLineRepair,
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function normalizeOptionalText(text: string | null) {
  return text === null ? null : normalizeNewlines(text);
}
