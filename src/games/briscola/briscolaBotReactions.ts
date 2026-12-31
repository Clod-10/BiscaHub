import {
  BRISCOLA_QUICK_REACTIONS,
  hasRemainingRoundReactionQuota,
  type PirateQuickReaction,
} from '../../utils/handHelpers';
import { getBotReactionChatterRate } from '../bisca/botPersonalities';
import type { CardInstance, EngineSuit } from '../bisca/biscaEngine';
import {
  BRISCOLA_MAX_REACTIONS_PER_TRICK,
  getBriscolaCardPoints,
  getBriscolaRankPower,
  getBriscolaTrickPoints,
  getNextBriscolaPlayerIndex,
  isBriscolaCarico,
  resolveBriscolaTrickWinner,
  type BriscolaHandHistoryEntry,
  type BriscolaPlayedCard,
  type BriscolaPlayerState,
} from './briscolaEngine';

export function getBriscolaReactionByText(text: string): PirateQuickReaction {
  const found = BRISCOLA_QUICK_REACTIONS.find((r) => r.text === text);
  return found ?? BRISCOLA_QUICK_REACTIONS[0];
}

function pickRandom<T>(items: readonly T[], rng: () => number): T {
  const idx = Math.floor(Math.max(0, Math.min(0.999999, rng())) * items.length);
  return items[idx];
}

function shouldBriscolaBotSpeak(
  player: BriscolaPlayerState | undefined,
  botPersonalities: boolean,
  rng: () => number
): boolean {
  if (!botPersonalities || !player || !player.isBot) return true;
  const rate = getBotReactionChatterRate(player.name, true);
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return rng() < rate;
}

export type BriscolaBotPlayReactionReason =
  | 'caller_calls_partner'
  | 'ask_teammate_carico'
  | 'ask_teammate_liscio'
  | 'pressure_secret_partner';

export interface BriscolaBotPlayReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotPlayReactionReason;
}

export type BriscolaBotTrickReactionReason =
  | 'trump_cut_carico_winner'
  | 'trump_cut_carico_victim'
  | 'heavy_carico_trick'
  | 'mystery_partner_banter'
  | 'random_beers';

export interface BriscolaBotTrickReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotTrickReactionReason;
}

export type BriscolaBotRevealReactionReason = 'partner_revealed' | 'solo_revealed';

export interface BriscolaBotRevealReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotRevealReactionReason;
}

export type BriscolaBotSummaryReactionReason =
  | 'solo_win'
  | 'cappotto_120'
  | 'bold_bid_won'
  | 'bold_bid_failed';

export interface BriscolaBotSummaryReactionDecision {
  botId: string;
  reaction: PirateQuickReaction;
  reason: BriscolaBotSummaryReactionReason;
}

export const BRISCOLA_TRUMP_CUT_WINNER_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BRISCOLA_CARICO_VICTIM_PHRASES = [
  'Lo zì...',
  'Serpiente!',
] as const;

export const BRISCOLA_CELEBRATION_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BRISCOLA_DEFENDER_MOCK_PHRASES = [
  'Godo!',
  'Stai a fa il bambino',
  'Gni gni gni',
] as const;

export const BRISCOLA_IMPATIENT_PHRASES = [
  'JAMOOOO',
  'Lo zì...',
] as const;

function isKnownEnemyForBot(
  viewerId: string,
  targetId: string,
  callerId: string | null,
  partnerId: string | null,
  isSoloCall: boolean,
  partnerRevealed: boolean
): boolean {
  if (!callerId || viewerId === targetId) return false;
  const viewerIsCaller = viewerId === callerId;
  const viewerIsPartner = !isSoloCall && partnerId !== null && viewerId === partnerId;

  if (partnerRevealed) {
    if (viewerIsCaller || viewerIsPartner) {
      return targetId !== callerId && (isSoloCall || targetId !== partnerId);
    }
    return targetId === callerId || (!isSoloCall && targetId === partnerId);
  }

  // Pre-reveal (strict anti-cheat: viewer only knows its own role and public callerId)
  if (viewerIsPartner) {
    return targetId !== callerId;
  }
  if (viewerIsCaller) {
    // Non-solo caller doesn't know who the secret partner is yet -> never assume an enemy
    return isSoloCall;
  }
  // Defender only knows for certain that callerId is an enemy
  return targetId === callerId;
}

function areKnownTeammatesForReaction(
  aId: string,
  bId: string,
  callerId: string | null,
  partnerId: string | null,
  isSoloCall: boolean,
  partnerRevealed: boolean
): boolean {
  if (!callerId || aId === bId || !partnerRevealed) return false;
  if (isSoloCall) return false;
  const aAtt = aId === callerId || (partnerId !== null && aId === partnerId);
  const bAtt = bId === callerId || (partnerId !== null && bId === partnerId);
  return aAtt === bAtt;
}

function isDominantTrumpCard(
  card: CardInstance,
  briscolaSuit: EngineSuit,
  trumpAceAlreadyPlayed: boolean,
  trickPts: number
): boolean {
  if (card.suit !== briscolaSuit) return false;
  if (card.rank === 1) return true;
  if (card.rank === 3) return trumpAceAlreadyPlayed || trickPts <= 4;
  return false;
}

function cardBeatsCurrentWinner(
  candidate: CardInstance,
  currentWinner: CardInstance,
  leadSuit: EngineSuit,
  briscolaSuit: EngineSuit
): boolean {
  const candTrump = candidate.suit === briscolaSuit;
  const winTrump = currentWinner.suit === briscolaSuit;
  if (candTrump && !winTrump) return true;
  if (!candTrump && winTrump) return false;
  if (candTrump && winTrump) {
    return getBriscolaRankPower(candidate.rank) > getBriscolaRankPower(currentWinner.rank);
  }
  if (candidate.suit === leadSuit && currentWinner.suit === leadSuit) {
    return getBriscolaRankPower(candidate.rank) > getBriscolaRankPower(currentWinner.rank);
  }
  return false;
}

/**
 * Evaluates calibrated PRE-PLAY tactical quick reactions right BEFORE `actorId` plays:
 * - `Chiamo!` (acting caller bot only): invites the partner while `calledCard` hasn't been played yet.
 * - `Carica!` (acting commanding bot OR a waiting bot clearly able to win): urges teammate(s) to load points.
 * - `Fallo cascà!` (acting pre-reveal defender bot, or secret partner bluffing): pressures to load points.
 * Strictly anti-cheat: each bot only inspects its own hand + own known role + public table state.
 */
export function evaluateBriscolaBotPrePlayReaction(params: {
  tableTrick: readonly BriscolaPlayedCard[];
  playedInRound: readonly CardInstance[];
  briscolaSuit: EngineSuit;
  calledCard: CardInstance | null;
  callerId: string | null;
  partnerId: string | null;
  isSoloCall: boolean;
  partnerRevealed: boolean;
  trickIndex: number;
  players: readonly BriscolaPlayerState[];
  actorId: string;
  plannedCard: CardInstance | null;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotPlayReactionDecision | null {
  const {
    tableTrick,
    playedInRound,
    briscolaSuit,
    calledCard,
    callerId,
    partnerId,
    isSoloCall,
    partnerRevealed,
    trickIndex,
    players,
    actorId,
    plannedCard,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  if (players.length === 0 || tableTrick.length >= players.length) return null;

  const actorIdx = players.findIndex((p) => p.id === actorId);
  if (actorIdx === -1) return null;
  const actor = players[actorIdx];

  const playedIds = new Set(tableTrick.map((p) => p.playerId));
  const remainingAfterActorIds: string[] = [];
  let cursor = actorIdx;
  for (let step = 0; step < players.length - 1; step++) {
    cursor = getNextBriscolaPlayerIndex(players.length, cursor);
    const id = players[cursor].id;
    if (id !== actorId && !playedIds.has(id)) {
      remainingAfterActorIds.push(id);
    }
  }

  const leadSuit = tableTrick.length > 0 ? tableTrick[0].card.suit : plannedCard?.suit ?? null;
  const hasTrumpOnTable = tableTrick.some((p) => p.card.suit === briscolaSuit);
  const trumpAceAlreadyPlayed = playedInRound.some(
    (c) => c.suit === briscolaSuit && c.rank === 1
  );
  const trumpAceOnTable = tableTrick.some(
    (p) => p.card.suit === briscolaSuit && p.card.rank === 1
  );
  const calledCardAlreadyPlayed =
    calledCard !== null &&
    (playedInRound.some((c) => c.id === calledCard.id) ||
      tableTrick.some((p) => p.card.id === calledCard.id));

  const canBotAct = (bot: BriscolaPlayerState | undefined): boolean =>
    Boolean(
      bot &&
        bot.isBot &&
        hasRemainingRoundReactionQuota(reactionCountsThisRound, bot.id, maxReactionsPerRound) &&
        shouldBriscolaBotSpeak(bot, botPersonalities, rng)
    );

  // 1. Acting-bot tactical phrases (`Chiamo!`, `Carica!`, `Fallo cascà!`) before dropping `plannedCard`
  if (plannedCard && remainingAfterActorIds.length >= 1 && canBotAct(actor)) {
    const actorIsCaller = callerId !== null && actor.id === callerId;
    const actorIsPartner = !isSoloCall && partnerId !== null && actor.id === partnerId;
    const hypotheticalTrick = [...tableTrick, { playerId: actor.id, card: plannedCard }];
    const winnerAfterPlay = resolveBriscolaTrickWinner(hypotheticalTrick, briscolaSuit);
    const actorWinsNow = winnerAfterPlay.playerId === actor.id;

    // 1A. `Chiamo!`: Caller (ONLY pre-reveal, non-solo) while playing a winning briscola before calledCard is out
    if (
      actorIsCaller &&
      !isSoloCall &&
      !partnerRevealed &&
      calledCard !== null &&
      !calledCardAlreadyPlayed &&
      plannedCard.id !== calledCard.id &&
      plannedCard.suit === briscolaSuit &&
      actorWinsNow &&
      rng() < 0.55
    ) {
      return {
        botId: actor.id,
        reaction: getBriscolaReactionByText('Chiamo!'),
        reason: 'caller_calls_partner',
      };
    }

    // 1B. `Carica!`: Acting bot is about to play a genuinely commanding card with a valid teammate behind
    if (actorWinsNow && !(actorIsCaller && isSoloCall)) {
      const onlyOneBehind = remainingAfterActorIds.length === 1;
      const isMasterTrumpCommand =
        plannedCard.suit === briscolaSuit &&
        (plannedCard.rank === 1 || (plannedCard.rank === 3 && trumpAceAlreadyPlayed));
      const isTrumpKingCommand =
        plannedCard.suit === briscolaSuit && plannedCard.rank === 10 && onlyOneBehind;
      const isLeadSuitAceCommand =
        plannedCard.rank === 1 &&
        plannedCard.suit === leadSuit &&
        !hasTrumpOnTable &&
        onlyOneBehind;

      const hasValidTeammateBehind = partnerRevealed
        ? remainingAfterActorIds.some((id) =>
            areKnownTeammatesForReaction(
              actor.id,
              id,
              callerId,
              partnerId,
              isSoloCall,
              partnerRevealed
            )
          )
        : actorIsCaller
          ? !isSoloCall && isMasterTrumpCommand && remainingAfterActorIds.length >= 1
          : actorIsPartner
            ? callerId !== null && remainingAfterActorIds.includes(callerId)
            : callerId !== null && !remainingAfterActorIds.includes(callerId);

      if (
        hasValidTeammateBehind &&
        (isMasterTrumpCommand || isTrumpKingCommand || isLeadSuitAceCommand) &&
        rng() < 0.58
      ) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Carica!'),
          reason: 'ask_teammate_carico',
        };
      }
    }

    // 1D. `Liscia!`: Acting bot discards 0 pts into a dominant-trump known-enemy winning trick
    const tablePtsAfter = getBriscolaTrickPoints(hypotheticalTrick);
    if (
      !actorWinsNow &&
      !(actorIsCaller && isSoloCall) &&
      tableTrick.length >= 1 &&
      getBriscolaCardPoints(plannedCard) === 0 &&
      isKnownEnemyForBot(
        actor.id,
        winnerAfterPlay.playerId,
        callerId,
        partnerId,
        isSoloCall,
        partnerRevealed
      ) &&
      isDominantTrumpCard(
        winnerAfterPlay.card,
        briscolaSuit,
        trumpAceAlreadyPlayed,
        tablePtsAfter
      )
    ) {
      const hasValidTeammateBehind = partnerRevealed
        ? remainingAfterActorIds.some((id) =>
            areKnownTeammatesForReaction(
              actor.id,
              id,
              callerId,
              partnerId,
              isSoloCall,
              partnerRevealed
            )
          )
        : actorIsCaller
          ? false
          : actorIsPartner
            ? callerId !== null && remainingAfterActorIds.includes(callerId)
            : callerId !== null && !remainingAfterActorIds.includes(callerId);

      if (hasValidTeammateBehind && rng() < 0.45) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Liscia!'),
          reason: 'ask_teammate_liscio',
        };
      }
    }

    // 1C. `Fallo cascà!`: Pre-reveal defender (or rare bluffing partner) puts points down to test the table
    if (!partnerRevealed && !calledCardAlreadyPlayed && !actorIsCaller) {
      const playedPts = getBriscolaCardPoints(plannedCard);
      const hasMasterTrumpOnTrick = hypotheticalTrick.some(
        (p) =>
          p.card.suit === briscolaSuit &&
          (p.card.rank === 1 || (p.card.rank === 3 && trumpAceAlreadyPlayed))
      );
      const triggerProb = actorIsPartner ? 0.12 : 0.42;
      if (
        (playedPts >= 10 || (playedPts >= 4 && tablePtsAfter >= 10)) &&
        winnerAfterPlay.playerId !== callerId &&
        !hasMasterTrumpOnTrick &&
        rng() < triggerProb
      ) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Fallo cascà!'),
          reason: 'pressure_secret_partner',
        };
      }
    }
  }

  // 2. Waiting bot `Carica!` / `Liscia!` (strictly reliable teammates only — NEVER pre-reveal caller!)
  if (remainingAfterActorIds.length >= 1) {
    const currentWinner =
      tableTrick.length > 0 ? resolveBriscolaTrickWinner(tableTrick, briscolaSuit) : null;
    const callerAlreadyPlayed = callerId !== null && playedIds.has(callerId);

    for (let pos = 0; pos < remainingAfterActorIds.length; pos++) {
      const candId = remainingAfterActorIds[pos];
      const cand = players.find((p) => p.id === candId);
      if (!canBotAct(cand)) continue;
      const candIsCaller = callerId !== null && cand!.id === callerId;
      const candIsPartner = !isSoloCall && partnerId !== null && cand!.id === partnerId;
      if (candIsCaller && isSoloCall) continue;
      // Pre-reveal caller does NOT know who the partner is -> never yell Carica!/Liscia! at a stranger!
      if (!partnerRevealed && candIsCaller) continue;

      const holdsTrumpAce = cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 1);
      const holdsMasterTrumpThree =
        trumpAceAlreadyPlayed &&
        !trumpAceOnTable &&
        cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 3);
      const holdsMasterTrump = holdsTrumpAce || holdsMasterTrumpThree;

      const actorIsTeammateOfCand = partnerRevealed
        ? areKnownTeammatesForReaction(
            cand!.id,
            actorId,
            callerId,
            partnerId,
            isSoloCall,
            partnerRevealed
          )
        : candIsPartner
          ? actorId === callerId
          : actorId !== callerId && callerAlreadyPlayed;
      if (!actorIsTeammateOfCand) continue;

      const enemyHoldsMasterTrumpOnTable =
        currentWinner !== null &&
        isKnownEnemyForBot(
          cand!.id,
          currentWinner.playerId,
          callerId,
          partnerId,
          isSoloCall,
          partnerRevealed
        ) &&
        currentWinner.card.suit === briscolaSuit &&
        (currentWinner.card.rank === 1 ||
          (currentWinner.card.rank === 3 && trumpAceAlreadyPlayed));

      const winnerIsMasterTrumpTeammate =
        currentWinner !== null &&
        areKnownTeammatesForReaction(
          cand!.id,
          currentWinner.playerId,
          callerId,
          partnerId,
          isSoloCall,
          partnerRevealed
        ) &&
        currentWinner.card.suit === briscolaSuit &&
        (currentWinner.card.rank === 1 ||
          (currentWinner.card.rank === 3 && trumpAceAlreadyPlayed));

      const waitingIsImmediatelyLastSeat =
        remainingAfterActorIds.length === 1 && pos === 0;
      const canBeatWithTrumpLastSeat =
        waitingIsImmediatelyLastSeat &&
        currentWinner !== null &&
        leadSuit !== null &&
        cand!.hand.some(
          (c) =>
            c.suit === briscolaSuit &&
            cardBeatsCurrentWinner(c, currentWinner.card, leadSuit, briscolaSuit)
        );
      const canRequestCarica =
        !winnerIsMasterTrumpTeammate &&
        (holdsMasterTrump || (partnerRevealed && canBeatWithTrumpLastSeat) || (!candIsPartner && canBeatWithTrumpLastSeat));

      if (canRequestCarica) {
        if (rng() < 0.42) {
          return {
            botId: cand!.id,
            reaction: getBriscolaReactionByText('Carica!'),
            reason: 'ask_teammate_carico',
          };
        }
      } else if (
        tableTrick.length >= 1 &&
        currentWinner !== null &&
        leadSuit !== null &&
        isKnownEnemyForBot(
          cand!.id,
          currentWinner.playerId,
          callerId,
          partnerId,
          isSoloCall,
          partnerRevealed
        )
      ) {
        const candCannotBeatEnemy = !cand!.hand.some((c) =>
          cardBeatsCurrentWinner(c, currentWinner.card, leadSuit, briscolaSuit)
        );
        const enemyStrongThreat =
          currentWinner.card.suit === briscolaSuit ||
          getBriscolaRankPower(currentWinner.card.rank) >= getBriscolaRankPower(10);

        if (
          ((enemyHoldsMasterTrumpOnTable &&
            (waitingIsImmediatelyLastSeat || partnerRevealed || candIsPartner)) ||
            (waitingIsImmediatelyLastSeat && candCannotBeatEnemy && enemyStrongThreat)) &&
          rng() < 0.42
        ) {
          return {
            botId: cand!.id,
            reaction: getBriscolaReactionByText('Liscia!'),
            reason: 'ask_teammate_liscio',
          };
        }
      }
    }
  }

  return null;
}

/**
 * Evaluates contextual mid-trick quick reactions right after a card is played:
 * - `Chiamo!`: Caller (pre- or post-reveal, non-solo) invites the partner to drop the called card
 *   as long as the called card hasn't been played yet.
 * - `Carica!`: Either the current commanding winner OR a waiting bot clearly able to take the trick
 *   asks teammate(s) to load points.
 * - `Fallo cascà!`: Pre-reveal defender (or occasionally the secret partner bluffing to throw others off)
 *   encourages loading points on the felt to smoke out the socio.
 * Respects strict anti-cheat (each bot only uses its own role knowledge/hand + public table state).
 */
export function evaluateBriscolaBotPlayReaction(params: {
  tableTrick: readonly BriscolaPlayedCard[];
  playedInRound: readonly CardInstance[];
  briscolaSuit: EngineSuit;
  calledCard: CardInstance | null;
  callerId: string | null;
  partnerId: string | null;
  isSoloCall: boolean;
  partnerRevealed: boolean;
  trickIndex: number;
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotPlayReactionDecision | null {
  const {
    tableTrick,
    playedInRound,
    briscolaSuit,
    calledCard,
    callerId,
    partnerId,
    isSoloCall,
    partnerRevealed,
    trickIndex,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  if (tableTrick.length < 1 || tableTrick.length >= players.length) return null;

  const lastPlay = tableTrick[tableTrick.length - 1];
  const lastActorIdx = players.findIndex((p) => p.id === lastPlay.playerId);
  const actor = lastActorIdx >= 0 ? players[lastActorIdx] : undefined;
  const playedIds = new Set(tableTrick.map((p) => p.playerId));
  const remainingOrderedIds: string[] = [];
  if (lastActorIdx >= 0) {
    let cursor = lastActorIdx;
    for (let step = 0; step < players.length - 1; step++) {
      cursor = getNextBriscolaPlayerIndex(players.length, cursor);
      const id = players[cursor].id;
      if (!playedIds.has(id)) {
        remainingOrderedIds.push(id);
      }
    }
  } else {
    for (const p of players) {
      if (!playedIds.has(p.id)) remainingOrderedIds.push(p.id);
    }
  }
  if (remainingOrderedIds.length === 0) return null;

  const currentWinner = resolveBriscolaTrickWinner(tableTrick, briscolaSuit);
  const leadSuit = tableTrick[0].card.suit;
  const hasTrumpOnTable = tableTrick.some((p) => p.card.suit === briscolaSuit);
  const trumpAceAlreadyPlayed = playedInRound.some(
    (c) => c.suit === briscolaSuit && c.rank === 1
  );
  const trumpAceOnTable = tableTrick.some(
    (p) => p.card.suit === briscolaSuit && p.card.rank === 1
  );
  const calledCardAlreadyPlayed =
    calledCard !== null &&
    (playedInRound.some((c) => c.id === calledCard.id) ||
      tableTrick.some((p) => p.card.id === calledCard.id));

  const canBotAct = (bot: BriscolaPlayerState | undefined): boolean =>
    Boolean(
      bot &&
        bot.isBot &&
        hasRemainingRoundReactionQuota(reactionCountsThisRound, bot.id, maxReactionsPerRound) &&
        shouldBriscolaBotSpeak(bot, botPersonalities, rng)
    );

  // Actor-triggered reactions (require the player who just played to be an eligible bot)
  if (canBotAct(actor)) {
    const actorIsWinning = currentWinner.playerId === actor!.id;
    const actorIsCaller = callerId !== null && actor!.id === callerId;
    const actorIsPartner = !isSoloCall && partnerId !== null && actor!.id === partnerId;

    // 1. `Chiamo!`: Caller (ONLY pre-reveal, non-solo) invites the partner on a winning trump
    if (
      actorIsCaller &&
      !isSoloCall &&
      !partnerRevealed &&
      calledCard !== null &&
      !calledCardAlreadyPlayed &&
      lastPlay.card.suit === briscolaSuit &&
      actorIsWinning &&
      rng() < 0.55
    ) {
      return {
        botId: actor!.id,
        reaction: getBriscolaReactionByText('Chiamo!'),
        reason: 'caller_calls_partner',
      };
    }

    // 2A. `Carica!`: Current commanding trick winner asks a valid teammate behind to throw a carico
    if (actorIsWinning && !(actorIsCaller && isSoloCall)) {
      const onlyOneBehind = remainingOrderedIds.length === 1;
      const isMasterTrumpCommand =
        lastPlay.card.suit === briscolaSuit &&
        (lastPlay.card.rank === 1 || (lastPlay.card.rank === 3 && trumpAceAlreadyPlayed));
      const isTrumpKingCommand =
        lastPlay.card.suit === briscolaSuit && lastPlay.card.rank === 10 && onlyOneBehind;
      const isLeadSuitAceCommand =
        lastPlay.card.rank === 1 &&
        lastPlay.card.suit === leadSuit &&
        !hasTrumpOnTable &&
        onlyOneBehind;

      const hasTeammateBehind = partnerRevealed
        ? remainingOrderedIds.some((id) =>
            areKnownTeammatesForReaction(
              actor!.id,
              id,
              callerId,
              partnerId,
              isSoloCall,
              partnerRevealed
            )
          )
        : actorIsCaller
          ? !isSoloCall && isMasterTrumpCommand && remainingOrderedIds.length >= 1
          : actorIsPartner
            ? callerId !== null && remainingOrderedIds.includes(callerId)
            : callerId !== null && !remainingOrderedIds.includes(callerId);

      if (
        hasTeammateBehind &&
        (isMasterTrumpCommand || isTrumpKingCommand || isLeadSuitAceCommand) &&
        rng() < 0.58
      ) {
        return {
          botId: actor!.id,
          reaction: getBriscolaReactionByText('Carica!'),
          reason: 'ask_teammate_carico',
        };
      }
    }

    // 3. `Fallo cascà!`: Defender (or rare bluffing partner) pressures points pre-reveal
    if (!partnerRevealed && !calledCardAlreadyPlayed && !actorIsCaller) {
      const tablePts = getBriscolaTrickPoints(tableTrick);
      const playedPts = getBriscolaCardPoints(lastPlay.card);
      const hasMasterTrumpOnTrick = tableTrick.some(
        (p) =>
          p.card.suit === briscolaSuit &&
          (p.card.rank === 1 || (p.card.rank === 3 && trumpAceAlreadyPlayed))
      );
      const triggerProb = actorIsPartner ? 0.12 : 0.42;
      if (
        (playedPts >= 10 || (playedPts >= 4 && tablePts >= 10)) &&
        currentWinner.playerId !== callerId &&
        !hasMasterTrumpOnTrick &&
        rng() < triggerProb
      ) {
        return {
          botId: actor!.id,
          reaction: getBriscolaReactionByText('Fallo cascà!'),
          reason: 'pressure_secret_partner',
        };
      }
    }
  }

  // 2B. `Carica!`: A waiting bot (NEVER pre-reveal caller) that clearly wins asks teammate before it to load points
  const callerAlreadyPlayed = callerId !== null && playedIds.has(callerId);
  for (let pos = 1; pos < remainingOrderedIds.length; pos++) {
    const candId = remainingOrderedIds[pos];
    const cand = players.find((p) => p.id === candId);
    if (!canBotAct(cand)) continue;
    const candIsCaller = callerId !== null && cand!.id === callerId;
    const candIsPartner = !isSoloCall && partnerId !== null && cand!.id === partnerId;
    if (candIsCaller && isSoloCall) continue;
    if (!partnerRevealed && candIsCaller) continue;

    const holdsTrumpAce = cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 1);
    const holdsMasterTrumpThree =
      trumpAceAlreadyPlayed &&
      !trumpAceOnTable &&
      cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 3);

    const playersBeforeCand = remainingOrderedIds.slice(0, pos);
    const hasTeammateBeforeCand = partnerRevealed
      ? playersBeforeCand.some((id) =>
          areKnownTeammatesForReaction(
            cand!.id,
            id,
            callerId,
            partnerId,
            isSoloCall,
            partnerRevealed
          )
        )
      : candIsPartner
        ? callerId !== null && playersBeforeCand.includes(callerId) && (holdsTrumpAce || holdsMasterTrumpThree)
        : playersBeforeCand.some((id) => id !== callerId) && callerAlreadyPlayed;
    if (!hasTeammateBeforeCand) continue;

    const isImmediatelyLast = pos === 1 && remainingOrderedIds.length === 2;
    const canGuaranteeLastSeatTrumpWin =
      isImmediatelyLast &&
      cand!.hand.some(
        (c) =>
          c.suit === briscolaSuit &&
          cardBeatsCurrentWinner(c, currentWinner.card, leadSuit, briscolaSuit)
      );

    if ((holdsTrumpAce || holdsMasterTrumpThree || canGuaranteeLastSeatTrumpWin) && rng() < 0.42) {
      return {
        botId: cand!.id,
        reaction: getBriscolaReactionByText('Carica!'),
        reason: 'ask_teammate_carico',
      };
    }
  }

  return null;
}

/**
 * Evaluates a strictly public quick reaction after a Briscola trick completes.
 * NEVER accesses secret partner identity or hidden hands (100% anti-cheat safe).
 */
export function evaluateBriscolaBotTrickReaction(params: {
  completedTrick: readonly BriscolaPlayedCard[];
  trickWinnerId: string;
  briscolaSuit: EngineSuit;
  trickIndex: number;
  partnerRevealed: boolean;
  callerId?: string | null;
  partnerId?: string | null;
  players: readonly BriscolaPlayerState[];
  allowRandomBeers?: boolean;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotTrickReactionDecision | null {
  const {
    completedTrick,
    trickWinnerId,
    briscolaSuit,
    trickIndex,
    partnerRevealed,
    callerId = null,
    partnerId = null,
    players,
    allowRandomBeers = true,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  const botById = new Map(
    players
      .filter(
        (p) =>
          p.isBot &&
          hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound)
      )
      .map((p) => [p.id, p])
  );
  if (botById.size === 0 || completedTrick.length === 0) return null;

  const isWillingBot = (id: string): boolean => {
    const bot = botById.get(id);
    if (!bot) return false;
    return shouldBriscolaBotSpeak(bot, botPersonalities, rng);
  };

  const trickPoints = getBriscolaTrickPoints(completedTrick);
  const winnerPlay = completedTrick.find((p) => p.playerId === trickWinnerId);
  const leadSuit = completedTrick[0].card.suit;
  const wonByTrumpCut =
    Boolean(winnerPlay) &&
    winnerPlay!.card.suit === briscolaSuit &&
    leadSuit !== briscolaSuit;

  const caricoDonorIds = completedTrick
    .filter(
      (play) =>
        play.playerId !== trickWinnerId &&
        isBriscolaCarico(play.card) &&
        !areKnownTeammatesForReaction(
          play.playerId,
          trickWinnerId,
          callerId,
          partnerId,
          partnerId === null,
          partnerRevealed
        )
    )
    .map((play) => play.playerId);

  // 1. Big trump cut over at least one carico (>= 14 pts total)
  if (wonByTrumpCut && caricoDonorIds.length > 0 && trickPoints >= 14 && rng() < 0.72) {
    const winnerCanSpeak = isWillingBot(trickWinnerId);
    const willingDonors = caricoDonorIds.filter((id) => isWillingBot(id));

    if (winnerCanSpeak && (willingDonors.length === 0 || rng() < 0.58)) {
      return {
        botId: trickWinnerId,
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_TRUMP_CUT_WINNER_PHRASES, rng)
        ),
        reason: 'trump_cut_carico_winner',
      };
    }
    if (willingDonors.length > 0) {
      return {
        botId: pickRandom(willingDonors, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
        ),
        reason: 'trump_cut_carico_victim',
      };
    }
  }

  // 2. Massive point trick (>= 20 pts, e.g. double carico!) — same celebration/victim pool as Bisca & Tressette
  if (trickPoints >= 20 && rng() < 0.65) {
    if (isWillingBot(trickWinnerId)) {
      return {
        botId: trickWinnerId,
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
    const willingDonors = caricoDonorIds.filter((id) => isWillingBot(id));
    if (willingDonors.length > 0) {
      return {
        botId: pickRandom(willingDonors, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
    const winningTeammates = Array.from(botById.keys()).filter(
      (id) =>
        id !== trickWinnerId &&
        areKnownTeammatesForReaction(
          id,
          trickWinnerId,
          callerId,
          partnerId,
          partnerId === null,
          partnerRevealed
        ) &&
        isWillingBot(id)
    );
    if (winningTeammates.length > 0) {
      return {
        botId: pickRandom(winningTeammates, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
  }

  // Suppress unused warning on trickIndex while preserving public param signature
  void trickIndex;

  // 3. Ambient Beers? on quiet tricks
  if (allowRandomBeers && trickPoints <= 4 && rng() < 0.12) {
    const willingIds = Array.from(botById.keys()).filter((id) => isWillingBot(id));
    if (willingIds.length > 0) {
      return {
        botId: pickRandom(willingIds, rng),
        reaction: getBriscolaReactionByText('Beers?'),
        reason: 'random_beers',
      };
    }
  }

  return null;
}

/**
 * Evaluates a bot reaction right after the secret partner or solo caller becomes publicly revealed.
 */
export function evaluateBriscolaBotRevealReaction(params: {
  revealerId: string;
  isSoloCall: boolean;
  callerId?: string | null;
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotRevealReactionDecision | null {
  const {
    revealerId,
    isSoloCall,
    callerId = null,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  if (rng() >= 0.6) return null;

  const willingDefenders = players.filter(
    (p) =>
      p.isBot &&
      p.id !== revealerId &&
      (isSoloCall || p.id !== callerId) &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(p, botPersonalities, rng)
  );
  if (willingDefenders.length === 0) return null;

  const speaker = pickRandom(willingDefenders, rng);
  if (isSoloCall) {
    return {
      botId: speaker.id,
      reaction: getBriscolaReactionByText(
        pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
      ),
      reason: 'solo_revealed',
    };
  }
  return {
    botId: speaker.id,
    reaction: getBriscolaReactionByText(
      pickRandom(BRISCOLA_CARICO_VICTIM_PHRASES, rng)
    ),
    reason: 'partner_revealed',
  };
}

/**
 * Evaluates a pirate quick reaction at the end of a Briscola hand (`ROUND_SUMMARY`).
 */
export function evaluateBriscolaBotHandSummaryReaction(params: {
  handEntry: BriscolaHandHistoryEntry;
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotSummaryReactionDecision | null {
  const {
    handEntry,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  const botById = new Map(
    players
      .filter(
        (p) =>
          p.isBot &&
          hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound)
      )
      .map((p) => [p.id, p])
  );
  if (botById.size === 0) return null;

  const isWillingBot = (id: string): boolean => {
    const bot = botById.get(id);
    if (!bot) return false;
    return shouldBriscolaBotSpeak(bot, botPersonalities, rng);
  };

  const callerTeamBots = [handEntry.callerId, handEntry.partnerId]
    .filter((id): id is string => Boolean(id))
    .filter((id) => isWillingBot(id));
  const defenderBots = players
    .filter(
      (p) =>
        p.id !== handEntry.callerId &&
        p.id !== handEntry.partnerId &&
        isWillingBot(p.id)
    )
    .map((p) => p.id);

  // 1. Solo 1 vs 4 victory!
  if (handEntry.isSoloCall && handEntry.callerTeamWon) {
    if (isWillingBot(handEntry.callerId)) {
      return {
        botId: handEntry.callerId,
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)),
        reason: 'solo_win',
      };
    }
    if (defenderBots.length > 0) {
      return {
        botId: pickRandom(defenderBots, rng),
        reaction: getBriscolaReactionByText('Lo zì...'),
        reason: 'solo_win',
      };
    }
  }

  // 2. Cappotto 120!
  if (handEntry.callerTeamPoints === 120 || handEntry.defenderTeamPoints === 120) {
    const winners = handEntry.callerTeamPoints === 120 ? callerTeamBots : defenderBots;
    if (winners.length > 0) {
      return {
        botId: pickRandom(winners, rng),
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)),
        reason: 'cappotto_120',
      };
    }
  }

  // 3. High bid (>= 85) succeeded or crashed
  if (handEntry.auctionBid >= 85) {
    if (handEntry.callerTeamWon && callerTeamBots.length > 0) {
      return {
        botId: pickRandom(callerTeamBots, rng),
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)),
        reason: 'bold_bid_won',
      };
    }
    if (!handEntry.callerTeamWon && defenderBots.length > 0) {
      return {
        botId: pickRandom(defenderBots, rng),
        reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_DEFENDER_MOCK_PHRASES, rng)),
        reason: 'bold_bid_failed',
      };
    }
  }

  return null;
}

export function chooseBriscolaImpatientBotReaction(params: {
  players: readonly BriscolaPlayerState[];
  activePlayerId: string;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): { botId: string; reaction: PirateQuickReaction } | null {
  const {
    players,
    activePlayerId,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  const eligibleBots = players.filter(
    (p) =>
      p.isBot &&
      p.id !== activePlayerId &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(p, botPersonalities, rng)
  );
  if (eligibleBots.length === 0) return null;

  const speaker = pickRandom(eligibleBots, rng);
  return {
    botId: speaker.id,
    reaction: getBriscolaReactionByText(pickRandom(BRISCOLA_IMPATIENT_PHRASES, rng)),
  };
}

export function chooseBriscolaAnytimeBeersBotReaction(params: {
  players: readonly BriscolaPlayerState[];
  roundIndex: number;
  lastManualRoundByBot: Readonly<Record<string, number>>;
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): { botId: string; reaction: PirateQuickReaction } | null {
  const {
    players,
    roundIndex,
    lastManualRoundByBot,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  const bots = players.filter((p) => p.isBot);
  if (bots.length === 0) return null;

  const spokeThisRoundCount = bots.filter(
    (b) => lastManualRoundByBot[b.id] === roundIndex
  ).length;
  const maxSpeakersThisRound = Math.max(1, Math.ceil(bots.length / 2));
  if (spokeThisRoundCount >= maxSpeakersThisRound) {
    return null;
  }

  const restedBots = bots.filter((b) => {
    const lastRound = lastManualRoundByBot[b.id];
    const rested = lastRound === undefined || lastRound < roundIndex - 1;
    return (
      rested &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, b.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(b, botPersonalities, rng)
    );
  });
  if (restedBots.length === 0) return null;

  if (spokeThisRoundCount > 0 && rng() >= 0.55) {
    return null;
  }

  const speaker = pickRandom(restedBots, rng);
  return {
    botId: speaker.id,
    reaction: getBriscolaReactionByText('Beers?'),
  };
}

/** Convenience re-export for UI/adapter trick point checks. */
export { getBriscolaCardPoints };
