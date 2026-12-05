import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyTempPiccionatoDealForRound,
  AUTO_BID_REACTIONS,
  BID_BALANCE_BANNER_DURATION_MS,
  getCounterClockwiseOpponentLayout,
  getMobileFanMetrics,
  getSwipeTowardCenterOffset,
  getTempPiccionatoBotBid,
  getTempPiccionatoBotPlay,
  getTrickCompleteTimings,
  PIRATE_QUICK_REACTIONS,
  shouldShowBidBalanceBanner,
  shouldToggleMusicOnKeydown,
  shouldTriggerPiccionatoParrotFlight,
  sortHandCards,
} from './handHelpers';
import {
  chooseBotDeclaration,
  chooseBotPlay,
  createMatch,
  getForbiddenDeclaration,
  playCard,
  submitDeclaration,
  type CardInstance,
} from '../game/biscaEngine';

test('sortHandCards preserves order in deal mode and puts Asso di Denari first then Denari>Coppe>Spade>Bastoni descending in strength mode', () => {
  const hand: CardInstance[] = [
    { id: 'bastoni-3', suit: 'bastoni', rank: 3 },
    { id: 'denari-7', suit: 'denari', rank: 7 },
    { id: 'coppe-10', suit: 'coppe', rank: 10 },
    { id: 'denari-1', suit: 'denari', rank: 1 },
    { id: 'denari-10', suit: 'denari', rank: 10 },
    { id: 'spade-1', suit: 'spade', rank: 1 },
  ];

  assert.deepEqual(
    sortHandCards(hand, 'deal').map((c) => c.id),
    ['bastoni-3', 'denari-7', 'coppe-10', 'denari-1', 'denari-10', 'spade-1']
  );

  assert.deepEqual(
    sortHandCards(hand, 'strength').map((c) => c.id),
    ['denari-1', 'denari-10', 'denari-7', 'coppe-10', 'spade-1', 'bastoni-3']
  );
});

test('getMobileFanMetrics fits 8 cards cleanly within 328px mobile dock width and adapts to 320px screens', () => {
  for (let n = 4; n <= 8; n++) {
    const m = getMobileFanMetrics(n);
    assert.equal(m.items.length, n);
    const totalWidth = 96 + (n - 1) * (96 - m.overlapPx);
    assert.ok(totalWidth <= 328, `expected ${n} cards <= 328px, got ${totalWidth}`);
  }

  const narrow8 = getMobileFanMetrics(8, 276);
  const narrowWidth = 96 + 7 * (96 - narrow8.overlapPx);
  assert.ok(narrowWidth <= 276, `expected <= 276px, got ${narrowWidth}`);

  const m3 = getMobileFanMetrics(3);
  assert.equal(m3.overlapPx, 0);
  assert.equal(m3.items[0].rotateDeg, 0);
});

test('getSwipeTowardCenterOffset steers left cards right-up and right cards left-up toward table center', () => {
  const leftCardDrag = getSwipeTowardCenterOffset({
    dx: 0,
    dy: -48,
    cardCenterX: 200,
    viewportCenterX: 640,
  });
  assert.equal(leftCardDrag.active, true);
  assert.equal(leftCardDrag.shouldPlay, true);
  assert.ok(leftCardDrag.x > 0, `expected positive x pull toward center, got ${leftCardDrag.x}`);
  assert.ok(leftCardDrag.rot > 0);

  const rightCardDrag = getSwipeTowardCenterOffset({
    dx: 0,
    dy: -48,
    cardCenterX: 1080,
    viewportCenterX: 640,
  });
  assert.equal(rightCardDrag.active, true);
  assert.equal(rightCardDrag.shouldPlay, true);
  assert.ok(rightCardDrag.x < 0, `expected negative x pull toward center, got ${rightCardDrag.x}`);
  assert.ok(rightCardDrag.rot < 0);
});

test('getTrickCompleteTimings adds 2000ms pause when live stamps appear on the trick', () => {
  const normal = getTrickCompleteTimings(false);
  const withStamps = getTrickCompleteTimings(true);
  assert.equal(withStamps.collectDelayMs - normal.collectDelayMs, 2000);
  assert.equal(withStamps.advanceDelayMs - normal.advanceDelayMs, 2000);
});

test('BID_BALANCE_BANNER_DURATION_MS is 5 seconds, suppressed in 1-card blind hands, and Spacebar toggles music only on TITLE/LOBBY outside inputs', () => {
  assert.equal(BID_BALANCE_BANNER_DURATION_MS, 5000);
  assert.equal(shouldShowBidBalanceBanner(1), false);
  assert.equal(shouldShowBidBalanceBanner(0), false);
  assert.equal(shouldShowBidBalanceBanner(2), true);
  assert.equal(shouldShowBidBalanceBanner(5), true);

  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'TITLE', key: ' ', code: 'Space', targetTagName: 'BODY' }),
    true
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'LOBBY', key: ' ', code: 'Space', targetTagName: 'BUTTON' }),
    true
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'PLAYING', key: ' ', code: 'Space', targetTagName: 'BODY' }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'TITLE', key: ' ', code: 'Space', targetTagName: 'INPUT' }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'LOBBY', key: ' ', code: 'Space', targetTagName: 'TEXTAREA' }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'TITLE', key: ' ', code: 'Space', isContentEditable: true }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'TITLE', key: ' ', code: 'Space', repeat: true }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'TITLE', key: 'Enter', code: 'Enter', targetTagName: 'BODY' }),
    false
  );
});

test('PIRATE_QUICK_REACTIONS excludes automatic bid phrases and AUTO_BID_REACTIONS covers 0..3 within Firestore limits', () => {
  const manualTexts = PIRATE_QUICK_REACTIONS.map((r) => r.text);
  assert.equal(new Set(manualTexts).size, PIRATE_QUICK_REACTIONS.length);
  for (const requiredManual of ['Attonnato!', 'Lo zì...', 'Stai a fa il bambino', 'JAMOOOO', 'Beers?', 'Serpiente!', 'Gni gni gni']) {
    assert.ok(manualTexts.includes(requiredManual), `missing manual reaction ${requiredManual}`);
  }
  for (const excludedAuto of ['Tarallo', 'Mezzo Soldato', 'Soldato Desmond', 'Famiglia Desmond']) {
    assert.ok(!manualTexts.includes(excludedAuto), `automatic bid phrase ${excludedAuto} should not be in manual list`);
  }

  assert.deepEqual(AUTO_BID_REACTIONS[0], { emoji: '🧐', text: 'Tarallo' });
  assert.deepEqual(AUTO_BID_REACTIONS[1], { emoji: '🫥', text: 'Mezzo Soldato' });
  assert.deepEqual(AUTO_BID_REACTIONS[2], { emoji: '🫡', text: 'Soldato Desmond' });
  assert.deepEqual(AUTO_BID_REACTIONS[3], { emoji: '🫡🫡🫡', text: 'Famiglia Desmond' });
  assert.equal(AUTO_BID_REACTIONS[4], undefined);

  const allReactions = [...PIRATE_QUICK_REACTIONS, ...Object.values(AUTO_BID_REACTIONS)];
  for (const r of allReactions) {
    assert.ok([...r.emoji].length >= 1 && [...r.emoji].length <= 8, `emoji codepoints out of bounds for ${r.text}`);
    assert.equal(r.emoji.slice(0, 8), r.emoji, `UTF-16 slice(0, 8) would truncate ${r.text}`);
    assert.ok(r.text.length >= 1 && r.text.length <= 40, `text length out of bounds for ${r.text}`);
  }
});

test('getCounterClockwiseOpponentLayout preserves counter-clockwise horseshoe order for 2-8 players', () => {
  for (let oppCount = 1; oppCount <= 7; oppCount++) {
    const layout = getCounterClockwiseOpponentLayout(oppCount);
    assert.equal(layout.slots.length, oppCount);
    assert.equal(layout.desktopSingleRow, true);
    assert.equal(layout.compactDesktop, oppCount >= 5);

    // opp_{k-1} is always next counter-clockwise after bottom human (ringOrder 0 on right),
    // decreasing monotonically around the top back to opp_0 (ringOrder k-1 on left)
    assert.deepEqual(
      layout.slots.map((s) => s.ringOrder),
      Array.from({ length: oppCount }, (_, idx) => oppCount - 1 - idx)
    );
    if (oppCount >= 2) {
      assert.equal(layout.slots[0].popoverAlign, 'left');
      assert.equal(layout.slots[oppCount - 1].popoverAlign, 'right');
    }
  }

  // Specifically verify 5 players (4 opponents) puts opp_0 bottom-left and opp_3 bottom-right (never wrapping right-to-left)
  const fivePlayers = getCounterClockwiseOpponentLayout(4);
  assert.equal(fivePlayers.slots[0].gridClass, 'col-start-1 row-start-2 col-span-2');
  assert.equal(fivePlayers.slots[1].gridClass, 'col-start-2 row-start-1 col-span-2');
  assert.equal(fivePlayers.slots[2].gridClass, 'col-start-4 row-start-1 col-span-2');
  assert.equal(fivePlayers.slots[3].gridClass, 'col-start-5 row-start-2 col-span-2');
});

test('shouldTriggerPiccionatoParrotFlight triggers only on TRICK_COMPLETE with piccionato and Asso di Denari on table', () => {
  const tableWithAceDenari = [
    { card: { suit: 'denari', rank: 10 } },
    { card: { suit: 'denari', rank: 1 } },
  ];
  const tableWithoutAceDenari = [
    { card: { suit: 'denari', rank: 9 } },
    { card: { suit: 'denari', rank: 10 } },
  ];

  assert.equal(
    shouldTriggerPiccionatoParrotFlight(
      'TRICK_COMPLETE',
      [{ kind: 'piccionato' }, { kind: 'serpente' }],
      tableWithAceDenari
    ),
    true
  );
  assert.equal(
    shouldTriggerPiccionatoParrotFlight(
      'PLAYING',
      [{ kind: 'piccionato' }],
      tableWithAceDenari
    ),
    false
  );
  assert.equal(
    shouldTriggerPiccionatoParrotFlight(
      'TRICK_COMPLETE',
      [{ kind: 'attonnato' }, { kind: 'serpente' }],
      tableWithAceDenari
    ),
    false
  );
  assert.equal(
    shouldTriggerPiccionatoParrotFlight(
      'TRICK_COMPLETE',
      [{ kind: 'piccionato' }],
      tableWithoutAceDenari
    ),
    false
  );
});

test('temporary per-round piccionato helper guarantees a piccionato + Asso di Denari on Trick 1 for multi-card and 1-card rounds', () => {
  for (const initialCards of [3, 1]) {
    let state = applyTempPiccionatoDealForRound(
      createMatch(
        [
          { id: 'h1', name: 'Tu', isBot: false },
          { id: 'b1', name: 'Gibbs', isBot: true },
          { id: 'b2', name: 'Pintel', isBot: true },
          { id: 'b3', name: 'Ragetti', isBot: true },
        ],
        {
          initialLives: 3,
          initialCards,
          turnTimerSeconds: 0,
          botDifficulty: 'intermedio',
          bonusLifeOnBlindWin: false,
        }
      )
    );

    while (state.phase === 'BIDDING') {
      const actor = state.players[state.turnIndex];
      if (actor.isBot) {
        const bid =
          getTempPiccionatoBotBid(state, actor.id) ?? chooseBotDeclaration(state, actor.id);
        state = submitDeclaration(state, actor.id, bid);
      } else {
        const forbidden = getForbiddenDeclaration(state, state.turnIndex);
        state = submitDeclaration(state, actor.id, forbidden === 0 ? 1 : 0);
      }
    }

    while (state.phase === 'PLAYING') {
      const actor = state.players[state.turnIndex];
      if (actor.isBot) {
        const move = getTempPiccionatoBotPlay(state, actor.id) ?? chooseBotPlay(state, actor.id);
        state = playCard(state, actor.id, move.cardId, move.aceChoice);
      } else {
        const card = actor.hand[0];
        const aceChoice = card.id === 'denari-1' ? 'max' : undefined;
        state = playCard(state, actor.id, card.id, aceChoice);
      }
    }

    assert.equal(state.phase, 'TRICK_COMPLETE');
    const roundAwards = (state.awardEvents ?? []).filter((e) => e.roundNumber === 1);
    assert.equal(
      shouldTriggerPiccionatoParrotFlight(state.phase, roundAwards, state.tableTrick),
      true
    );
  }
});


