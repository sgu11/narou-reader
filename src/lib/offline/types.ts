export interface OfflineEpisode {
  replacementToken?: string | null;
  novelTitleJa?: string | null;
  novelTitleKo?: string | null;
  translationId?: string | null;
  episodeId: string;
  novelId: string;
  episodeNumber: number;
  titleJa: string | null;
  titleKo: string | null;
  hasTranslation: boolean;
  apiUrl: string;
  readerUrl: string;
  apiSizeBytes: number;
  pageSizeBytes: number;
  totalSizeBytes: number;
  downloadedAt: number;
  updatedAt: number;
}

export interface OfflineNovel {
  novelId: string;
  titleJa: string;
  titleKo: string | null;
  episodeCount: number;
  totalSizeBytes: number;
  lastDownloadedAt: number;
}

export interface PendingProgress {
  episodeId: string;
  language: 'ja' | 'ko';
  scrollAnchor: string | null;
  progressPercent: number | null;
  syncToken?: string;
  createdAt: number;
  updatedAt: number;
  attemptCount: number;
  lastError: string | null;
}

export interface DownloadEpisodeResult {
  success: boolean;
  error?: string;
  episodeId: string;
  novelId: string;
  episodeNumber: number;
  titleJa: string | null;
  titleKo: string | null;
  hasTranslation: boolean;
  apiSizeBytes: number;
  pageSizeBytes: number;
  totalSizeBytes: number;
}

export type ServiceWorkerMessageType = ServiceWorkerMessage['type'];

export interface DownloadEpisodeMessage {
  previousToken?: string | null;
  type: 'DOWNLOAD_READER_SNAPSHOT';
  primaryTranslationId?: string | null;
  originalOnly?: boolean;
  profileKey: string;
  coordinated?: boolean;
  episodeId: string;
  apiUrl: string;
  readerUrl: string;
}

export interface RemoveEpisodesMessage {
  type: 'REMOVE_EPISODES';
  profileKey: string;
  coordinated?: boolean;
  episodes: Array<{ apiUrl: string; readerUrl: string }>;
}

export interface ReconcileDownloadsMessage {
  type: 'RECONCILE_DOWNLOADS';
  profileKey: string;
  episodeIds: string[];
  replacementTokens?: Record<string, string>;
}

export interface ReconcileDownloadsReply {
  success: boolean;
  missingEpisodeIds?: string[];
}

export interface HasDownloadMessage {
  type: 'HAS_DOWNLOAD';
  profileKey: string;
  apiUrl: string;
  readerUrl: string;
}

export interface SetOfflineProfileMessage {
  type: 'SET_OFFLINE_PROFILE';
  profileKey: string;
}

export interface ClearOfflineProfileMessage {
  type: 'CLEAR_OFFLINE_PROFILE';
}

export interface ClearProfileCacheMessage {
  type: 'CLEAR_PROFILE_CACHE';
  profileKey: string;
}

export interface SkipWaitingMessage {
  type: 'SKIP_WAITING';
}

export type ServiceWorkerMessage =
  | {
      type: 'SETTLE_REPLACEMENT';
      profileKey: string;
      episodeId: string;
      token: string;
      committed: boolean;
    }
  | DownloadEpisodeMessage
  | RemoveEpisodesMessage
  | ReconcileDownloadsMessage
  | HasDownloadMessage
  | SetOfflineProfileMessage
  | ClearOfflineProfileMessage
  | ClearProfileCacheMessage
  | SkipWaitingMessage;

export interface DownloadEpisodeReply {
  replacementToken?: string | null;
  translationId?: string | null;
  novelTitleJa?: string | null;
  novelTitleKo?: string | null;
  success: boolean;
  apiSizeBytes: number;
  pageSizeBytes: number;
  apiOk: boolean;
  pageOk: boolean;
  error?: string;
}

export interface RemoveEpisodesReply {
  success: boolean;
  removedCount: number;
  error?: string;
}

export interface HasDownloadReply {
  exists: boolean;
}

export interface ClearProfileCacheReply {
  success: boolean;
  error?: string;
}

export type ServiceWorkerReply =
  | DownloadEpisodeReply
  | RemoveEpisodesReply
  | HasDownloadReply
  | ReconcileDownloadsReply
  | ClearProfileCacheReply;

export interface ProgressFlushResult {
  flushed: number;
  remaining: number;
}

export interface OfflineSummary {
  episodeCount: number;
  novelCount: number;
  totalSizeBytes: number;
}

export interface OfflineEpisodeStatus {
  translationId?: string | null;
  isDownloaded: boolean;
  hasTranslation: boolean;
  downloadedAt: number | null;
  totalSizeBytes: number | null;
}

export interface OfflineNovelStatus {
  downloadedEpisodes: number;
  totalSizeBytes: number;
}
