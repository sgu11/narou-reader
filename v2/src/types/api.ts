import type { TranslationAttempt } from '../../../src/modules/translation/api/schemas';

export type V2SourceType = 'syosetu' | 'nocturne' | 'kakuyomu' | 'alphapolis' | 'tales' | 'unknown';

export interface V2ProfileSummary {
  id: string;
  name: string;
  isActive: boolean;
}

export interface V2BootstrapResponse {
  activeProfile: V2ProfileSummary | null;
  profiles: V2ProfileSummary[];
  locale: 'ko' | 'en';
  adultContentEnabled: boolean;
  translation: {
    provider: string;
    modelName: string;
    favoriteModels: string[];
  };
  counts: {
    libraryTotal: number;
    newEpisodesNovels: number;
    queueRunning: number;
    queueQueued: number;
    queueStalled: number;
  };
  serverTime: string;
}

export interface V2LibraryIndexItem {
  novelId: string;
  sourceType: V2SourceType;
  sourceId: string;
  titleJa: string;
  titleKo: string | null;
  authorName: string | null;
  coverImageUrl: string | null;
  synopsisKo: string | null;
  synopsisJa: string | null;
  isCompleted: boolean;
  totalEpisodes: number;
  fetchedEpisodes: number;
  translatedEpisodes: number;
  readEpisodes: number;
  hasNewEpisodes: boolean;
  newEpisodeCount: number;
  activeTranslationCount: number;
  currentEpisodeId: string | null;
  currentEpisodeNumber: number | null;
  currentEpisodeTitleKo: string | null;
  currentEpisodeTitleJa: string | null;
  currentLanguage: 'ja' | 'ko' | null;
  progressPercent: number | null;
  lastReadAt: string | null;
  subscribedAt: string;
  updatedAt: string;
}

export interface V2LibraryIndexResponse {
  items: V2LibraryIndexItem[];
  continueReading: V2LibraryIndexItem | null;
  filterCounts: {
    all: number;
    reading: number;
    new: number;
    pending: number;
    completed: number;
  };
  generatedAt: string;
}

export interface V2GlossaryItem {
  id: string;
  termJa: string;
  reading: string | null;
  termKo: string;
  category: 'character' | 'place' | 'term' | 'skill' | 'honorific';
  status: 'confirmed' | 'suggested' | 'rejected';
  notes: string | null;
  importance: number;
}

export interface V2AlignedPair {
  id: string;
  section: 'preface' | 'body' | 'afterword';
  lineIndex: number;
  ja: string;
  ko: string;
}

export interface V2ReaderEpisodeResponse {
  novel: {
    id: string;
    titleJa: string;
    titleKo: string | null;
    titleNormalized: string | null;
    sourceId: string;
    updateScheduleText: string | null;
  };
  sourceType: V2SourceType;
  novelCoverImageUrl: string | null;
  episode: {
    id: string;
    episodeNumber: number;
    titleJa: string | null;
    titleKo: string | null;
    sourceTextJa: string | null;
    fetchStatus?: 'pending' | 'fetching' | 'fetched' | 'failed';
    sourceChecksum?: string | null;
    prefaceJa: string | null;
    afterwordJa: string | null;
  };
  translation: {
    id: string;
    status: 'queued' | 'processing' | 'available' | 'failed';
    translatedText: string | null;
    translatedPreface: string | null;
    translatedAfterword: string | null;
    provider: string | null;
    modelName: string | null;
    errorMessage: string | null;
    hasWarnings: boolean;
    canRepairLines?: boolean;
    isCanonical?: boolean;
    qualityWarnings?: Array<{
      code: string;
      message: string;
      severity: 'info' | 'warning' | 'error';
    }>;
  } | null;
  translationAttempt?: TranslationAttempt | null;
  translations: Array<{
    id: string;
    modelName: string;
    completedAt: string | null;
    isCanonical?: boolean;
    hasWarnings?: boolean;
  }>;
  configuredModel: string;
  favoriteModels: string[];
  navigation: {
    prevEpisodeId: string | null;
    nextEpisodeId: string | null;
    prev: {
      id: string;
      episodeNumber: number;
      titleJa: string | null;
      titleKo?: string | null;
    } | null;
    next: {
      id: string;
      episodeNumber: number;
      titleJa: string | null;
      titleKo?: string | null;
    } | null;
    totalEpisodes: number | null;
    toc: Array<{
      id: string;
      episodeNumber: number;
      titleJa: string | null;
      titleKo: string | null;
    }>;
  };
  progress: {
    currentLanguage: 'ja' | 'ko';
    lastReadAt?: string;
    scrollAnchor: string | null;
    progressPercent: number | null;
  } | null;
  v2Glossary: V2GlossaryItem[];
  alignedPairs: V2AlignedPair[];
  styleGuide: string | null;
}

export interface V2NovelEpisodeRow {
  id: string;
  episodeNumber: number;
  titleJa: string | null;
  titleKo: string | null;
  fetchStatus: string;
  translationStatus: 'none' | 'queued' | 'processing' | 'available' | 'failed';
  translationModel: string | null;
  hasWarnings: boolean;
  hasResidueWarning?: boolean;
}

export interface V2NovelDetailResponse {
  novel: V2LibraryIndexItem & {
    sourceUrl: string | null;
    isSubscribed: boolean;
    styleGuide: string | null;
  };
  episodes: V2NovelEpisodeRow[];
  translatedByModel: Array<{ modelName: string; translatedEpisodes: number }>;
  residueWarningCount?: number;
  glossary: V2GlossaryItem[];
  activeSession: {
    id: string;
    status: string;
    doneCount: number;
    totalCount: number;
    failedCount: number;
    modelName: string | null;
  } | null;
}

export type V2Theme = 'paper' | 'bunko' | 'ink';
export type V2ReaderFont = 'maruburi' | 'pretendard' | 'nanum';
export type V2ReaderMode = 'ko' | 'margin' | 'ja';
export type V2FontWeight = 'normal' | 'bold' | 'extrabold';
export type V2GlossaryHighlight = 'off' | 'suggested' | 'all';
