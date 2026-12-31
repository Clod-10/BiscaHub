import {
  getCardHierarchyIndex,
  isAceOfDenari,
  type AceDenariChoice,
  type BiscaMatchState,
  type CardInstance,
  type EngineRank,
} from './bisca/biscaEngine';
import {
  getBriscolaCardPoints,
  type BriscolaMatchState,
} from './briscola/briscolaEngine';
import {
  getTressetteCardThirds,
  isAssoDiBastoni,
  type TressetteMatchState,
} from './tressette/tressetteEngine';

/** Tressette strength order (weakest -> strongest): 4 < 5 < 6 < 7 < Fante(8) < Cavallo(9) < Re(10) < Asso(1) < 2 < 3 */
const TRESSETTE_POWER_SEQ: readonly EngineRank[] = [4, 5, 6, 7, 8, 9, 10, 1, 2, 3];
const TRESSETTE_POWER_INDEX: Readonly<Record<EngineRank, number>> = {
  4: 0,
  5: 1,
  6: 2,
  7: 3,
  8: 4,
  9: 5,
  10: 6,
  1: 7,
  2: 8,
  3: 9,
};

/** Briscola strength order (weakest -> strongest): 2 < 4 < 5 < 6 < 7 < Fante(8) < Cavallo(9) < Re(10) < 3 < Asso(1) */
const BRISCOLA_POWER_SEQ: readonly EngineRank[] = [2, 4, 5, 6, 7, 8, 9, 10, 3, 1];
const BRISCOLA_POWER_INDEX: Readonly<Record<EngineRank, number>> = {
  2: 0,
  4: 1,
  5: 2,
  6: 3,
  7: 4,
  8: 5,
  9: 6,
  10: 7,
  3: 8,
  1: 9,
};

/**
 * Returns true if `cardA` and `cardB` are strategically indistinguishable in Bisca
 * at `state` from `humanId`'s perspective:
 * - No unseen card (and no card currently sitting on `tableTrick`) falls strictly between them
 *   in Bisca's total hierarchy `1..39`.
 * - Asso di Denari is never equivalent to any other card.
 */
export function areBiscaCardsEquivalent(
  state: BiscaMatchState,
  humanId: string,
  cardA: CardInstance,
  cardB: CardInstance,
  aceChoiceA?: AceDenariChoice,
  aceChoiceB?: AceDenariChoice
): boolean {
  if (cardA.id === cardB.id) {
    return !isAceOfDenari(cardA) || (aceChoiceA ?? 'max') === (aceChoiceB ?? 'max');
  }
  if (isAceOfDenari(cardA) || isAceOfDenari(cardB)) {
    return false;
  }

  const idxA = getCardHierarchyIndex({ playerId: humanId, card: cardA });
  const idxB = getCardHierarchyIndex({ playerId: humanId, card: cardB });
  const low = Math.min(idxA, idxB);
  const high = Math.max(idxA, idxB);
  if (high - low <= 1) {
    return true;
  }

  const actor = state.players.find((p) => p.id === humanId);
  const tableTrickIds = new Set(state.tableTrick.map((t) => t.card.id));
  const goneOrOwned = new Set<number>();

  if (actor) {
    for (const c of actor.hand) {
      if (!isAceOfDenari(c)) {
        goneOrOwned.add(getCardHierarchyIndex({ playerId: humanId, card: c }));
      }
    }
  }
  for (const c of state.playedInRound ?? []) {
    if (!isAceOfDenari(c) && !tableTrickIds.has(c.id)) {
      goneOrOwned.add(getCardHierarchyIndex({ playerId: humanId, card: c }));
    }
  }

  for (let h = low + 1; h < high; h++) {
    if (!goneOrOwned.has(h)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true if `cardA` and `cardB` are strategically indistinguishable in Tressette a perdere
 * at `state` from `humanId`'s perspective:
 * - Same suit and identical fractional point value (thirds), excluding Asso di Bastoni.
 * - Every intermediate rank in that suit is either in the actor's hand, removed from the deck
 *   (e.g. 6/7p removed 4s and exposed 5), already played in a previous trick, or discarded
 *   off-suit on the current trick.
 */
export function areTressetteCardsEquivalent(
  state: TressetteMatchState,
  humanId: string,
  cardA: CardInstance,
  cardB: CardInstance
): boolean {
  if (cardA.id === cardB.id) {
    return true;
  }
  if (cardA.suit !== cardB.suit) {
    return false;
  }
  if (isAssoDiBastoni(cardA) || isAssoDiBastoni(cardB)) {
    return false;
  }
  if (getTressetteCardThirds(cardA) !== getTressetteCardThirds(cardB)) {
    return false;
  }

  const pA = TRESSETTE_POWER_INDEX[cardA.rank];
  const pB = TRESSETTE_POWER_INDEX[cardB.rank];
  const low = Math.min(pA, pB);
  const high = Math.max(pA, pB);
  if (high - low <= 1) {
    return true;
  }

  const suit = cardA.suit;
  const actor = state.players.find((p) => p.id === humanId);
  const leadSuit = state.tableTrick[0]?.card.suit ?? null;
  const blockingTableIds = new Set<string>();
  for (const t of state.tableTrick) {
    if (leadSuit && t.card.suit === leadSuit) {
      blockingTableIds.add(t.card.id);
    }
  }

  const goneOrOwned = new Set<string>();
  if (actor) {
    for (const c of actor.hand) {
      if (c.suit === suit) goneOrOwned.add(c.id);
    }
  }
  for (const c of state.removedCards ?? []) {
    if (c.suit === suit) goneOrOwned.add(c.id);
  }
  for (const c of state.playedInRound ?? []) {
    if (c.suit === suit && !blockingTableIds.has(c.id)) {
      goneOrOwned.add(c.id);
    }
  }
  for (const t of state.tableTrick) {
    if (t.card.suit === suit && !blockingTableIds.has(t.card.id)) {
      goneOrOwned.add(t.card.id);
    }
  }

  for (let p = low + 1; p < high; p++) {
    if (!goneOrOwned.has(`${suit}-${TRESSETTE_POWER_SEQ[p]}`)) {
      return false;
    }
  }
  return true;
}

/**
 * Returns true if `cardA` and `cardB` are strategically indistinguishable in Briscola a 5
 * at `state` from `humanId`'s perspective:
 * - Same suit and identical point value (only lisci 2, 4, 5, 6, 7 share 0 points).
 * - Never treats the unrevealed called card as equivalent to another card (playing it reveals roles).
 * - Every intermediate rank in that suit is owned by the actor, played in a prior trick,
 *   or discarded off-suit (neither lead suit nor trump) on the current trick.
 */
export function areBriscolaCardsEquivalent(
  state: BriscolaMatchState,
  humanId: string,
  cardA: CardInstance,
  cardB: CardInstance
): boolean {
  if (cardA.id === cardB.id) {
    return true;
  }
  if (cardA.suit !== cardB.suit) {
    return false;
  }
  if (
    !state.partnerRevealed &&
    state.calledCard &&
    (cardA.id === state.calledCard.id || cardB.id === state.calledCard.id)
  ) {
    return false;
  }
  if (getBriscolaCardPoints(cardA) !== getBriscolaCardPoints(cardB)) {
    return false;
  }

  const pA = BRISCOLA_POWER_INDEX[cardA.rank];
  const pB = BRISCOLA_POWER_INDEX[cardB.rank];
  const low = Math.min(pA, pB);
  const high = Math.max(pA, pB);
  if (high - low <= 1) {
    return true;
  }

  const suit = cardA.suit;
  const actor = state.players.find((p) => p.id === humanId);
  const leadSuit = state.tableTrick[0]?.card.suit ?? null;
  const trumpSuit = state.briscolaSuit;
  const blockingTableIds = new Set<string>();
  for (const t of state.tableTrick) {
    if ((leadSuit && t.card.suit === leadSuit) || (trumpSuit && t.card.suit === trumpSuit)) {
      blockingTableIds.add(t.card.id);
    }
  }

  const goneOrOwned = new Set<string>();
  if (actor) {
    for (const c of actor.hand) {
      if (c.suit === suit) goneOrOwned.add(c.id);
    }
  }
  for (const c of state.playedInRound ?? []) {
    if (c.suit === suit && !blockingTableIds.has(c.id)) {
      goneOrOwned.add(c.id);
    }
  }
  for (const t of state.tableTrick) {
    if (t.card.suit === suit && !blockingTableIds.has(t.card.id)) {
      goneOrOwned.add(t.card.id);
    }
  }

  for (let p = low + 1; p < high; p++) {
    if (!goneOrOwned.has(`${suit}-${BRISCOLA_POWER_SEQ[p]}`)) {
      return false;
    }
  }
  return true;
}
