import type { BotDifficulty } from '../games/bisca/biscaEngine';
import type { PirateTitleCode } from '../games/elo';
import type { GameType } from '../games/gameTypes';

/**
 * Generic per-profile special rules stored server-side by fixed Google `sub`.
 * Currently only `legge_ivan_perpetua` exists (Bisca & Tressette a perdere).
 */
export type SpecialRuleId = 'legge_ivan_perpetua';

export const ALL_SPECIAL_RULE_IDS: readonly SpecialRuleId[] = ['legge_ivan_perpetua'];

export function isSpecialRuleId(value: unknown): value is SpecialRuleId {
  return typeof value === 'string' && (ALL_SPECIAL_RULE_IDS as readonly string[]).includes(value);
}

export const ALL_AVATAR_IDS = [
  'kraken',
  'cotton_parrot',
  'piero_pigeon',
  'gatto_barile',
  'biscahub_logo',
  'jack_monkey',
  'white_crab',
  'all_beers',
] as const;

export type AvatarId = (typeof ALL_AVATAR_IDS)[number];
export const AVATAR_CHANGE_MAX_PER_24H = 3;
export const AVATAR_CHANGE_WINDOW_MS = 24 * 60 * 60 * 1000;

export function isValidAvatarId(value: unknown): value is AvatarId {
  return typeof value === 'string' && (ALL_AVATAR_IDS as readonly string[]).includes(value);
}

export const NICKNAME_MIN_LENGTH = 3;
export const NICKNAME_MAX_LENGTH = 16;
export const NICKNAME_CHANGE_COOLDOWN_DAYS = 7;
export const NICKNAME_CHANGE_COOLDOWN_MS = NICKNAME_CHANGE_COOLDOWN_DAYS * 24 * 60 * 60 * 1000;
export const LEADERBOARD_MIN_GAMES = 10;
export const RANKED_SOLO_MIN_BOTS = 3;
export const INITIAL_ELO = 1000;
export const ADVANCED_BOT_ELO = 2000;
export const GOD_BOT_THEORETICAL_ELO = 3000;
export const MAESTRO_BOT_ELO_BY_GAME: Readonly<Record<GameType, number>> = {
  bisca: 2400,
  tressette_perdere: 2400,
  briscola_chiamata: 2400,
};
export const BOT_DIFFICULTY_ELO: Readonly<Record<BotDifficulty, number>> = {
  principiante: 1000,
  intermedio: 1500,
  difficile: ADVANCED_BOT_ELO,
  maestro: MAESTRO_BOT_ELO_BY_GAME.bisca,
};
export function getBotDifficultyElo(
  difficulty: BotDifficulty,
  gameType: GameType = 'bisca'
): number {
  if (difficulty === 'maestro') {
    return MAESTRO_BOT_ELO_BY_GAME[gameType] ?? BOT_DIFFICULTY_ELO.maestro;
  }
  return BOT_DIFFICULTY_ELO[difficulty];
}
export function isRankedBotDifficulty(difficulty: BotDifficulty): boolean {
  return difficulty === 'difficile' || difficulty === 'maestro';
}

const ALLOWED_NICKNAME_RE = /^[\p{L}\p{N}_\- .]+$/u;

export function stripUnsafeNicknameChars(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g, '');
}

export function normalizeNicknameKey(raw: string): string {
  if (typeof raw !== 'string') return '';
  return stripUnsafeNicknameChars(raw).trim().replace(/\s+/g, ' ').toLowerCase();
}

export type NicknameValidationResult =
  | { ok: true; nickname: string; nicknameKey: string }
  | { ok: false; code: 'INVALID_NICKNAME'; message: string };

export function validateNickname(raw: unknown): NicknameValidationResult {
  if (typeof raw !== 'string') {
    return {
      ok: false,
      code: 'INVALID_NICKNAME',
      message: `Inserisci un nickname tra ${NICKNAME_MIN_LENGTH} e ${NICKNAME_MAX_LENGTH} caratteri.`,
    };
  }
  const cleaned = stripUnsafeNicknameChars(raw).trim().replace(/\s+/g, ' ');
  const len = Array.from(cleaned).length;
  if (len < NICKNAME_MIN_LENGTH || len > NICKNAME_MAX_LENGTH) {
    return {
      ok: false,
      code: 'INVALID_NICKNAME',
      message: `Il nickname deve avere tra ${NICKNAME_MIN_LENGTH} e ${NICKNAME_MAX_LENGTH} caratteri.`,
    };
  }
  if (!ALLOWED_NICKNAME_RE.test(cleaned)) {
    return {
      ok: false,
      code: 'INVALID_NICKNAME',
      message: 'Usa solo lettere, numeri, spazi, trattini (-), punti (.) o underscore (_).',
    };
  }
  return {
    ok: true,
    nickname: cleaned,
    nicknameKey: cleaned.toLowerCase(),
  };
}

export interface CreatorPublicIdentity {
  userId: string;
  nickname: string;
}

export type HomepageCrewCardId = 'clod' | 'maurisio' | 'balu' | 'tortyuga' | 'serpippiente';

export const HOMEPAGE_CREW_CARD_IDS: readonly HomepageCrewCardId[] = [
  'clod',
  'maurisio',
  'balu',
  'tortyuga',
  'serpippiente',
];

export interface AuthConfigResponse {
  enabled: boolean;
  googleClientId: string | null;
  creator?: CreatorPublicIdentity | null;
  perpetualIvan?: CreatorPublicIdentity | null;
  crewMembers?: Partial<Record<HomepageCrewCardId, CreatorPublicIdentity>>;
}

export interface AuthUserSummary {
  id: string;
  nickname: string | null;
  nicknameChangedAt: number | null;
  nextNicknameChangeAt: number | null;
  needsNickname: boolean;
  specialRules: SpecialRuleId[];
  isCreator?: boolean;
  /** Highest permanent lifetime title unlocked across all games (used on homepage), null/undefined below 1800 peak ELO. */
  titleCode?: PirateTitleCode | null;
  /** Independent permanent lifetime title unlocked per game (used in game lobbies, tables, chat, standings). */
  titlesByGame?: Partial<Record<GameType, PirateTitleCode>>;
  avatarId?: AvatarId | null;
  avatarChangesRemaining24h?: number;
  nextAvatarChangeAt?: number | null;
  createdAt: number;
}

export interface AuthSessionResponse {
  sessionToken: string;
  user: AuthUserSummary;
}

export interface AuthMeResponse {
  authenticated: boolean;
  user: AuthUserSummary | null;
}

export interface BiscaStatsDetails {
  roundsPlayed: number;
  exactBids: number;
  exactBidRate: number; // 0..100
  livesLost: number;
  livesLostPerGame: number;
}

export interface TressetteStatsDetails {
  handsPlayed: number;
  pointsTotal: number;
  avgPointsPerHand: number;
  cappottiMade: number;
  cappottiSuffered: number;
  timesLast: number;
}

export interface BriscolaStatsDetails {
  auctionsWon: number;
  auctionsSucceeded: number;
  auctionSuccessRate: number; // 0..100
  avgAuctionBid: number;
  timesPartner: number;
  soloWins: number;
  timesLast: number;
}

export interface EloHistoryPoint {
  elo: number;
  delta: number;
  recordedAt: number;
}

export interface GameOnlineStatsSummary {
  gameType: GameType;
  elo: number;
  peakElo?: number;
  eloHistory?: EloHistoryPoint[];
  titleCode?: PirateTitleCode | null;
  rank: number | null;
  leaderboardEligible: boolean;
  gamesPlayed: number;
  wins: number;
  winRate: number; // 0..100
  currentWinStreak: number;
  bestWinStreak: number;
  bisca?: BiscaStatsDetails;
  tressette?: TressetteStatsDetails;
  briscola?: BriscolaStatsDetails;
  badges: Record<string, number>;
}

export interface GameOfflineDifficultyStats {
  botDifficulty: BotDifficulty;
  gamesPlayed: number;
  wins: number;
  winRate: number; // 0..100
  currentWinStreak: number;
  bestWinStreak: number;
  bisca?: BiscaStatsDetails;
  tressette?: TressetteStatsDetails;
  briscola?: BriscolaStatsDetails;
}

export interface PlayerGameProfileSection {
  online: GameOnlineStatsSummary;
  offlineByDifficulty: Record<BotDifficulty, GameOfflineDifficultyStats>;
  offlineBadges: Record<string, number>;
}

export type FriendshipStatus =
  | 'none'
  | 'pending_outgoing'
  | 'pending_incoming'
  | 'accepted';

export interface FriendEntry {
  userId: string;
  nickname: string;
  isCreator?: boolean;
  titleCode?: PirateTitleCode | null;
  avatarId?: AvatarId | null;
  sinceAt: number;
  isOnline?: boolean;
}

export interface FriendsListResponse {
  friends: FriendEntry[];
  incomingRequests: FriendEntry[];
  outgoingRequests: FriendEntry[];
}

export interface FriendActionResponse {
  ok: true;
  friendshipStatus: FriendshipStatus;
}

export interface RoomInviteFriendResponse {
  ok: true;
  notified: boolean;
  cooldown?: boolean;
}

export interface PlayerProfileResponse {
  user: {
    id: string;
    nickname: string;
    createdAt: number;
    isCreator?: boolean;
    titleCode?: PirateTitleCode | null;
    avatarId?: AvatarId | null;
  };
  isSelf: boolean;
  friendshipStatus?: FriendshipStatus;
  nicknameChangedAt?: number | null;
  nextNicknameChangeAt?: number | null;
  avatarChangesRemaining24h?: number;
  nextAvatarChangeAt?: number | null;
  specialRules?: SpecialRuleId[];
  games: Record<GameType, PlayerGameProfileSection>;
}

export interface CreatorBeerTriggerResponse {
  ok: true;
  notified: boolean;
  rateLimited: boolean;
  remainingToday: number;
}

export interface CreatorBeerLedgerEntry {
  actorKey: string;
  displayName: string;
  count: number;
  isRegistered: boolean;
  firstAt: number;
  lastAt: number;
}

export interface CreatorBeerLedgerResponse {
  entries: CreatorBeerLedgerEntry[];
  totalBeers: number;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  nickname: string;
  isCreator?: boolean;
  titleCode?: PirateTitleCode | null;
  elo: number;
  peakElo?: number;
  gamesPlayed: number;
  wins: number;
  winRate: number; // 0..100
  bestWinStreak: number;
  bisca?: BiscaStatsDetails & { badges: Record<string, number> };
  tressette?: TressetteStatsDetails & { badges?: Record<string, number> };
  briscola?: BriscolaStatsDetails & { badges?: Record<string, number> };
}

export interface LeaderboardResponse {
  gameType: GameType;
  minGamesRequired: number;
  sortBy: string;
  sortDir: 'asc' | 'desc';
  entries: LeaderboardEntry[];
  totalEligible: number;
  selfEntry?: (LeaderboardEntry & { leaderboardEligible: boolean }) | null;
}

export const LEADERBOARD_SORT_FIELDS = new Set<string>([
  'elo',
  'gamesPlayed',
  'wins',
  'winRate',
  'bestWinStreak',
  // Bisca
  'exactBidRate',
  // Tressette
  'avgPointsPerHand',
  'cappottiMade',
  'cappottiSuffered',
  'timesLast',
  // Briscola
  'auctionsWon',
  'auctionSuccessRate',
  'avgAuctionBid',
  'timesPartner',
  'soloWins',
]);

export type AbandonVerdict = 'loss' | 'ignore';

export interface OfflineMatchStatsRequest {
  gameType: GameType;
  botDifficulty: BotDifficulty;
  won: boolean;
  bisca?: {
    roundsPlayed: number;
    exactBids: number;
    livesLost: number;
  };
  tressette?: {
    handsPlayed: number;
    pointsTotal: number;
    cappottiMade: number;
    cappottiSuffered: number;
    isLast: boolean;
  };
  briscola?: {
    auctionsWon: number;
    auctionsSucceeded: number;
    auctionBidSum: number;
    timesPartner: number;
    soloWins: number;
    isLast?: boolean;
  };
  badges?: Record<string, number>;
}

