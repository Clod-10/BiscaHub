import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { CardInstance, EngineRank, EngineSuit } from '../bisca/biscaEngine';
import { createTressetteMatch, type TressetteHandHistoryEntry } from './tressetteEngine';
import {
  buildTressetteMobileHandRows,
  computeTressetteHandSummaryRows,
  formatTressetteSciacquoneCopy,
  getNextTressetteSortMode,
  getTressetteDesktopHandLayout,
  getTressetteOpponentDesktopOverlapClass,
  getTressetteOpponentMobileOverlapClass,
  getTressettePlayConstraintHint,
  getTressetteScoreTextClass,
  getTressetteScoreTone,
  getTressetteTrickTimings,
  resolveTressettePremoveConfirmationTransition,
  resolveTressetteTableKeyAction,
  sortTressetteDisplayHand,
} from './tressetteUiHelpers';

function card(suit: EngineSuit, rank: EngineRank): CardInstance {
  return { id: `${suit}-${rank}`, suit, rank };
}

describe('tressetteUiHelpers — responsive 1..10 card hand layouts', () => {
  it('keeps 1..5 cards in a single mobile fan row and splits 6..10 cards into 2 balanced rows', () => {
    const fiveCards: CardInstance[] = [
      card('denari', 3),
      card('denari', 2),
      card('denari', 1),
      card('coppe', 10),
      card('coppe', 7),
    ];
    const rows5 = buildTressetteMobileHandRows(fiveCards, 320);
    assert.equal(rows5.length, 1);
    assert.equal(rows5[0].cards.length, 5);
    assert.equal(rows5[0].metrics.items.length, 5);

    const sixCards = [...fiveCards, card('spade', 6)];
    const rows6 = buildTressetteMobileHandRows(sixCards, 320);
    assert.equal(rows6.length, 2);
    assert.equal(rows6[0].cards.length, 3);
    assert.equal(rows6[1].cards.length, 3);
    assert.equal(rows6[0].metrics.overlapPx, 0);

    const eightCards = [...sixCards, card('bastoni', 5), card('bastoni', 4)];
    const rows8 = buildTressetteMobileHandRows(eightCards, 320);
    assert.equal(rows8.length, 2);
    assert.equal(rows8[0].cards.length, 4);
    assert.equal(rows8[1].cards.length, 4);
    assert.ok(rows8[0].metrics.overlapPx <= 24);

    const nineCards = [...eightCards, card('spade', 3)];
    const rows9 = buildTressetteMobileHandRows(nineCards, 320);
    assert.equal(rows9.length, 2);
    assert.equal(rows9[0].cards.length, 5);
    assert.equal(rows9[1].cards.length, 4);

    const tenCards = [...nineCards, card('coppe', 2)];
    const rows10 = buildTressetteMobileHandRows(tenCards, 320);
    assert.equal(rows10.length, 2);
    assert.equal(rows10[0].cards.length, 5);
    assert.equal(rows10[1].cards.length, 5);
    assert.ok(rows10[0].metrics.overlapPx <= 48);
  });

  it('switches desktop hand cleanly from curved arc (1..5) to 3x2 (6), 4x2 (7..8), and compact 5x2 (9..10)', () => {
    const layout5 = getTressetteDesktopHandLayout(5);
    assert.equal(layout5.cardSize, 'lg');
    assert.ok(layout5.containerClass.includes('sm:flex'));
    assert.equal(layout5.fanMetrics.length, 5);
    assert.notEqual(layout5.fanMetrics[0].rotateDeg, 0);

    const layout6 = getTressetteDesktopHandLayout(6);
    assert.equal(layout6.cardSize, 'lg');
    assert.ok(layout6.containerClass.includes('sm:grid-cols-3'));

    const layout8 = getTressetteDesktopHandLayout(8);
    assert.equal(layout8.cardSize, 'lg');
    assert.ok(layout8.containerClass.includes('sm:grid-cols-4'));

    const layout10 = getTressetteDesktopHandLayout(10);
    assert.equal(layout10.cardSize, 'md');
    assert.ok(layout10.containerClass.includes('sm:grid-cols-5'));
    assert.equal(layout10.fanMetrics[0].rotateDeg, 0);
  });

  it('tightens opponent card stack overlap cleanly for 9-10 cards', () => {
    assert.equal(getTressetteOpponentMobileOverlapClass(10), '-space-x-[43px]');
    assert.equal(getTressetteOpponentMobileOverlapClass(5), '-space-x-9');
    assert.equal(getTressetteOpponentDesktopOverlapClass(10, false), '-space-x-[56px]');
    assert.equal(getTressetteOpponentDesktopOverlapClass(10, true), '-space-x-[58px]');
  });
});

describe('tressetteUiHelpers — sorting, hints, timings, and score tones', () => {
  it('cycles sort modes deal <-> suit like Bisca and sorts weakest-to-strongest within each suit', () => {
    assert.equal(getNextTressetteSortMode('deal'), 'suit');
    assert.equal(getNextTressetteSortMode('suit'), 'deal');

    const hand = [
      card('bastoni', 4),
      card('denari', 4),
      card('denari', 1),
      card('denari', 3),
      card('denari', 10),
    ];
    const bySuit = sortTressetteDisplayHand(hand, 'suit');
    assert.deepEqual(
      bySuit.map((c) => c.id),
      ['bastoni-4', 'denari-4', 'denari-10', 'denari-1', 'denari-3']
    );
    const byDeal = sortTressetteDisplayHand(hand, 'deal');
    assert.deepEqual(
      byDeal.map((c) => c.id),
      ['bastoni-4', 'denari-4', 'denari-1', 'denari-3', 'denari-10']
    );
  });

  it('shows Trick-1 Bastoni restriction hint and follow-suit hint accurately', () => {
    const hand = [card('bastoni', 1), card('denari', 4), card('coppe', 7)];

    const leadTrick1 = getTressettePlayConstraintHint({
      hand,
      tableTrick: [],
      trickIndex: 0,
    });
    assert.equal(leadTrick1?.kind, 'bastoni_blocked');
    assert.match(leadTrick1?.text ?? '', /uscire a Bastoni/i);

    const discardTrick1 = getTressettePlayConstraintHint({
      hand,
      tableTrick: [{ playerId: 'p1', card: card('spade', 5) }],
      trickIndex: 0,
    });
    assert.equal(discardTrick1?.kind, 'bastoni_blocked');
    assert.match(discardTrick1?.text ?? '', /scartare Bastoni/i);

    const followTrick2 = getTressettePlayConstraintHint({
      hand,
      tableTrick: [{ playerId: 'p1', card: card('denari', 7) }],
      trickIndex: 1,
    });
    assert.equal(followTrick2?.kind, 'follow_suit');
    assert.equal(followTrick2?.suit, 'denari');
    assert.match(followTrick2?.text ?? '', /Denari/);

    const voidTrick2 = getTressettePlayConstraintHint({
      hand,
      tableTrick: [{ playerId: 'p1', card: card('spade', 7) }],
      trickIndex: 1,
    });
    assert.equal(voidTrick2, null);
  });

  it('matches server trick-complete pause timings for normal, Asso di Bastoni, and final tricks', () => {
    const normal = getTressetteTrickTimings(
      [{ playerId: 'p1', card: card('denari', 7) }],
      false
    );
    assert.equal(normal.hasAssoDiBastoni, false);
    assert.equal(normal.collectDelayMs, 800);
    assert.equal(normal.advanceDelayMs, 1150);

    const asso = getTressetteTrickTimings(
      [{ playerId: 'p1', card: card('bastoni', 1) }],
      false
    );
    assert.equal(asso.hasAssoDiBastoni, true);
    assert.equal(asso.collectDelayMs, 1450);
    assert.equal(asso.advanceDelayMs, 1850);

    const finalTrick = getTressetteTrickTimings(
      [{ playerId: 'p1', card: card('coppe', 3) }],
      true
    );
    assert.equal(finalTrick.collectDelayMs, 4650);
    assert.equal(finalTrick.advanceDelayMs, 5000);
  });

  it('classifies cumulative score tones relative to targetScore', () => {
    assert.equal(getTressetteScoreTone(10, 71), 'safe');
    assert.equal(getTressetteScoreTone(35, 71), 'caution');
    assert.equal(getTressetteScoreTone(56, 71), 'warning');
    assert.equal(getTressetteScoreTone(71, 71), 'danger');
    assert.equal(getTressetteScoreTone(80, 71), 'danger');
  });
});

describe('tressetteUiHelpers — premove confirmation, keyboard, and ranked summary', () => {
  it('plays immediately on premove confirmation if turn arrived and card is legal, otherwise blocks illegal card', () => {
    const match = createTressetteMatch(
      [
        { id: 'p0', name: 'P0', isBot: false },
        { id: 'p1', name: 'P1', isBot: true },
        { id: 'p2', name: 'P2', isBot: true },
        { id: 'p3', name: 'P3', isBot: true },
      ],
      { targetScore: 71, turnTimerSeconds: 0, botDifficulty: 'intermedio' },
      Math.random,
      { randomizeSeating: false, randomizeDealer: false }
    );

    const myTurnState = {
      ...match,
      turnIndex: 0,
      trickIndex: 0,
      tableTrick: [],
      players: match.players.map((p, idx) =>
        idx === 0 ? { ...p, hand: [card('bastoni', 1), card('denari', 5)] } : p
      ),
    };

    // Trying to confirm Bastoni on Trick 1 when it's already my turn must return null (illegal!)
    const illegalRes = resolveTressettePremoveConfirmationTransition({
      current: myTurnState,
      actorId: 'p0',
      cardId: 'bastoni-1',
      expectedRound: 0,
    });
    assert.equal(illegalRes, null);

    // Legal non-Bastoni card plays immediately
    const legalRes = resolveTressettePremoveConfirmationTransition({
      current: myTurnState,
      actorId: 'p0',
      cardId: 'denari-5',
      expectedRound: 0,
    });
    assert.equal(legalRes?.mode, 'played');
    assert.equal(legalRes?.nextState.tableTrick[0].card.id, 'denari-5');

    // When it is NOT my turn, locks the premove cleanly
    const otherTurnState = { ...myTurnState, turnIndex: 1 };
    const premoveRes = resolveTressettePremoveConfirmationTransition({
      current: otherTurnState,
      actorId: 'p0',
      cardId: 'denari-5',
      expectedRound: 0,
    });
    assert.equal(premoveRes?.mode, 'premoved');
    assert.equal(premoveRes?.nextState.premoves[0].cardId, 'denari-5');
  });

  it('handles keyboard arrow selection, Enter confirm, Escape deselect, and blocks inside inputs/modals', () => {
    const ids = ['denari-4', 'denari-7', 'coppe-3'];

    assert.deepEqual(
      resolveTressetteTableKeyAction({
        key: 'ArrowRight',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: null,
        reactionsOpen: false,
      }),
      { type: 'select_card', cardId: 'denari-4' }
    );

    assert.deepEqual(
      resolveTressetteTableKeyAction({
        key: 'ArrowLeft',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: 'denari-4',
        reactionsOpen: false,
      }),
      { type: 'select_card', cardId: 'coppe-3' }
    );

    assert.deepEqual(
      resolveTressetteTableKeyAction({
        key: 'Enter',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: 'denari-7',
        reactionsOpen: false,
      }),
      { type: 'confirm_card', cardId: 'denari-7' }
    );

    assert.deepEqual(
      resolveTressetteTableKeyAction({
        key: 'ArrowRight',
        targetTagName: 'INPUT',
        modalBlocked: false,
        canPlayOrPremove: true,
        interactiveCardIds: ids,
        selectedCardId: null,
        reactionsOpen: false,
      }),
      { type: 'noop' }
    );
  });

  it('ranks hand summary rows ascending by cumulative integer score with competition ties', () => {
    const entry: Pick<TressetteHandHistoryEntry, 'results'> = {
      results: [
        {
          playerId: 'a',
          name: 'Alpha',
          tricksWon: 3,
          cardThirds: 36,
          rawCardPoints: 12,
          wonLastTrick: false,
          pointsDelta: 12,
          totalScoreAfter: 25,
          isCappottoMaker: false,
          sufferedCappotto: false,
        },
        {
          playerId: 'b',
          name: 'Beta',
          tricksWon: 2,
          cardThirds: 9,
          rawCardPoints: 3,
          wonLastTrick: false,
          pointsDelta: 3,
          totalScoreAfter: 10,
          isCappottoMaker: false,
          sufferedCappotto: false,
        },
        {
          playerId: 'c',
          name: 'Gamma',
          tricksWon: 2,
          cardThirds: 6,
          rawCardPoints: 2,
          wonLastTrick: false,
          pointsDelta: 2,
          totalScoreAfter: 10,
          isCappottoMaker: false,
          sufferedCappotto: false,
        },
        {
          playerId: 'd',
          name: 'Delta',
          tricksWon: 3,
          cardThirds: 11,
          rawCardPoints: 3,
          wonLastTrick: true,
          pointsDelta: 4,
          totalScoreAfter: 18,
          isCappottoMaker: false,
          sufferedCappotto: false,
        },
      ],
    };

    const ranked = computeTressetteHandSummaryRows(entry);
    assert.deepEqual(
      ranked.map((r) => ({ rank: r.rank, id: r.result.playerId, score: r.result.totalScoreAfter })),
      [
        { rank: 1, id: 'c', score: 10 },
        { rank: 1, id: 'b', score: 10 },
        { rank: 3, id: 'd', score: 18 },
        { rank: 4, id: 'a', score: 25 },
      ]
    );
  });

  it('formats Sciacquone copy without parentheses and aligns score colors with Bisca', () => {
    assert.equal(getTressetteScoreTextClass('safe'), 'text-[#f5d078]');
    assert.equal(getTressetteScoreTextClass('caution'), 'text-[#f5d078]');
    assert.equal(getTressetteScoreTextClass('warning'), 'text-[#fca5a5] font-semibold');
    assert.equal(getTressetteScoreTextClass('danger'), 'text-[#f87171] font-bold');

    const withResto = formatTressetteSciacquoneCopy({
      playerName: 'Capitano',
      rawCardPoints: 3,
      sciacquonePoints: 5,
    });
    assert.equal(withResto, 'Capitano totalizza 3 punti + 2 di resto!');
    assert.equal(withResto.includes('('), false);

    const singlePtResto = formatTressetteSciacquoneCopy({
      playerName: 'Mozzo',
      rawCardPoints: 1,
      sciacquonePoints: 4,
    });
    assert.equal(singlePtResto, 'Mozzo totalizza 1 punto + 3 di resto!');

    const zeroRaw = formatTressetteSciacquoneCopy({
      playerName: 'Spazzino',
      rawCardPoints: 0,
      sciacquonePoints: 1,
    });
    assert.equal(zeroRaw, 'Spazzino totalizza 0 punti + 1 di resto!');

    const exact = formatTressetteSciacquoneCopy({
      playerName: 'Esatto',
      rawCardPoints: 6,
      sciacquonePoints: 6,
    });
    assert.equal(exact, 'Esatto totalizza 6 punti!');
  });
});
