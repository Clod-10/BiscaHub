import test from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import { BRISCOLA_QUICK_REACTIONS, MAX_REACTIONS_PER_ROUND } from '../../utils/handHelpers';
import {
  BRISCOLA_CARICO_VICTIM_PHRASES,
  BRISCOLA_TRUMP_CUT_WINNER_PHRASES,
  chooseBriscolaAnytimeBeersBotReaction,
  chooseBriscolaImpatientBotReaction,
  evaluateBriscolaBotHandSummaryReaction,
  evaluateBriscolaBotPlayReaction,
  evaluateBriscolaBotPrePlayReaction,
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
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Carica!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Liscia!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Chiamo!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Fallo cascà!'));
  assert.ok(BRISCOLA_QUICK_REACTIONS.some((r) => r.text === 'Serpiente!'));
  assert.equal(getBriscolaReactionByText('Carica!').emoji, '💰');
  assert.equal(getBriscolaReactionByText('Liscia!').emoji, '🪶');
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
  assert.ok(
    (BRISCOLA_TRUMP_CUT_WINNER_PHRASES as readonly string[]).includes(cutDecision.reaction.text)
  );

  // Victim reaction uses shared Bisca victim pool ('Lo zì...' / 'Serpiente!')
  const victimDecision = evaluateBriscolaBotTrickReaction({
    completedTrick: [
      { playerId: 'p2', card: c('coppe', 1) },
      { playerId: 'p1', card: c('bastoni', 2) },
      { playerId: 'p3', card: c('coppe', 10) },
    ],
    trickWinnerId: 'p1',
    briscolaSuit: 'bastoni',
    trickIndex: 2,
    partnerRevealed: false,
    players,
    rng: () => 0.1,
  });
  assert.ok(victimDecision);
  assert.equal(victimDecision.reason, 'trump_cut_carico_victim');
  assert.ok(
    (BRISCOLA_CARICO_VICTIM_PHRASES as readonly string[]).includes(victimDecision.reaction.text)
  );

  // 2) Respects 2-phrases-per-trick quota: exhausted bots cannot speak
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
      p2: 2,
      p3: 2,
      p4: 2,
      p5: 2,
    },
    rng: () => 0.1,
  });
  assert.equal(exhausted, null);

  // 3) Quiet trick pre-reveal no longer fires Fallo cascà! AFTER the trick completes
  const noPostTrickBanter = evaluateBriscolaBotTrickReaction({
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
    callerId: 'p2',
    partnerId: 'p3',
    allowRandomBeers: false,
    players,
    rng: () => 0.1,
  });
  assert.equal(noPostTrickBanter, null);

  // 4) Post-reveal: partner feeding carico to caller must NOT shout Serpiente! at own caller
  const humanDefendersOnly = players.map((p) =>
    p.id === 'p4' || p.id === 'p5' ? { ...p, isBot: false } : p
  );
  const noTeammateVictim = evaluateBriscolaBotTrickReaction({
    completedTrick: [
      { playerId: 'p3', card: c('coppe', 1) }, // partner feeds 11 pt to caller p2
      { playerId: 'p2', card: c('bastoni', 5) }, // caller cuts
      { playerId: 'p1', card: c('coppe', 4) },
      { playerId: 'p4', card: c('spade', 2) },
      { playerId: 'p5', card: c('denari', 2) },
    ],
    trickWinnerId: 'p2',
    briscolaSuit: 'bastoni',
    trickIndex: 4,
    partnerRevealed: true,
    callerId: 'p2',
    partnerId: 'p3',
    allowRandomBeers: false,
    players: humanDefendersOnly.map((p) => (p.id === 'p2' ? { ...p, isBot: false } : p)),
    rng: () => 0.1,
  });
  assert.equal(noTeammateVictim, null);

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
    revealerId: 'p3',
    isSoloCall: false,
    callerId: 'p2',
    players,
    rng: () => 0.1,
  });
  assert.ok(revPartner);
  assert.notEqual(revPartner.botId, 'p3');
  assert.notEqual(revPartner.botId, 'p2'); // caller never laments their own partner revealing!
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

test('contextual mid-trick bot reactions: Chiamo!, Carica!, and Fallo cascà!', () => {
  const players = makeBotPlayers();

  // 1) Caller (p2) plays a trump pre-reveal -> Chiamo!
  const chiamo = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p2', card: c('bastoni', 5) }],
    playedInRound: [c('bastoni', 5)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 2,
    players,
    rng: () => 0.1,
  });
  assert.ok(chiamo);
  assert.equal(chiamo.botId, 'p2');
  assert.equal(chiamo.reason, 'caller_calls_partner');
  assert.equal(chiamo.reaction.text, 'Chiamo!');

  // Never emits Chiamo! if solo call
  const noSoloChiamo = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p2', card: c('bastoni', 5) }],
    playedInRound: [c('bastoni', 5)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: null,
    isSoloCall: true,
    partnerRevealed: false,
    trickIndex: 2,
    players,
    rng: () => 0.1,
  });
  assert.equal(noSoloChiamo, null);

  // 2) Commanding trump Ace asks teammate behind -> Carica!
  const carico = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p4', card: c('bastoni', 1) }],
    playedInRound: [c('bastoni', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 1,
    players,
    rng: () => 0.1,
  });
  assert.ok(carico);
  assert.equal(carico.botId, 'p4');
  assert.equal(carico.reason, 'ask_teammate_carico');
  assert.equal(carico.reaction.text, 'Carica!');

  // 3) Defender puts a carico pre-reveal -> Fallo cascà!
  const falloCasca = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p4', card: c('coppe', 1) }],
    playedInRound: [c('coppe', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    rng: () => 0.9,
  });
  assert.equal(falloCasca, null);
  const falloCascaPicked = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p4', card: c('coppe', 1) }],
    playedInRound: [c('coppe', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    rng: () => 0.1,
  });
  assert.ok(falloCascaPicked);
  assert.equal(falloCascaPicked.botId, 'p4');
  assert.equal(falloCascaPicked.reason, 'pressure_secret_partner');
  assert.equal(falloCascaPicked.reaction.text, 'Fallo cascà!');

  // Secret partner (p3) can rarely bluff Fallo cascà! pre-reveal on a real carico (low rng passes 0.12)
  const partnerBluffFallo = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p3', card: c('coppe', 1) }],
    playedInRound: [c('coppe', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    rng: () => 0.08,
  });
  assert.ok(partnerBluffFallo);
  assert.equal(partnerBluffFallo.botId, 'p3');
  assert.equal(partnerBluffFallo.reason, 'pressure_secret_partner');
  assert.equal(partnerBluffFallo.reaction.text, 'Fallo cascà!');

  // Secret partner stays quiet when rng is above bluff threshold (0.12)
  const partnerNoBluff = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p3', card: c('coppe', 1) }],
    playedInRound: [c('coppe', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    rng: () => 0.25,
  });
  assert.equal(partnerNoBluff, null);

  // 4) Chiamo! does NOT fire POST-reveal (partner is already known!)
  const noChiamoPostReveal = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p2', card: c('bastoni', 5) }],
    playedInRound: [c('bastoni', 5)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 2,
    players,
    rng: () => 0.1,
  });
  assert.equal(noChiamoPostReveal, null);

  // Once calledCard is already played, Chiamo! must NOT fire
  const noChiamoAfterCardPlayed = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p2', card: c('bastoni', 5) }],
    playedInRound: [c('bastoni', 5), c('bastoni', 2)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 3,
    players,
    rng: () => 0.1,
  });
  assert.equal(noChiamoAfterCardPlayed, null);

  // 5) Carica! can come from a WAITING bot (p4) holding Asso di briscola when a teammate plays before it
  const waitingPlayers = players.map((p) =>
    p.id === 'p4' ? { ...p, hand: [c('bastoni', 1)] } : p
  );
  const waitingCarico = evaluateBriscolaBotPlayReaction({
    tableTrick: [{ playerId: 'p1', card: c('coppe', 2) }],
    playedInRound: [c('coppe', 2)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 1,
    players: waitingPlayers,
    rng: () => 0.1,
  });
  assert.ok(waitingCarico);
  assert.equal(waitingCarico.botId, 'p4');
  assert.equal(waitingCarico.reason, 'ask_teammate_carico');
  assert.equal(waitingCarico.reaction.text, 'Carica!');
});

test('pre-play bot reactions fire BEFORE the card drops with strict role/timing calibration', () => {
  const players = makeBotPlayers();

  // 1) Acting caller bot about to play winning trump PRE-reveal before calledCard -> Chiamo!
  const preChiamo = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [],
    playedInRound: [],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 2,
    players,
    actorId: 'p2',
    plannedCard: c('bastoni', 5),
    rng: () => 0.1,
  });
  assert.ok(preChiamo);
  assert.equal(preChiamo.botId, 'p2');
  assert.equal(preChiamo.reaction.text, 'Chiamo!');

  // 1b) Chiamo! does NOT fire POST-reveal or on a non-trump card
  const preNoChiamoPostReveal = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [],
    playedInRound: [],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 2,
    players,
    actorId: 'p2',
    plannedCard: c('bastoni', 5),
    rng: () => 0.1,
  });
  assert.equal(preNoChiamoPostReveal, null);

  const preNoChiamoNonTrump = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [],
    playedInRound: [],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 2,
    players,
    actorId: 'p2',
    plannedCard: c('coppe', 4),
    rng: () => 0.1,
  });
  assert.equal(preNoChiamoNonTrump, null);

  // 1c) Pre-reveal waiting caller holding Asso di briscola must NEVER yell Carica! to a stranger defender
  const waitingCallerPlayers = players.map((p) =>
    p.id === 'p2' ? { ...p, hand: [c('bastoni', 1)] } : p
  );
  const preNoWaitingCallerCarica = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [],
    playedInRound: [],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players: waitingCallerPlayers,
    actorId: 'p1',
    plannedCard: null,
    rng: () => 0.1,
  });
  assert.equal(preNoWaitingCallerCarica, null);

  // 2) Acting bot about to play commanding trump Ace -> Carica!
  const preCarica = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [],
    playedInRound: [],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 1,
    players,
    actorId: 'p4',
    plannedCard: c('bastoni', 1),
    rng: () => 0.1,
  });
  assert.ok(preCarica);
  assert.equal(preCarica.botId, 'p4');
  assert.equal(preCarica.reaction.text, 'Carica!');

  // 3) Waiting bot holding Asso di briscola tells acting teammate (even human p1) -> Carica!
  const waitingPlayers = players.map((p) =>
    p.id === 'p4' ? { ...p, hand: [c('bastoni', 1)] } : p
  );
  const preWaitingCarica = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [],
    playedInRound: [],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: true,
    trickIndex: 1,
    players: waitingPlayers,
    actorId: 'p1',
    plannedCard: null,
    rng: () => 0.1,
  });
  assert.ok(preWaitingCarica);
  assert.equal(preWaitingCarica.botId, 'p4');
  assert.equal(preWaitingCarica.reaction.text, 'Carica!');

  // 4) Pre-reveal defender about to drop a carico onto an off-suit lead -> Fallo cascà!
  const preFallo = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [{ playerId: 'p5', card: c('spade', 2) }],
    playedInRound: [c('spade', 2)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    actorId: 'p4',
    plannedCard: c('coppe', 1),
    rng: () => 0.1,
  });
  assert.ok(preFallo);
  assert.equal(preFallo.botId, 'p4');
  assert.equal(preFallo.reaction.text, 'Fallo cascà!');

  // 5) Last seat never fires acting-bot phrases (`remainingAfterActorIds.length === 0`)
  const lastSeatNone = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [
      { playerId: 'p1', card: c('coppe', 2) },
      { playerId: 'p3', card: c('coppe', 4) },
      { playerId: 'p4', card: c('coppe', 5) },
      { playerId: 'p5', card: c('coppe', 6) },
    ],
    playedInRound: [c('coppe', 2), c('coppe', 4), c('coppe', 5), c('coppe', 6)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    actorId: 'p2',
    plannedCard: c('bastoni', 1),
    rng: () => 0.1,
  });
  assert.equal(lastSeatNone, null);
});

test('Liscia! pre-play bot reaction fires against known strong enemy tricks with strict anti-cheat', () => {
  const players = makeBotPlayers();

  // 1) Acting defender (p4) discarding 0-pt card into caller (p2) winning with trump Ace -> Liscia!
  const actingLiscia = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [{ playerId: 'p2', card: c('bastoni', 1) }],
    playedInRound: [c('bastoni', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    actorId: 'p4',
    plannedCard: c('coppe', 2),
    rng: () => 0.1,
  });
  assert.ok(actingLiscia);
  assert.equal(actingLiscia.botId, 'p4');
  assert.equal(actingLiscia.reason, 'ask_teammate_liscio');
  assert.equal(actingLiscia.reaction.text, 'Liscia!');
  assert.equal(actingLiscia.reaction.emoji, '🪶');

  // 2) Waiting defender (p5, immediately last seat behind 4th-seat human p1) tells teammate to play low vs caller trump Ace
  const weakWaitingPlayers = players.map((p) =>
    p.id === 'p5' ? { ...p, hand: [c('coppe', 4), c('spade', 5)] } : p
  );
  const waitingLiscia = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [
      { playerId: 'p2', card: c('bastoni', 1) },
      { playerId: 'p3', card: c('coppe', 6) },
      { playerId: 'p4', card: c('spade', 2) },
    ],
    playedInRound: [c('bastoni', 1), c('coppe', 6), c('spade', 2)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players: weakWaitingPlayers,
    actorId: 'p1',
    plannedCard: null,
    rng: () => 0.1,
  });
  assert.ok(waitingLiscia);
  assert.equal(waitingLiscia.botId, 'p5');
  assert.equal(waitingLiscia.reason, 'ask_teammate_liscio');
  assert.equal(waitingLiscia.reaction.text, 'Liscia!');

  // 3) Anti-cheat: pre-reveal non-solo caller (p2) NEVER emits Liscia! (doesn't know who enemy is)
  //    When secret partner (p3) is human (won't speak as bot), nobody can tell p2 to liscia vs p4's trump Ace.
  const humanPartnerPlayers = players.map((p) =>
    p.id === 'p3' ? { ...p, isBot: false } : p
  );
  const callerNoLeak = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [{ playerId: 'p4', card: c('bastoni', 1) }],
    playedInRound: [c('bastoni', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players: humanPartnerPlayers,
    actorId: 'p2',
    plannedCard: c('coppe', 2),
    rng: () => 0.1,
  });
  assert.notEqual(callerNoLeak?.reason, 'ask_teammate_liscio');

  // When secret partner (p3) IS a bot, p3 legitimately knows p4 is an enemy and can tell caller (p2) Liscia!
  const partnerTellsCaller = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [{ playerId: 'p4', card: c('bastoni', 1) }],
    playedInRound: [c('bastoni', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: 'p3',
    isSoloCall: false,
    partnerRevealed: false,
    trickIndex: 1,
    players,
    actorId: 'p2',
    plannedCard: c('coppe', 2),
    rng: () => 0.1,
  });
  assert.ok(partnerTellsCaller);
  assert.equal(partnerTellsCaller.botId, 'p3');
  assert.equal(partnerTellsCaller.reason, 'ask_teammate_liscio');
  assert.equal(partnerTellsCaller.reaction.text, 'Liscia!');

  // 4) Solo caller (1vs4) NEVER emits Liscia! (has no teammates)
  const soloNoLiscia = evaluateBriscolaBotPrePlayReaction({
    tableTrick: [{ playerId: 'p4', card: c('bastoni', 1) }],
    playedInRound: [c('bastoni', 1)],
    briscolaSuit: 'bastoni',
    calledCard: c('bastoni', 2),
    callerId: 'p2',
    partnerId: null,
    isSoloCall: true,
    partnerRevealed: true,
    trickIndex: 1,
    players,
    actorId: 'p2',
    plannedCard: c('coppe', 2),
    rng: () => 0.1,
  });
  assert.equal(soloNoLiscia, null);
});
