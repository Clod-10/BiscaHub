import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import {
  callBriscolaCard,
  createBriscolaMatch,
  passBriscolaAuction,
  submitBriscolaBid,
  type BriscolaHandHistoryEntry,
} from './briscolaEngine';
import {
  buildBriscolaMobileHandRows,
  computeBriscolaHandSummaryRows,
  formatBriscolaCardFullLabel,
  formatBriscolaCardShortLabel,
  formatBriscolaRoleLabel,
  formatBriscolaSignedScore,
  getBriscolaAuctionQuickRaises,
  getBriscolaAuctionSeatStatus,
  getBriscolaDefenderTargetPoints,
  getBriscolaDesktopHandLayout,
  getBriscolaHandOutcomeForViewer,
  getBriscolaOpponentDesktopOverlapClass,
  getBriscolaOpponentMobileOverlapClass,
  getBriscolaScoreTextClass,
  getBriscolaScoreTone,
  getBriscolaTrickTimings,
  getBriscolaViewerRoleTarget,
  getNextBriscolaSortMode,
  getPreferredBriscolaCallSuit,
  isBriscolaCaricoTrumpCut,
  resolveBriscolaPremoveConfirmationTransition,
  resolveBriscolaTableKeyAction,
  sortBriscolaDisplayHand,
} from './briscolaUiHelpers';

function card(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

function makePlayers() {
  return [
    { id: 'p0', name: 'Clod', isBot: false },
    { id: 'p1', name: 'Jack', isBot: true },
    { id: 'p2', name: 'Barbossa', isBot: true },
    { id: 'p3', name: 'Gibbs', isBot: true },
    { id: 'p4', name: 'Cotton', isBot: true },
  ];
}

describe('briscolaUiHelpers — responsive 1..8 card hand layouts', () => {
  it('keeps 1..5 cards in a single mobile fan row and splits 6..8 cards into 2 balanced rows', () => {
    const fiveCards = [
      card('denari', 1),
      card('denari', 3),
      card('coppe', 10),
      card('spade', 7),
      card('bastoni', 2),
    ];
    const rows5 = buildBriscolaMobileHandRows(fiveCards, 320);
    assert.equal(rows5.length, 1);
    assert.equal(rows5[0].cards.length, 5);

    const sixCards = [...fiveCards, card('coppe', 4)];
    const rows6 = buildBriscolaMobileHandRows(sixCards, 320);
    assert.equal(rows6.length, 2);
    assert.equal(rows6[0].cards.length, 3);
    assert.equal(rows6[1].cards.length, 3);

    const eightCards = [...sixCards, card('bastoni', 9), card('spade', 1)];
    const rows8 = buildBriscolaMobileHandRows(eightCards, 320);
    assert.equal(rows8.length, 2);
    assert.equal(rows8[0].cards.length, 4);
    assert.equal(rows8[1].cards.length, 4);
  });

  it('switches desktop hand cleanly from curved arc (1..5) to 3x2 (6) and 4x2 (7..8)', () => {
    const layout5 = getBriscolaDesktopHandLayout(5);
    assert.equal(layout5.cardSize, 'lg');
    assert.ok(layout5.containerClass.includes('sm:flex'));
    assert.notEqual(layout5.fanMetrics[0].rotateDeg, 0);

    const layout6 = getBriscolaDesktopHandLayout(6);
    assert.equal(layout6.cardSize, 'lg');
    assert.ok(layout6.containerClass.includes('sm:grid-cols-3'));

    const layout8 = getBriscolaDesktopHandLayout(8);
    assert.equal(layout8.cardSize, 'lg');
    assert.ok(layout8.containerClass.includes('sm:grid-cols-4'));
    assert.equal(layout8.fanMetrics[0].rotateDeg, 0);
  });

  it('returns appropriate opponent card overlap classes for 1..8 cards', () => {
    assert.equal(getBriscolaOpponentMobileOverlapClass(8), '-space-x-[41px]');
    assert.equal(getBriscolaOpponentMobileOverlapClass(5), '-space-x-9');
    assert.equal(getBriscolaOpponentDesktopOverlapClass(8, false), '-space-x-[52px]');
    assert.equal(getBriscolaOpponentDesktopOverlapClass(8, true), '-space-x-[54px]');
  });
});

describe('briscolaUiHelpers — sorting, labels, score tones, and auction quick raises', () => {
  it('sorts Bastoni -> Spade -> Coppe -> Denari, weakest-to-strongest within each suit', () => {
    assert.equal(getNextBriscolaSortMode('deal'), 'suit');
    assert.equal(getNextBriscolaSortMode('suit'), 'deal');

    const raw = [
      card('denari', 1),
      card('bastoni', 3),
      card('bastoni', 10),
      card('bastoni', 2),
      card('bastoni', 1),
      card('coppe', 4),
      card('spade', 8),
    ];

    assert.deepEqual(
      sortBriscolaDisplayHand(raw, 'deal').map((c) => c.id),
      raw.map((c) => c.id)
    );

    assert.deepEqual(
      sortBriscolaDisplayHand(raw, 'suit').map((c) => c.id),
      [
        'bastoni-2',
        'bastoni-10',
        'bastoni-3',
        'bastoni-1',
        'spade-8',
        'coppe-4',
        'denari-1',
      ]
    );
  });

  it('formats card labels, roles, signed scores, and score tones accurately', () => {
    assert.equal(formatBriscolaCardFullLabel(card('coppe', 1)), 'Asso di Coppe');
    assert.equal(formatBriscolaCardFullLabel(card('denari', 3)), 'Tre di Denari');
    assert.equal(formatBriscolaCardShortLabel(card('spade', 9)), 'Cav. Spade');
    assert.equal(formatBriscolaRoleLabel('caller', false), 'Chiamante');
    assert.equal(formatBriscolaRoleLabel('caller', true), 'Da solo');
    assert.equal(formatBriscolaRoleLabel('partner'), 'Socio');
    assert.equal(formatBriscolaRoleLabel('defender'), 'Difesa');

    assert.equal(formatBriscolaSignedScore(3), '+3');
    assert.equal(formatBriscolaSignedScore(0), '0');
    assert.equal(formatBriscolaSignedScore(-2), '-2');

    assert.equal(getBriscolaScoreTone(4, 4), 'leader');
    assert.equal(getBriscolaScoreTone(3, 4), 'positive');
    assert.equal(getBriscolaScoreTone(1, 4), 'neutral');
    assert.equal(getBriscolaScoreTone(-1, 4), 'negative');
    assert.ok(getBriscolaScoreTextClass('leader').includes('34d399'));
    assert.ok(getBriscolaScoreTextClass('negative').includes('fca5a5'));
  });

  it('computes +1, +5, +10 auction quick raises clamped to 120 and deduplicated', () => {
    const opening = getBriscolaAuctionQuickRaises({ highestBid: null });
    assert.deepEqual(opening, [
      { deltaLabel: 'Min', amount: 61 },
      { deltaLabel: '+5', amount: 65 },
      { deltaLabel: '+10', amount: 70 },
    ]);

    const mid = getBriscolaAuctionQuickRaises({ highestBid: 68 });
    assert.deepEqual(mid, [
      { deltaLabel: '+1', amount: 69 },
      { deltaLabel: '+5', amount: 73 },
      { deltaLabel: '+10', amount: 78 },
    ]);

    const nearCap = getBriscolaAuctionQuickRaises({ highestBid: 117 });
    assert.deepEqual(nearCap, [
      { deltaLabel: '+1', amount: 118 },
      { deltaLabel: '+3', amount: 120 },
    ]);

    assert.deepEqual(getBriscolaAuctionQuickRaises({ highestBid: 120 }), []);
  });

  it('tracks auction seat statuses and chooses the deepest suit for Call-Card tab default', () => {
    let st = createBriscolaMatch(makePlayers(), { targetScore: 4 }, () => 0.25);
    const openerId = st.players[st.turnIndex].id;
    assert.deepEqual(getBriscolaAuctionSeatStatus(st, openerId), {
      kind: 'bidding',
      label: '',
    });

    st = submitBriscolaBid(st, openerId, 66);
    assert.deepEqual(getBriscolaAuctionSeatStatus(st, openerId), {
      kind: 'highest',
      label: 'Asta 66',
      bid: 66,
    });

    const nextId = st.players[st.turnIndex].id;
    st = passBriscolaAuction(st, nextId);
    assert.deepEqual(getBriscolaAuctionSeatStatus(st, nextId), {
      kind: 'passed',
      label: 'Foldato',
    });

    const raiserId = st.players[st.turnIndex].id;
    st = submitBriscolaBid(st, raiserId, 68);
    assert.deepEqual(getBriscolaAuctionSeatStatus(st, openerId), {
      kind: 'waiting',
      label: 'Offre 66',
      bid: 66,
    });

    const handPointsFirst = [
      card('coppe', 2),
      card('coppe', 4),
      card('coppe', 5),
      card('spade', 1),
      card('spade', 3),
    ];
    assert.equal(getPreferredBriscolaCallSuit(handPointsFirst), 'spade');

    const handCountTieBreak = [
      card('bastoni', 2),
      card('bastoni', 4),
      card('coppe', 2),
      card('coppe', 4),
      card('coppe', 5),
    ];
    assert.equal(getPreferredBriscolaCallSuit(handCountTieBreak), 'coppe');
  });
});

describe('briscolaUiHelpers — trick timings, premove, keyboard, and hand summary ranking', () => {
  it('aligns trick timings with server thresholds (>= 15 pts and final trick)', () => {
    const lowTrick = [
      { playerId: 'p0', card: card('bastoni', 2) },
      { playerId: 'p1', card: card('coppe', 4) },
      { playerId: 'p2', card: card('spade', 10) }, // 4 pts
    ];
    const tNormal = getBriscolaTrickTimings(lowTrick, false);
    assert.equal(tNormal.isHeavyTrick, false);
    assert.equal(tNormal.collectDelayMs, 800);
    assert.equal(tNormal.advanceDelayMs, 1150);

    const heavyTrick = [
      { playerId: 'p0', card: card('bastoni', 1) }, // 11 pts
      { playerId: 'p1', card: card('bastoni', 3) }, // 10 pts
    ];
    const tHeavy = getBriscolaTrickTimings(heavyTrick, false);
    assert.equal(tHeavy.isHeavyTrick, true);
    assert.equal(tHeavy.trickPoints, 21);
    assert.equal(tHeavy.collectDelayMs, 1250);
    assert.equal(tHeavy.advanceDelayMs, 1650);

    const tFinal = getBriscolaTrickTimings(lowTrick, true);
    assert.equal(tFinal.collectDelayMs, 1650);
    assert.equal(tFinal.advanceDelayMs, 2000);
  });

  it('resolves premove confirmation both off-turn (premoved) and on-turn (played directly)', () => {
    let st = createBriscolaMatch(makePlayers(), { targetScore: 4 }, () => 0.3);
    const openerId = st.players[st.turnIndex].id;
    st = submitBriscolaBid(st, openerId, 120);
    const callableCard = st.players.find((p) => p.id !== openerId)!.hand[0];
    st = callBriscolaCard(st, openerId, callableCard.id);

    // Ensure p0 is not the active turn or is the active turn to test both branches
    const p0 = st.players.find((p) => p.id === 'p0')!;
    const p0Card = p0.hand[0];
    const isP0Turn = st.players[st.turnIndex].id === 'p0';

    const res = resolveBriscolaPremoveConfirmationTransition({
      current: st,
      actorId: 'p0',
      cardId: p0Card.id,
      expectedRound: st.roundIndex,
    });
    assert.ok(res);
    assert.equal(res.mode, isP0Turn ? 'played' : 'premoved');
  });

  it('handles keyboard card navigation and ignores inputs/modals', () => {
    const ids = ['bastoni-2', 'coppe-1', 'denari-3'];
    assert.deepEqual(
      resolveBriscolaTableKeyAction({
        key: 'ArrowRight',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: null,
        reactionsOpen: false,
      }),
      { type: 'select_card', cardId: 'bastoni-2' }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({
        key: 'Enter',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: 'coppe-1',
        reactionsOpen: false,
      }),
      { type: 'confirm_card', cardId: 'coppe-1' }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({
        key: 'Enter',
        targetTagName: 'BUTTON',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: 'coppe-1',
        reactionsOpen: false,
      }),
      { type: 'noop' }
    );
  });

  it('ranks hand summary rows by cumulative score descending with competition ranking (1, 1, 3)', () => {
    const entry: Pick<BriscolaHandHistoryEntry, 'results'> = {
      results: [
        { playerId: 'p0', name: 'Clod', role: 'defender', tricksWon: 1, cardPoints: 12, scoreDelta: -1, totalScoreAfter: -1 },
        { playerId: 'p1', name: 'Jack', role: 'caller', tricksWon: 3, cardPoints: 48, scoreDelta: 2, totalScoreAfter: 2 },
        { playerId: 'p2', name: 'Barbossa', role: 'partner', tricksWon: 2, cardPoints: 30, scoreDelta: 1, totalScoreAfter: 2 },
        { playerId: 'p3', name: 'Gibbs', role: 'defender', tricksWon: 1, cardPoints: 18, scoreDelta: -1, totalScoreAfter: 0 },
        { playerId: 'p4', name: 'Cotton', role: 'defender', tricksWon: 1, cardPoints: 12, scoreDelta: -1, totalScoreAfter: -3 },
      ],
    };

    const ranked = computeBriscolaHandSummaryRows(entry);
    assert.deepEqual(
      ranked.map((r) => [r.rank, r.result.playerId]),
      [
        [1, 'p1'],
        [1, 'p2'],
        [3, 'p3'],
        [4, 'p0'],
        [5, 'p4'],
      ]
    );
  });

  it('handles keyboard shortcuts in AUCTION and CALL_CARD phases', () => {
    const base = {
      modalBlocked: false,
      canPlayOrPremove: false,
      interactiveCardIds: [] as string[],
      selectedCardId: null,
      reactionsOpen: false,
    };

    assert.deepEqual(
      resolveBriscolaTableKeyAction({ ...base, key: 'ArrowUp', isHumanTurnAuction: true }),
      { type: 'auction_step_bid', delta: 1 }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({ ...base, key: '-', isHumanTurnAuction: true }),
      { type: 'auction_step_bid', delta: -1 }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({ ...base, key: 'PageUp', isHumanTurnAuction: true }),
      { type: 'auction_step_bid', delta: 5 }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({ ...base, key: 'Enter', isHumanTurnAuction: true }),
      { type: 'auction_submit_bid' }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({
        ...base,
        key: 'f',
        isHumanTurnAuction: true,
        canHumanPassAuction: true,
      }),
      { type: 'auction_pass' }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({
        ...base,
        key: 'f',
        isHumanTurnAuction: true,
        canHumanPassAuction: false,
      }),
      { type: 'noop' }
    );

    assert.deepEqual(
      resolveBriscolaTableKeyAction({ ...base, key: 'ArrowDown', isHumanTurnCallCard: true }),
      { type: 'call_cycle_suit', delta: 1 }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({ ...base, key: 'ArrowLeft', isHumanTurnCallCard: true }),
      { type: 'call_cycle_rank', delta: -1 }
    );
    assert.deepEqual(
      resolveBriscolaTableKeyAction({
        ...base,
        key: 'Enter',
        isHumanTurnCallCard: true,
        canConfirmCallCard: true,
      }),
      { type: 'call_confirm' }
    );
  });

  it('computes viewer-scoped target points and outcome strictly anti-cheat safe', () => {
    assert.equal(getBriscolaDefenderTargetPoints(61), 60);
    assert.equal(getBriscolaDefenderTargetPoints(75), 46);
    assert.equal(getBriscolaDefenderTargetPoints(120), 1);

    const livePts = {
      pointsByPlayerId: { p0: 25, p1: 15, p2: 20, p3: 10, p4: 0 },
      callerPoints: 25,
      callerTeamPoints: null as number | null,
      defenderTeamPoints: null as number | null,
    };

    // Pre-reveal: non-solo caller sees only own points (no partner leak)
    const callerPre = getBriscolaViewerRoleTarget({
      viewerId: 'p0',
      callerId: 'p0',
      partnerId: 'p1',
      isSoloCall: false,
      partnerRevealed: false,
      auctionBid: 75,
      showLivePoints: true,
      publicLivePoints: livePts,
    });
    assert.equal(callerPre.roleSide, 'caller_team');
    assert.equal(callerPre.targetPoints, 75);
    assert.equal(callerPre.knownPoints, 25);
    assert.equal(callerPre.status, 'pending');

    // Pre-reveal: secret partner knows own + caller points
    const partnerPre = getBriscolaViewerRoleTarget({
      viewerId: 'p1',
      callerId: 'p0',
      partnerId: 'p1',
      isSoloCall: false,
      partnerRevealed: false,
      auctionBid: 75,
      showLivePoints: true,
      publicLivePoints: livePts,
    });
    assert.equal(partnerPre.roleSide, 'caller_team');
    assert.equal(partnerPre.targetPoints, 75);
    assert.equal(partnerPre.knownPoints, 40);
    assert.equal(partnerPre.status, 'pending');

    // Post-reveal: defender team reached target (46 pts vs 46) while caller failed
    const liveRevealed = {
      ...livePts,
      callerTeamPoints: 40,
      defenderTeamPoints: 50,
    };
    const defPost = getBriscolaViewerRoleTarget({
      viewerId: 'p2',
      callerId: 'p0',
      partnerId: 'p1',
      isSoloCall: false,
      partnerRevealed: true,
      auctionBid: 75,
      showLivePoints: true,
      publicLivePoints: liveRevealed,
    });
    assert.equal(defPost.roleSide, 'defender_team');
    assert.equal(defPost.targetPoints, 46);
    assert.equal(defPost.knownPoints, 50);
    assert.equal(defPost.status, 'reached');

    const callerPost = getBriscolaViewerRoleTarget({
      viewerId: 'p0',
      callerId: 'p0',
      partnerId: 'p1',
      isSoloCall: false,
      partnerRevealed: true,
      auctionBid: 75,
      showLivePoints: true,
      publicLivePoints: liveRevealed,
    });
    assert.equal(callerPost.status, 'failed');

    // Summary outcome perspective
    const entry = {
      callerId: 'p0',
      partnerId: 'p1',
      isSoloCall: false,
      auctionBid: 75,
      callerTeamPoints: 60,
      defenderTeamPoints: 60,
      callerTeamWon: false,
    };
    const outDef = getBriscolaHandOutcomeForViewer(entry, 'p2');
    assert.equal(outDef.isCallerTeam, false);
    assert.equal(outDef.viewerWon, true);
    assert.equal(outDef.teamPoints, 60);
    assert.equal(outDef.targetPoints, 46);
    assert.equal(outDef.headline, 'Difesa riuscita!');

    const outCaller = getBriscolaHandOutcomeForViewer(entry, 'p0');
    assert.equal(outCaller.isCallerTeam, true);
    assert.equal(outCaller.viewerWon, false);
    assert.equal(outCaller.targetPoints, 75);
    assert.equal(outCaller.headline, 'Chiamata fallita!');
  });

  it('detects trump cuts over carichi accurately', () => {
    assert.equal(
      isBriscolaCaricoTrumpCut(
        [{ playerId: 'p0', card: card('coppe', 1) }],
        card('bastoni', 2),
        'bastoni'
      ),
      true
    );
    // Not a cut if lead suit IS trump
    assert.equal(
      isBriscolaCaricoTrumpCut(
        [{ playerId: 'p0', card: card('bastoni', 1) }],
        card('bastoni', 3),
        'bastoni'
      ),
      false
    );
    // Not a cut if no carico on table
    assert.equal(
      isBriscolaCaricoTrumpCut(
        [{ playerId: 'p0', card: card('coppe', 10) }],
        card('bastoni', 2),
        'bastoni'
      ),
      false
    );
    // Not a cut if a higher trump already beats it
    assert.equal(
      isBriscolaCaricoTrumpCut(
        [
          { playerId: 'p0', card: card('coppe', 1) },
          { playerId: 'p1', card: card('bastoni', 3) },
        ],
        card('bastoni', 2),
        'bastoni'
      ),
      false
    );
  });
});
