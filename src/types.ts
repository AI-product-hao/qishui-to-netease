export interface SourceTrack {
  /** Stable unique identifier from source platform (or deterministic hash for text imports) */
  sourceId: string;
  /** Track title */
  title: string;
  /** List of artist names */
  artists: string[];
  /** Optional album name */
  album?: string;
  /** Optional duration in milliseconds */
  durationMs?: number;
  /** Source platform tag */
  source: 'qishui' | 'text' | 'csv' | 'json';
}

export interface SourcePlaylist {
  id: string;
  name: string;
  source: 'qishui' | 'text' | 'csv' | 'json';
  url?: string;
  totalCount?: number;
  tracks: SourceTrack[];
}

export interface NeteaseSong {
  id: number;
  name: string;
  artists: string[];
  album: string;
  durationMs: number;
  /** 0: free, 1: VIP, 4: paid album, 8: low quality free */
  fee: number;
  /** Whether the track appears to lack playback copyright */
  noCopyright: boolean;
  /** Optional alias titles (e.g. translated titles, OST tags) */
  aliases: string[];
}

export type MatchConfidence = 'high' | 'medium' | 'low';

export interface ScoredCandidate {
  song: NeteaseSong;
  score: number;
  reasons: string[];
}

export interface MatchResult {
  sourceTrack: SourceTrack;
  best: ScoredCandidate | null;
  candidates: ScoredCandidate[];
  confidence: MatchConfidence;
}

export interface SyncRecord {
  sourceId: string;
  sourceTitle: string;
  sourceArtists: string[];
  neteaseId?: number;
  neteaseTitle?: string;
  neteaseArtists?: string[];
  score: number;
  status: 'synced' | 'already_exists' | 'needs_review' | 'skipped' | 'unmatched';
  target: 'like' | 'playlist' | 'dry-run';
  playlistName?: string;
  updatedAt: string;
}

export interface SyncStateFile {
  version: number;
  records: Record<string, SyncRecord>;
}

export interface NeteaseSession {
  cookie: string;
  userId: number;
  nickname: string;
  vipType: number;
  updatedAt: string;
}

export interface SyncOptions {
  /** Share URL, raw share text, or local file path */
  input: string;
  /** Preview matches without modifying NetEase account */
  dryRun: boolean;
  /** Add directly to NetEase "Liked Songs" (红心) instead of a playlist */
  like: boolean;
  /** Target playlist name when not using --like (default: 汽水音乐同步) */
  playlistName: string;
  /** Prompt user interactively for medium-confidence matches (60-84) */
  interactive: boolean;
  /** Minimum score for automatic collection (default: 85) */
  minScore: number;
  /** Ignore local sync state and re-check all source tracks */
  force: boolean;
  /** Strictly skip ANY track previously seen in local state (even unmatched/needs_review), syncing only brand-new additions */
  onlyNew?: boolean;
  /** Optional max number of unsynced tracks to process in one run */
  limit?: number;
  /** Delay range between API requests in ms */
  delayMinMs: number;
  delayMaxMs: number;
  /** Path to save markdown/json report (optional) */
  reportPath?: string;
  /** Override config directory (useful for tests) */
  configDir?: string;
}

export interface SyncSummary {
  playlistName: string;
  totalSource: number;
  skippedByState: number;
  alreadyOnNetease: number;
  synced: number;
  wouldSync: number;
  needsReview: MatchResult[];
  unmatched: MatchResult[];
  errors: Array<{ track: SourceTrack; error: string }>;
}
