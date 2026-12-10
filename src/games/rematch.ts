export interface RematchPlayerLike {
  id: string;
  isBot?: boolean;
}

/**
 * Human players (excluding host and offline players) who still have to mark
 * themselves ready before the host can start an online rematch.
 * The host is implicitly ready when pressing "Gioca Ancora".
 */
export function getPendingRematchPlayerIds(
  players: readonly RematchPlayerLike[],
  hostUid: string | null | undefined,
  offlineUids: readonly string[] | null | undefined,
  readyUids: readonly string[] | null | undefined
): string[] {
  const offline = new Set(offlineUids ?? []);
  const ready = new Set(readyUids ?? []);
  return players
    .filter((p) => !p.isBot && p.id !== hostUid && !offline.has(p.id) && !ready.has(p.id))
    .map((p) => p.id);
}
