import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import { BRISCOLA_QUICK_REACTIONS, MAX_REACTIONS_PER_ROUND } from '../../utils/handHelpers';
import {
  chooseBriscolaAnytimeBeersBotReaction,
  chooseBriscolaImpatientBotReaction,
  evaluateBriscolaBotHandSummaryReaction,
  evaluateBriscolaBotRevealReaction,
  evaluateBriscolaBotTrickReaction,
  getBriscolaReactionByText,
} from './briscolaBotReactions';
import type { BriscolaHandHistoryEntry, BriscolaPlayerState } from './briscolaEngine';

function c(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makeBotPlayers(): BriscolaPlayerState[] {
  return [
    { id: 'p1', name: 'Umano', isBot: false, score: 0, hand: [], tricksWon: 0, handPoints: 0 },
    { id: 'p2', name: 'Davy Jones', isBot: true, score: 0, hand: [], tricksWon: 0, handPoints: 0 },
    { id: 'p3', name: 'Barbossa', isBot: true, score: 0, hand: [], tricksWon: 0, handPoints: 0 },
    { id: 'p4', name: 'Will Turner', isBot: true, score: 0, hand: [], tricksWon: 0, handPoints: 0 },
    { id: 'p5', name: 'Cotton', isBot: true, score: 0, hand: [], tricksWon: 0, handPoints: 0 },
  ];
}

test('BRISCOLA_QUICK_REACTIONS contains dedicated Briscola phrases and lookup works cleanly', () => {
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Carico!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Chiamo!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Fallo cascà!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Serpiente!'));
  assert.equal(getBriscolaReactionByText('Carico!').emoji, '💰');
  assert.equal(getBriscolaReactionByText('Chiamo!').emoji, '📢');
  assert.equal(getBriscolaReactionByText('Fallo cascà!').emoji, '💥');
  assert.equal(getBriscolaReactionByText('Serpiente!').emoji, '🐍');
});

test('trick reactions trigger on trump cut over carico, double carico, mystery partner banter, and respect 3/hand quota + Cotton chatter rate', () => {
  const players = makeBotPlayers();

  // 1) Trump cut over carico (>= 14 pts) -> winner bot celebrates!
  const cutDecision = evaluateBriscolaBotTrickReaction({
    completedTrick: [
      { playerId: 'p1', card: c('coppe', 1) }, // 11 pt
      { playerId: 'p2', card: c('bastoni', 2) }, // trump cut!
      { playerId: 'p3', card: c('coppe', 10) }, // 4 pt
      { playerId: 'p4', card: c('spade', 2) },
      { playerId: 'p5', card: c('denari', 2) },
    ],
    trickWinnerId: 'p2',
    briscolaSuit: 'bastoni',
    trickIndex: 2,
    partnerRevealed: false,
    players,
    rng: () => 0.1,
  });
  assert.ok(cutDecision);
  assert.equal(cutDecision.botId, 'p2');
  assert.equal(cutDecision.reason, 'trump_cut_carico_winner');

  // 2) Respects 3-phrases-per-hand quota: exhausted bots cannot speak
  const exhausted = evaluateBriscolaBotTrickReaction({
    completedTrick: [
      { playerId: 'p1', card: c('coppe', 1) },
      { playerId: 'p2', card: c('bastoni', 2) },
      { playerId: 'p3', card: c('coppe', 3) },
      { playerId: 'p4', card: c('spade', 2) },
      { playerId: 'p5', card: c('denari', 2) },
    ],
    trickWinnerId: 'p2',
    briscolaSuit: 'bastoni',
    trickIndex: 2,
    partnerRevealed: false,
    players,
    reactionCountsThisRound: {
      p2: MAX_REACTIONS_PER_ROUND,
      p3: MAX_REACTIONS_PER_ROUND,
      p4: MAX_REACTIONS_PER_ROUND,
      p5: MAX_REACTIONS_PER_ROUND,
    },
    rng: () => 0.1,
  });
  assert.equal(exhausted, null);

  // 3) Mystery partner banter when unrevealed mid-hand on quiet trick
  const banter = evaluateBriscolaBotTrickReaction({
    completedTrick: [
      { playerId: 'p1', card: c('coppe', 2) },
      { playerId: 'p2', card: c('coppe', 4) },
      { playerId: 'p3', card: c('coppe', 5) },
      { playerId: 'p4', card: c('coppe', 6) },
      { playerId: 'p5', card: c('coppe', 7) },
    ],
    trickWinnerId: 'p5',
    briscolaSuit: 'bastoni',
    trickIndex: 3,
    partnerRevealed: false,
    players,
    rng: () => 0.1,
  });
  assert.ok(banter);
  assert.equal(banter.reason, 'mystery_partner_banter');
  assert.equal(banter.reaction.text, 'Fallo cascà!');

  // 4) Cotton (opportunista, chatterRate 0.2) stays silent when rng >= 0.2 and botPersonalities is true
  const onlyCotton = [players[0], players[4]];
  const cottonSilent = evaluateBriscolaBotTrickReaction({
    completedTrick: [
      { playerId: 'p1', card: c('coppe', 1) },
      { playerId: 'p5', card: c('bastoni', 2) },
      { playerId: 'p1', card: c('coppe', 3) },
    ],
    trickWinnerId: 'p5',
    briscolaSuit: 'bastoni',
    trickIndex: 2,
    partnerRevealed: false,
    players: onlyCotton,
    botPersonalities: true,
    rng: () => 0.35,
  });
  assert.equal(cottonSilent, null);
});

test('reveal, hand summary, impatient, and anytime Beers reactions work cleanly', () => {
  const players = makeBotPlayers();

  const revPartner = evaluateBriscolaBotRevealReaction({
    revealerId: 'p2',
    isSoloCall: false,
    players,
    rng: () => 0.1,
  });
  assert.ok(revPartner);
  assert.notEqual(revPartner.botId, 'p2');
  assert.equal(revPartner.reason, 'partner_revealed');

  const revSolo = evaluateBriscolaBotRevealReaction({
    revealerId: 'p1',
    isSoloCall: true,
    players,
    rng: () => 0.1,
  });
  assert.ok(revSolo);
  assert.equal(revSolo.reason, 'solo_revealed');

  const summarySoloWin: BriscolaHandHistoryEntry = {
    handNumber: 1,
    callerId: 'p2',
    partnerId: null,
    isSoloCall: true,
    auctionBid: 95,
    calledCard: c('bastoni', 1),
    briscolaSuit: 'bastoni',
    partnerRevealedBy: 'card_played',
    partnerRevealedTrickIndex: 6,
    callerTeamPoints: 102,
    defenderTeamPoints: 18,
    callerTeamWon: true,
    results: [],
  };
  const sumDec = evaluateBriscolaBotHandSummaryReaction({
    handEntry: summarySoloWin,
    players,
    rng: () => 0.1,
  });
  assert.ok(sumDec);
  assert.equal(sumDec.botId, 'p2');
  assert.equal(sumDec.reason, 'solo_win');

  const impatient = chooseBriscolaImpatientBotReaction({
    players,
    activePlayerId: 'p1',
    rng: () => 0.1,
  });
  assert.ok(impatient);
  assert.notEqual(impatient.botId, 'p1');
  assert.ok(impatient.reaction.text === 'JAMOOOO' || impatient.reaction.text === 'Lo zì...');

  const beers = chooseBriscolaAnytimeBeersBotReaction({
    players,
    roundIndex: 2,
    lastManualRoundByBot: { p2: 2, p3: 1 },
    rng: () => 0.1,
  });
  assert.ok(beers);
  assert.equal(beers.reaction.text, 'Beers?');
  assert.notEqual(beers.botId, 'p2');
  assert.notEqual(beers.botId, 'p3');
});
