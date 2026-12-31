import type {
  MatchReviewReport,
  RecordedMatchForReview,
  RecordedMatchSummaryMeta,
} from '../games/matchReview';

export const MATCH_REVIEW_STORAGE_KEY = 'biscahub_match_reviews_v1';
export const MAX_SAVED_MATCH_REVIEWS = 10;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

export interface SavedMatchReviewEntry {
  id: string;
  meta: RecordedMatchSummaryMeta;
  rawMatch?: RecordedMatchForReview;
  report?: MatchReviewReport;
}

function getDefaultStorage(): StorageLike | null {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      return window.localStorage;
    }
  } catch {
    // Ignore storage access errors (private browsing / sandboxed iframes)
  }
  return null;
}

function isValidEntry(value: unknown): value is SavedMatchReviewEntry {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Partial<SavedMatchReviewEntry>;
  return Boolean(
    typeof obj.id === 'string' &&
      obj.id.length > 0 &&
      obj.meta &&
      typeof obj.meta === 'object' &&
      typeof obj.meta.id === 'string' &&
      typeof obj.meta.gameType === 'string' &&
      typeof obj.meta.playedAt === 'number' &&
      (obj.rawMatch || obj.report)
  );
}

function writeEntriesSafely(
  entries: SavedMatchReviewEntry[],
  storage: StorageLike | null
): boolean {
  if (!storage) return false;
  const working = [...entries]
    .sort((a, b) => b.meta.playedAt - a.meta.playedAt)
    .slice(0, MAX_SAVED_MATCH_REVIEWS);

  while (working.length >= 0) {
    try {
      storage.setItem(MATCH_REVIEW_STORAGE_KEY, JSON.stringify(working));
      return true;
    } catch {
      if (working.length <= 1) {
        return false;
      }
      // Drop oldest entry on QuotaExceededError and retry
      working.pop();
    }
  }
  return false;
}

export function loadSavedMatchReviews(storage?: StorageLike | null): SavedMatchReviewEntry[] {
  const target = storage === undefined ? getDefaultStorage() : storage;
  if (!target) return [];
  try {
    const raw = target.getItem(MATCH_REVIEW_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(isValidEntry)
      .sort((a, b) => b.meta.playedAt - a.meta.playedAt)
      .slice(0, MAX_SAVED_MATCH_REVIEWS);
  } catch {
    return [];
  }
}

export function getSavedMatchReviewById(
  matchId: string,
  storage?: StorageLike | null
): SavedMatchReviewEntry | null {
  if (!matchId) return null;
  const all = loadSavedMatchReviews(storage);
  return all.find((e) => e.id === matchId) ?? null;
}

export function saveCompletedMatchReview(
  record: RecordedMatchForReview,
  storage?: StorageLike
): SavedMatchReviewEntry | null {
  if (!record.decisions || record.decisions.length === 0) return null;
  const target = storage ?? getDefaultStorage();
  const entry: SavedMatchReviewEntry = {
    id: record.meta.id,
    meta: {
      ...record.meta,
      totalDecisions: record.decisions.length,
    },
    rawMatch: record,
  };
  const existing = loadSavedMatchReviews(target).filter((e) => e.id !== entry.id);
  const next = [entry, ...existing]
    .sort((a, b) => b.meta.playedAt - a.meta.playedAt)
    .slice(0, MAX_SAVED_MATCH_REVIEWS);

  writeEntriesSafely(next, target);
  return entry;
}

/**
 * Caches the computed report for instant 0ms reopening and drops `rawMatch` to save storage space.
 */
export function cacheMatchReviewReport(
  matchId: string,
  report: MatchReviewReport,
  storage?: StorageLike
): SavedMatchReviewEntry | null {
  const target = storage ?? getDefaultStorage();
  const all = loadSavedMatchReviews(target);
  const idx = all.findIndex((e) => e.id === matchId);
  if (idx === -1) return null;

  const updated: SavedMatchReviewEntry = {
    id: all[idx].id,
    meta: all[idx].meta,
    report,
  };
  const next = [...all];
  next[idx] = updated;
  writeEntriesSafely(next, target);
  return updated;
}

export function deleteSavedMatchReview(
  matchId: string,
  storage?: StorageLike
): SavedMatchReviewEntry[] {
  const target = storage ?? getDefaultStorage();
  const next = loadSavedMatchReviews(target).filter((e) => e.id !== matchId);
  writeEntriesSafely(next, target);
  return next;
}
