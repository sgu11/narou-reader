import { createContext, createElement, useContext, useMemo, useState, type ReactNode } from 'react';
import type { V2GlossaryItem } from '@v2/types/api';

export type InspectorTab = 'glossary' | 'pipeline' | 'typo';

interface InspectorState {
  inspectorOpen: boolean;
  activeTab: InspectorTab;
  activeNovelId: string | null;
  activeGlossaryItems: V2GlossaryItem[];
  selectedTermId: string | null;
  commandPaletteOpen: boolean;
  openRegisterDialog: boolean;
}

interface InspectorActions {
  openInspector: (
    tab?: InspectorTab,
    context?: { novelId?: string | null; glossaryItems?: V2GlossaryItem[]; termId?: string | null }
  ) => void;
  closeInspector: () => void;
  setActiveTab: (activeTab: InspectorTab) => void;
  setActiveNovelId: (activeNovelId: string | null) => void;
  setActiveGlossaryItems: (activeGlossaryItems: V2GlossaryItem[]) => void;
  setNovelContext: (activeNovelId: string | null, activeGlossaryItems?: V2GlossaryItem[]) => void;
  setSelectedTermId: (selectedTermId: string | null) => void;
  setCommandPaletteOpen: (commandPaletteOpen: boolean) => void;
  openCommandPalette: () => void;
  closeCommandPalette: () => void;
  setOpenRegisterDialog: (openRegisterDialog: boolean) => void;
  closeRegisterDialog: () => void;
}

const initialState: InspectorState = {
  inspectorOpen: false,
  activeTab: 'glossary',
  activeNovelId: null,
  activeGlossaryItems: [],
  selectedTermId: null,
  commandPaletteOpen: false,
  openRegisterDialog: false,
};

const InspectorStateContext = createContext(initialState);
const InspectorActionsContext = createContext<InspectorActions | null>(null);

export function InspectorProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState(initialState);
  const actions = useMemo<InspectorActions>(() => {
    const update = (patch: Partial<InspectorState>) =>
      setState((previous) => ({ ...previous, ...patch }));
    const setNovelContext = (
      activeNovelId: string | null,
      activeGlossaryItems: V2GlossaryItem[] = []
    ) => {
      setState((previous) => ({
        ...previous,
        activeNovelId,
        activeGlossaryItems,
        selectedTermId: previous.activeNovelId === activeNovelId ? previous.selectedTermId : null,
      }));
    };
    return {
      openInspector: (tab, context) =>
        setState((previous) => {
          const activeNovelId =
            context?.novelId === undefined ? previous.activeNovelId : context.novelId;
          const sameNovel = activeNovelId === previous.activeNovelId;
          return {
            ...previous,
            inspectorOpen: true,
            activeTab: tab ?? previous.activeTab,
            activeNovelId,
            activeGlossaryItems:
              context?.glossaryItems ?? (sameNovel ? previous.activeGlossaryItems : []),
            selectedTermId:
              context?.termId === undefined
                ? sameNovel
                  ? previous.selectedTermId
                  : null
                : context.termId,
          };
        }),
      closeInspector: () => update({ inspectorOpen: false }),
      setActiveTab: (activeTab) => update({ activeTab }),
      setActiveNovelId: (activeNovelId) => setNovelContext(activeNovelId),
      setActiveGlossaryItems: (activeGlossaryItems) => update({ activeGlossaryItems }),
      setNovelContext,
      setSelectedTermId: (selectedTermId) => update({ selectedTermId }),
      setCommandPaletteOpen: (commandPaletteOpen) => update({ commandPaletteOpen }),
      openCommandPalette: () => update({ commandPaletteOpen: true }),
      closeCommandPalette: () => update({ commandPaletteOpen: false }),
      setOpenRegisterDialog: (openRegisterDialog) => update({ openRegisterDialog }),
      closeRegisterDialog: () => update({ openRegisterDialog: false }),
    };
  }, []);

  return createElement(
    InspectorActionsContext.Provider,
    { value: actions },
    createElement(InspectorStateContext.Provider, { value: state }, children)
  );
}

export function useInspectorActions() {
  const actions = useContext(InspectorActionsContext);
  if (!actions) throw new Error('useInspector requires InspectorProvider');
  return actions;
}

export function useInspector() {
  return { ...useContext(InspectorStateContext), ...useInspectorActions() };
}
