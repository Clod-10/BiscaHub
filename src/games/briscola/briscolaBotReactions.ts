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

/** Pause after a bot emits a pre-play tactical phrase (`Chiamo!`, `Carica!`, `Fallo cascà!`) before playing its card. */
export const BRISCOLA_BOT_PHRASE_PAUSE_MS = 1500;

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

    // 1A. `Chiamo!`: Caller (pre- or post-reveal, non-solo) while calledCard hasn't been played yet
    const partnerStillToPlay =
      !partnerRevealed || (partnerId !== null && remainingAfterActorIds.includes(partnerId));
    if (
      actorIsCaller &&
      !isSoloCall &&
      calledCard !== null &&
      !calledCardAlreadyPlayed &&
      plannedCard.id !== calledCard.id &&
      partnerStillToPlay
    ) {
      const callingWithTrump = plannedCard.suit === briscolaSuit;
      const callingWithLead =
        tableTrick.length === 0 &&
        trickIndex >= 1 &&
        trickIndex <= 5 &&
        getBriscolaCardPoints(plannedCard) <= 4;
      if ((callingWithTrump && rng() < 0.58) || (!callingWithTrump && callingWithLead && rng() < 0.24)) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Chiamo!'),
          reason: 'caller_calls_partner',
        };
      }
    }

    // 1B. `Carica!`: Acting bot is about to play a commanding card and a teammate acts after it
    if (actorWinsNow && !(actorIsCaller && isSoloCall)) {
      const isTrumpCommand =
        plannedCard.suit === briscolaSuit &&
        (plannedCard.rank === 1 ||
          (plannedCard.rank === 3 && trumpAceAlreadyPlayed) ||
          (getBriscolaRankPower(plannedCard.rank) >= getBriscolaRankPower(8) &&
            remainingAfterActorIds.length <= 2));
      const isLeadSuitAceCommand =
        plannedCard.rank === 1 &&
        plannedCard.suit === leadSuit &&
        !hasTrumpOnTable;

      const hasTeammateBehind = partnerRevealed
        ? actorIsCaller
          ? !isSoloCall && partnerId !== null && remainingAfterActorIds.includes(partnerId)
          : actorIsPartner
            ? callerId !== null && remainingAfterActorIds.includes(callerId)
            : remainingAfterActorIds.some((id) => id !== callerId && id !== partnerId)
        : actorIsCaller
          ? !isSoloCall && remainingAfterActorIds.length >= 1
          : actorIsPartner
            ? callerId !== null && remainingAfterActorIds.includes(callerId)
            : remainingAfterActorIds.some((id) => id !== callerId);

      if (
        hasTeammateBehind &&
        ((isTrumpCommand && rng() < 0.62) || (isLeadSuitAceCommand && rng() < 0.4))
      ) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Carica!'),
          reason: 'ask_teammate_carico',
        };
      }
    }

    // 1D. `Liscia!`: Acting bot is discarding 0 pts into a strong/dangerous known-enemy winning trick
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
      (winnerAfterPlay.card.suit === briscolaSuit ||
        getBriscolaRankPower(winnerAfterPlay.card.rank) >= getBriscolaRankPower(10))
    ) {
      const hasTeammateBehind = partnerRevealed
        ? actorIsCaller
          ? !isSoloCall && partnerId !== null && remainingAfterActorIds.includes(partnerId)
          : actorIsPartner
            ? callerId !== null && remainingAfterActorIds.includes(callerId)
            : remainingAfterActorIds.some((id) => id !== callerId && id !== partnerId)
        : actorIsCaller
          ? false
          : actorIsPartner
            ? callerId !== null && remainingAfterActorIds.includes(callerId)
            : remainingAfterActorIds.some((id) => id !== callerId);

      if (hasTeammateBehind && rng() < 0.45) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Liscia!'),
          reason: 'ask_teammate_liscio',
        };
      }
    }

    // 1C. `Fallo cascà!`: Pre-reveal defender (or occasional secret partner bluffing) pressures points
    if (!partnerRevealed && !actorIsCaller) {
      const tablePtsAfter = getBriscolaTrickPoints(hypotheticalTrick);
      const playedPts = getBriscolaCardPoints(plannedCard);
      const callerWinningUnbeatableTrump =
        winnerAfterPlay.playerId === callerId &&
        winnerAfterPlay.card.suit === briscolaSuit &&
        (winnerAfterPlay.card.rank === 1 || winnerAfterPlay.card.rank === 3);
      const triggerProb = actorIsPartner ? 0.18 : 0.45;
      if ((playedPts >= 4 || tablePtsAfter >= 10) && !callerWinningUnbeatableTrump && rng() < triggerProb) {
        return {
          botId: actor.id,
          reaction: getBriscolaReactionByText('Fallo cascà!'),
          reason: 'pressure_secret_partner',
        };
      }
    }
  }

  // 2. Waiting bot `Carica!`: tells the currently acting teammate (`actorId`) to load points
  if (remainingAfterActorIds.length >= 1) {
    const tablePtsNow = tableTrick.length > 0 ? getBriscolaTrickPoints(tableTrick) : 0;
    const currentWinner =
      tableTrick.length > 0 ? resolveBriscolaTrickWinner(tableTrick, briscolaSuit) : null;

    for (let pos = 0; pos < remainingAfterActorIds.length; pos++) {
      const candId = remainingAfterActorIds[pos];
      const cand = players.find((p) => p.id === candId);
      if (!canBotAct(cand)) continue;
      const candIsCaller = callerId !== null && cand!.id === callerId;
      const candIsPartner = !isSoloCall && partnerId !== null && cand!.id === partnerId;
      if (candIsCaller && isSoloCall) continue;

      const actorIsTeammateOfCand = partnerRevealed
        ? candIsCaller
          ? !isSoloCall && actorId === partnerId
          : candIsPartner
            ? actorId === callerId
            : actorId !== callerId && actorId !== partnerId
        : candIsCaller
          ? true
          : candIsPartner
            ? actorId === callerId
            : actorId !== callerId;
      if (!actorIsTeammateOfCand) continue;

      const candWinnerIsTeam =
        currentWinner !== null &&
        (partnerRevealed
          ? candIsCaller || candIsPartner
            ? currentWinner.playerId === callerId || currentWinner.playerId === partnerId
            : currentWinner.playerId !== callerId && currentWinner.playerId !== partnerId
          : candIsPartner
            ? currentWinner.playerId === callerId
            : false);
      if (candWinnerIsTeam && tablePtsNow >= 20) continue;

      const waitingIsLastSeat = pos === remainingAfterActorIds.length - 1;
      const holdsTrumpAce = cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 1);
      const holdsMasterTrumpThree =
        trumpAceAlreadyPlayed &&
        !trumpAceOnTable &&
        cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 3);
      const canGuaranteeLastSeatWin =
        waitingIsLastSeat &&
        currentWinner !== null &&
        leadSuit !== null &&
        cand!.hand.some((c) =>
          cardBeatsCurrentWinner(c, currentWinner.card, leadSuit, briscolaSuit)
        );

      if (holdsTrumpAce || holdsMasterTrumpThree) {
        if (rng() < 0.45) {
          return {
            botId: cand!.id,
            reaction: getBriscolaReactionByText('Carica!'),
            reason: 'ask_teammate_carico',
          };
        }
      } else if (canGuaranteeLastSeatWin && rng() < 0.38) {
        return {
          botId: cand!.id,
          reaction: getBriscolaReactionByText('Carica!'),
          reason: 'ask_teammate_carico',
        };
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
        const enemyHoldsMasterTrump =
          currentWinner.card.suit === briscolaSuit &&
          (currentWinner.card.rank === 1 ||
            (currentWinner.card.rank === 3 && trumpAceAlreadyPlayed));
        const candCannotBeatEnemy = !cand!.hand.some((c) =>
          cardBeatsCurrentWinner(c, currentWinner.card, leadSuit, briscolaSuit)
        );
        const enemyStrongThreat =
          currentWinner.card.suit === briscolaSuit ||
          getBriscolaRankPower(currentWinner.card.rank) >= getBriscolaRankPower(10);

        if ((enemyHoldsMasterTrump || (candCannotBeatEnemy && enemyStrongThreat)) && rng() < 0.42) {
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

    // 1. `Chiamo!`: Caller (pre- OR post-reveal, non-solo) invites the partner while calledCard hasn't been played yet
    const partnerStillToPlayInTrick =
      !partnerRevealed || (partnerId !== null && remainingOrderedIds.includes(partnerId));
    if (
      actorIsCaller &&
      !isSoloCall &&
      calledCard !== null &&
      !calledCardAlreadyPlayed &&
      partnerStillToPlayInTrick
    ) {
      const calledByPlayingTrump = lastPlay.card.suit === briscolaSuit;
      const calledByLeading = tableTrick.length === 1 && trickIndex >= 1 && trickIndex <= 5;
      if (
        (calledByPlayingTrump && rng() < 0.55) ||
        (!calledByPlayingTrump && calledByLeading && rng() < 0.26)
      ) {
        return {
          botId: actor!.id,
          reaction: getBriscolaReactionByText('Chiamo!'),
          reason: 'caller_calls_partner',
        };
      }
    }

    // 2A. `Carica!`: Current commanding trick winner asks a teammate behind to throw a carico
    if (actorIsWinning) {
      const isTrumpCommand =
        lastPlay.card.suit === briscolaSuit &&
        (lastPlay.card.rank === 1 ||
          (lastPlay.card.rank === 3 && trumpAceAlreadyPlayed) ||
          (getBriscolaRankPower(lastPlay.card.rank) >= getBriscolaRankPower(10) &&
            remainingOrderedIds.length <= 2));
      const isLeadSuitAceCommand =
        lastPlay.card.rank === 1 &&
        lastPlay.card.suit === leadSuit &&
        !hasTrumpOnTable;

      let hasTeammateBehind = false;
      if (partnerRevealed) {
        if (actorIsCaller) {
          hasTeammateBehind =
            !isSoloCall && partnerId !== null && remainingOrderedIds.includes(partnerId);
        } else if (actorIsPartner) {
          hasTeammateBehind = callerId !== null && remainingOrderedIds.includes(callerId);
        } else {
          hasTeammateBehind = remainingOrderedIds.some(
            (id) => id !== callerId && id !== partnerId
          );
        }
      } else if (actorIsCaller) {
        hasTeammateBehind = !isSoloCall && remainingOrderedIds.length >= 1;
      } else if (actorIsPartner) {
        hasTeammateBehind = callerId !== null && remainingOrderedIds.includes(callerId);
      } else {
        hasTeammateBehind = remainingOrderedIds.some((id) => id !== callerId);
      }

      if (
        hasTeammateBehind &&
        ((isTrumpCommand && rng() < 0.62) || (isLeadSuitAceCommand && rng() < 0.42))
      ) {
        return {
          botId: actor!.id,
          reaction: getBriscolaReactionByText('Carica!'),
          reason: 'ask_teammate_carico',
        };
      }
    }

    // 3. `Fallo cascà!`: Defender (or occasionally the secret partner bluffing) pressures to load points pre-reveal
    if (!partnerRevealed && !actorIsCaller) {
      const tablePts = getBriscolaTrickPoints(tableTrick);
      const playedPts = getBriscolaCardPoints(lastPlay.card);
      const callerWinningWithTrump =
        currentWinner.playerId === callerId && currentWinner.card.suit === briscolaSuit;
      const triggerProb = actorIsPartner ? 0.2 : 0.46;
      if ((playedPts >= 4 || tablePts >= 10) && !callerWinningWithTrump && rng() < triggerProb) {
        return {
          botId: actor!.id,
          reaction: getBriscolaReactionByText('Fallo cascà!'),
          reason: 'pressure_secret_partner',
        };
      }
    }
  }

  // 2B. `Carica!`: A bot still waiting to play that clearly can win the trick asks teammate(s) before it to load points
  for (let pos = 1; pos < remainingOrderedIds.length; pos++) {
    const candId = remainingOrderedIds[pos];
    const cand = players.find((p) => p.id === candId);
    if (!canBotAct(cand)) continue;
    const candIsCaller = callerId !== null && cand!.id === callerId;
    const candIsPartner = !isSoloCall && partnerId !== null && cand!.id === partnerId;
    if (candIsCaller && isSoloCall) continue;

    const playersBeforeCand = remainingOrderedIds.slice(0, pos);
    const hasTeammateBeforeCand = partnerRevealed
      ? candIsCaller
        ? partnerId !== null && playersBeforeCand.includes(partnerId)
        : candIsPartner
          ? callerId !== null && playersBeforeCand.includes(callerId)
          : playersBeforeCand.some((id) => id !== callerId && id !== partnerId)
      : candIsCaller
        ? playersBeforeCand.length >= 1
        : candIsPartner
          ? callerId !== null && playersBeforeCand.includes(callerId)
          : playersBeforeCand.some((id) => id !== callerId);
    if (!hasTeammateBeforeCand) continue;

    const isLastToPlay = pos === remainingOrderedIds.length - 1;
    const holdsTrumpAce = cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 1);
    const holdsMasterTrumpThree =
      trumpAceAlreadyPlayed &&
      !trumpAceOnTable &&
      cand!.hand.some((c) => c.suit === briscolaSuit && c.rank === 3);
    const canGuaranteeLastSeatWin =
      isLastToPlay &&
      cand!.hand.some((c) =>
        cardBeatsCurrentWinner(c, currentWinner.card, leadSuit, briscolaSuit)
      );

    if ((holdsTrumpAce || holdsMasterTrumpThree || canGuaranteeLastSeatWin) && rng() < 0.48) {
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
    .filter((play) => play.playerId !== trickWinnerId && isBriscolaCarico(play.card))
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
    const bystanders = Array.from(botById.keys()).filter(
      (id) => id !== trickWinnerId && isWillingBot(id)
    );
    if (bystanders.length > 0) {
      return {
        botId: pickRandom(bystanders, rng),
        reaction: getBriscolaReactionByText(
          pickRandom(BRISCOLA_CELEBRATION_PHRASES, rng)
        ),
        reason: 'heavy_carico_trick',
      };
    }
  }

  // 3. Mid-hand banter while the secret partner is still unrevealed (mostly defenders; secret partner occasionally bluffs)
  if (!partnerRevealed && trickIndex >= 2 && trickIndex <= 5 && rng() < 0.24) {
    const willingBanterIds = Array.from(botById.keys()).filter(
      (id) => id !== callerId && isWillingBot(id)
    );
    if (willingBanterIds.length > 0) {
      const pickedId = pickRandom(willingBanterIds, rng);
      if (pickedId !== partnerId || rng() < 0.35) {
        return {
          botId: pickedId,
          reaction: getBriscolaReactionByText('Fallo cascà!'),
          reason: 'mystery_partner_banter',
        };
      }
    }
  }

  // 4. Ambient Beers? on quiet tricks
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
  players: readonly BriscolaPlayerState[];
  botPersonalities?: boolean;
  reactionCountsThisRound?: Readonly<Record<string, number>>;
  maxReactionsPerRound?: number;
  rng?: () => number;
}): BriscolaBotRevealReactionDecision | null {
  const {
    revealerId,
    isSoloCall,
    players,
    botPersonalities = false,
    reactionCountsThisRound,
    maxReactionsPerRound = BRISCOLA_MAX_REACTIONS_PER_TRICK,
    rng = Math.random,
  } = params;

  if (rng() >= 0.6) return null;

  const willingOtherBots = players.filter(
    (p) =>
      p.isBot &&
      p.id !== revealerId &&
      hasRemainingRoundReactionQuota(reactionCountsThisRound, p.id, maxReactionsPerRound) &&
      shouldBriscolaBotSpeak(p, botPersonalities, rng)
  );
  if (willingOtherBots.length === 0) return null;

  const speaker = pickRandom(willingOtherBots, rng);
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
