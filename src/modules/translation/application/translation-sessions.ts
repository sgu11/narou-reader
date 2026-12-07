export interface SessionAdvancePayload {
  sessionId: string;
  novelId: string;
  ownerUserId: string;
  episodeIds: string[];
  currentIndex: number;
  reorderAttempts?: number;
  translationAttempts?: number;
}

export interface SessionSummaryPayload {
  sessionId: string;
  novelId: string;
  ownerUserId: string;
  episodeId: string;
  translationId: string;
  episodeNumber: number;
  episodeIds: string[];
  currentIndex: number;
}

export function resolveSessionModelName(input: {
  explicitModelName?: string;
  settingsModelName?: string;
  workloadOverrides?: Partial<Record<string, string>> | null;
  envDefaultModelName: string;
}): string {
  return (
    input.explicitModelName ??
    input.workloadOverrides?.translate ??
    input.settingsModelName ??
    input.envDefaultModelName
  );
}

export function chooseSessionConflictAction(input: {
  status: string;
}): 'process' | 'advance' | 'wait' {
  if (input.status === 'available') return 'advance';
  if (input.status === 'queued' || input.status === 'failed') return 'process';
  return 'wait';
}

export {
  ActiveTranslationSessionError,
  InvalidEpisodeWorkModel,
  NoUntranslatedEpisodesError,
  advanceSession,
  createTranslationSession,
  generateSessionSummary,
  resolveSessionWorkerModel,
} from './translation-session-safety';
