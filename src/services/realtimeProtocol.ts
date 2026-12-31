import type { AceDenariChoice, BiscaMatchState, BiscaRules } from '../games/bisca/biscaEngine';
import type { BriscolaMatchState, BriscolaRules } from '../games/briscola/briscolaEngine';
import type { TressetteMatchState, TressetteRules } from '../games/tressette/tressetteEngine';
import type { PirateTitleCode } from '../games/elo';
import type { GameType } from '../games/gameTypes';
import type { AbandonVerdict, AvatarId } from './accountProtocol';
import type { RoomChatMetaSnapshot } from '../utils/liveChat';

export type RealtimeGameRules = BiscaRules | TressetteRules | BriscolaRules;
export type RealtimeMatchState = BiscaMatchState | TressetteMatchState | BriscolaMatchState;

export function isBriscolaRules(
  rules: RealtimeGameRules | Partial<RealtimeGameRules> | null | undefined
): rules is BriscolaRules {
  return Boolean(rules && 'allowSelfCall' in rules && typeof rules.allowSelfCall === 'boolean');
}

export function isTressetteRules(
  rules: RealtimeGameRules | Partial<RealtimeGameRules> | null | undefined
): rules is TressetteRules {
  return Boolean(
    rules &&
      'targetScore' in rules &&
      typeof rules.targetScore === 'number' &&
      !('allowSelfCall' in rules)
  );
}

export function isBiscaRules(
  rules: RealtimeGameRules | Partial<RealtimeGameRules> | null | undefined
): rules is BiscaRules {
  return Boolean(rules && 'initialLives' in rules && typeof rules.initialLives === 'number');
}

export function isBriscolaMatchState(
  match: RealtimeMatchState | null | undefined
): match is BriscolaMatchState {
  return Boolean(match && 'gameType' in match && match.gameType === 'briscola_chiamata');
}

export function isTressetteMatchState(
  match: RealtimeMatchState | null | undefined
): match is TressetteMatchState {
  return Boolean(match && 'gameType' in match && match.gameType === 'tressette_perdere');
}

export function isBiscaMatchState(
  match: RealtimeMatchState | null | undefined
): match is BiscaMatchState {
  return Boolean(
    match &&
      !(
        'gameType' in match &&
        (match.gameType === 'tressette_perdere' || match.gameType === 'briscola_chiamata')
      )
  );
}

export interface LobbyPlayer {
  id: string;
  name: string;
  isBot: boolean;
  /** Present only for players authenticated with a Google account (gold checkmark + public profile). */
  accountUserId?: string;
  /** Purely cosmetic identity flag for the site creator (verified server-side). */
  isCreator?: boolean;
  /** Highest permanent lifetime title unlocked (F7 / AMM / IMP / GDR), verified server-side. */
  titleCode?: PirateTitleCode | null;
  /** Optional pirate avatar medallion ID (purely cosmetic, verified server-side). */
  avatarId?: AvatarId | null;
}

export const REALTIME_WS_SUBPROTOCOL = 'biscahub-v1';

export interface RealtimeRoomReaction {
  emoji: string;
  text: string;
  sentAt: number;
}

export interface RealtimeBotReaction {
  botId: string;
  emoji: string;
  text: string;
  sentAt: number;
}

export interface RealtimeChatReplyRef {
  id: string;
  senderUid: string;
  senderName: string;
  text: string;
}

export interface RealtimeChatMessage {
  id: string;
  senderUid: string;
  senderName: string;
  text: string;
  createdAtMs: number;
  replyTo?: RealtimeChatReplyRef;
  reactions?: Record<string, string[]>;
}

export interface RealtimePlayerEloDelta {
  oldElo: number;
  newElo: number;
  delta: number;
  previousPeakElo?: number;
  newPeakElo?: number;
  unlockedTitleCode?: PirateTitleCode | null;
  reachedMilestoneElo?: number | null;
}

export interface RealtimeRoomSnapshot {
  roomCode: string;
  hostUid: string;
  hostName: string;
  status: 'LOBBY' | 'PLAYING';
  /** Missing on older servers: treat as 'bisca'. */
  gameType?: GameType;
  memberUids: string[];
  lobbyPlayers: LobbyPlayer[];
  /** Room uid -> public account userId for verified Google-logged players (gold checkmark & profile lookup). */
  verifiedAccountsByUid?: Record<string, string>;
  /** Room uids belonging to verified Creator account(s) (purely cosmetic styling). */
  creatorUids?: string[];
  /** Room uid -> permanent lifetime One Piece title code (F7 / AMM / IMP / GDR), verified server-side. */
  playerTitlesByUid?: Record<string, PirateTitleCode>;
  /** Room uid -> cosmetic pirate avatar ID, verified server-side. */
  playerAvatarsByUid?: Record<string, AvatarId>;
  /** True while PLAYING a valid ranked match (decided at match start). */
  isRankedMatch?: boolean;
  /** Exact ELO loss (positive integer) previewed to the solo host if abandoning a losing ranked bot match. */
  soloAbandonEloLoss?: number;
  /** Per-seat ELO delta computed once a ranked online match finishes (room uid -> delta). */
  matchEloUpdates?: Record<string, RealtimePlayerEloDelta>;
  rules: RealtimeGameRules;
  match: RealtimeMatchState | null;
  hostPingAt: number;
  playerPings: Record<string, number>;
  offlineUids: string[];
  kickedUids: string[];
  rematchReadyUids: string[];
  reactions: Record<string, RealtimeRoomReaction>;
  botReaction?: RealtimeBotReaction;
  chatMeta: RoomChatMetaSnapshot | null;
  serverNowMs: number;
  turnStartedAt?: number | null;
  turnDeadlineAt: number | null;
  bidPauseUntil: number | null;
  lastNudgeAt?: number | null;
  reactionCountsThisHand?: Record<string, number>;
  /** Legacy alias kept in sync with reactionCountsThisHand for older clients. */
  reactionCountsThisRound?: Record<string, number>;
  createdAt: number;
  updatedAt: number;
}

export type ClientWsMessage =
  | { type: 'ping' }
  | { type: 'pong' }
  | { type: 'sync' }
  | { type: 'set_game_type'; gameType: GameType }
  | { type: 'update_rules'; rules: RealtimeGameRules }
  | { type: 'add_bot'; botName?: string }
  | { type: 'remove_player'; targetId: string }
  | { type: 'start_match' }
  | { type: 'restart_match' }
  | { type: 'return_to_lobby' }
  | { type: 'leave_room' }
  | { type: 'leave_game' }
  | { type: 'bid'; value: number; roundIndex: number; turnIndex: number }
  | { type: 'briscola_bid'; amount: number; roundIndex: number; turnIndex: number }
  | { type: 'briscola_pass'; roundIndex: number; turnIndex: number }
  | { type: 'briscola_call_card'; cardId: string; roundIndex: number }
  | { type: 'briscola_reveal_partner'; roundIndex: number }
  | {
      type: 'play_card';
      cardId: string;
      aceChoice?: AceDenariChoice;
      roundIndex: number;
      turnIndex: number;
    }
  | {
      type: 'set_premove';
      cardId: string;
      aceChoice?: AceDenariChoice;
      roundIndex: number;
    }
  | { type: 'clear_premove'; roundIndex: number }
  | { type: 'next_round'; roundIndex: number }
  | { type: 'simulate_to_end'; roundIndex: number }
  | { type: 'convert_to_bot'; targetPlayerId: string; abandonVerdict?: AbandonVerdict }
  | { type: 'toggle_rematch_ready'; ready: boolean }
  | { type: 'send_reaction'; emoji: string; text: string }
  | { type: 'nudge_turn' }
  | { type: 'send_chat'; text: string; replyToId?: string }
  | { type: 'react_chat'; messageId: string; emoji: string }
  | { type: 'chat_typing' }
  | { type: 'request_chat' }
  | { type: 'claim_host' }
  | { type: 'register_push_token'; token: string }
  | { type: 'clear_push_token' };

export type ServerWsMessage =
  | { type: 'room_state'; room: RealtimeRoomSnapshot; serverNowMs: number }
  | { type: 'chat_history'; messages: RealtimeChatMessage[]; serverNowMs: number }
  | { type: 'chat_message'; message: RealtimeChatMessage; chatMeta: RoomChatMetaSnapshot }
  | {
      type: 'chat_reaction';
      messageId: string;
      reactions: Record<string, string[]>;
      actorUid?: string;
      targetSenderUid?: string;
      added?: boolean;
      sentAt?: number;
    }
  | { type: 'chat_typing'; uid: string; senderName: string; sentAt: number }
  | { type: 'room_closed'; reason: string }
  | { type: 'kicked'; reason: string; canRejoin?: boolean; kickCount?: number }
  | { type: 'action_error'; code: string; message: string }
  | {
      type: 'turn_nudge';
      targetUid: string;
      targetName: string;
      fromUid: string;
      fromName: string;
      sentAt: number;
    }
  | { type: 'ping'; serverNowMs: number }
  | { type: 'pong'; serverNowMs: number };

export interface CreateRoomHttpResponse {
  roomCode: string;
  sessionToken: string;
  room: RealtimeRoomSnapshot;
}

export interface JoinRoomHttpResponse {
  roomCode: string;
  sessionToken: string;
  room: RealtimeRoomSnapshot;
}

export interface RejoinStatusHttpResponse {
  eligible: boolean;
  reason?: 'missing' | 'kicked' | 'not-member' | 'game-over' | 'replaced-by-bot';
  roomCode?: string;
  status?: 'LOBBY' | 'PLAYING';
  playerName?: string;
  playerCount?: number;
  roundNumber?: number;
}
