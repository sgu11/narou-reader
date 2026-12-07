export const READING_PREPARATION_SCOPES = [1, 10, 50, 'all'] as const;
export type ReadingPreparationScope = (typeof READING_PREPARATION_SCOPES)[number];

export interface ReadingWindow {
  after: number;
  scope: ReadingPreparationScope;
  through?: number;
}

export interface ReadingPreparationPreview {
  through: number;
  total: number;
  collect: number;
  translate: number;
}

export interface ReadingNextEpisode {
  id: string;
  number: number;
  state: 'idle' | 'collecting' | 'queued' | 'translating' | 'ready' | 'failed';
  hasSource: boolean;
  sessionId?: string | null;
}

export interface ReadingPreparationRun {
  id: string;
  state: 'queued' | 'running' | 'stalled' | 'completed' | 'cancelled';
  total: number;
  ready: number;
  failed: number;
  sourceFailed: number;
}

export interface ReadingPreparation {
  next: ReadingNextEpisode | null;
  run: ReadingPreparationRun | null;
  active: boolean;
  completedNovel: boolean;
  remaining: number;
  noAdditionalWork?: boolean;
}
