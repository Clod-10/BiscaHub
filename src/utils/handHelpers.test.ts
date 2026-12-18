import test from 'node:test';
import assert from 'node:assert/strict';
import {
  AUTO_BID_REACTIONS,
  BID_BALANCE_BANNER_DURATION_MS,
  buildMobileHandRows,
  getCounterClockwiseOpponentLayout,
  getMobileFanMetrics,
  getOpponentVisibleHand,
  getSwipeTowardCenterOffset,
  getTrickCompleteTimings,
  PIRATE_QUICK_REACTIONS,
  resolveGameTableKeyAction,
  shouldPlayCountdownTick,
  shouldPlayHomepageThemeMusic,
  shouldShowBidBalanceBanner,
  shouldToggleMusicOnKeydown,
  shouldTriggerPiccionatoParrotFlight,
  sortHandCards,
  TRESSETTE_QUICK_REACTIONS,
} from './handHelpers';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  submitDeclaration,
  type CardInstance,
} from '../games/bisca/biscaEngine';

test('sortHandCards preserves order in deal mode and sorts Bastoni<Spade<Coppe<Denari ascending with Asso di Denari last in strength mode', () => {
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
    ['bastoni-3', 'spade-1', 'coppe-10', 'denari-7', 'denari-10', 'denari-1']
  );
});

test('getOpponentVisibleHand sorts opponent cards by strength when Ghost View is active and keeps original order otherwise', () => {
  const hand: CardInstance[] = [
    { id: 'bastoni-4', suit: 'bastoni', rank: 4 },
    { id: 'spade-9', suit: 'spade', rank: 9 },
    { id: 'denari-1', suit: 'denari', rank: 1 },
    { id: 'coppe-2', suit: 'coppe', rank: 2 },
    { id: 'denari-8', suit: 'denari', rank: 8 },
  ];
  const originalOrder = hand.map((c) => c.id);

  assert.deepEqual(
    getOpponentVisibleHand(hand, false).map((c) => c.id),
    originalOrder
  );

  assert.deepEqual(
    getOpponentVisibleHand(hand, true).map((c) => c.id),
    ['bastoni-4', 'spade-9', 'coppe-2', 'denari-8', 'denari-1']
  );

  // Input hand must never be mutated
  assert.deepEqual(
    hand.map((c) => c.id),
    originalOrder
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

  const m1 = getMobileFanMetrics(1);
  assert.equal(m1.overlapPx, 0);
  assert.equal(m1.items[0].rotateDeg, 0);

  const m3 = getMobileFanMetrics(3);
  assert.equal(m3.overlapPx, 0);
  assert.ok(m3.items[0].rotateDeg < 0);
  assert.equal(m3.items[1].rotateDeg, 0);
  assert.ok(m3.items[2].rotateDeg > 0);
});

test('buildMobileHandRows keeps 1..5 cards in one curved row and splits 6..10 cards into 2 balanced rows', () => {
  const mkHand = (n: number): CardInstance[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `coppe-${(i % 10) + 1}`,
      suit: 'coppe',
      rank: ((i % 10) + 1) as CardInstance['rank'],
    }));

  for (let n = 1; n <= 5; n++) {
    const rows = buildMobileHandRows(mkHand(n), 324);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].cards.length, n);
    assert.ok(rows[0].metrics.overlapPx <= 42);
  }

  const expectedSplits: Record<number, [number, number]> = {
    6: [3, 3],
    7: [4, 3],
    8: [4, 4],
    9: [5, 4],
    10: [5, 5],
  };
  for (const [nStr, [topLen, bottomLen]] of Object.entries(expectedSplits)) {
    const n = Number(nStr);
    const rows360 = buildMobileHandRows(mkHand(n), 324);
    assert.equal(rows360.length, 2);
    assert.equal(rows360[0].cards.length, topLen);
    assert.equal(rows360[1].cards.length, bottomLen);
    assert.ok(rows360[0].metrics.overlapPx <= 42);
    assert.ok(rows360[1].metrics.overlapPx <= 42);

    // Wider phones (412px -> maxWidthPx=376) benefit from even looser spacing
    const rows412 = buildMobileHandRows(mkHand(n), 376);
    assert.ok(rows412[0].metrics.overlapPx <= rows360[0].metrics.overlapPx);
  }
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

test('getTrickCompleteTimings adds 2000ms pause when live stamps appear on the trick and enforces >=2000ms on final trick of round', () => {
  const normal = getTrickCompleteTimings(false);
  const withStamps = getTrickCompleteTimings(true);
  assert.equal(withStamps.collectDelayMs - normal.collectDelayMs, 2000);
  assert.equal(withStamps.advanceDelayMs - normal.advanceDelayMs, 2000);

  const finalNormal = getTrickCompleteTimings(false, true);
  assert.equal(finalNormal.advanceDelayMs, 2000);
  assert.equal(finalNormal.collectDelayMs, 1650);

  const finalWithStamps = getTrickCompleteTimings(true, true);
  assert.equal(finalWithStamps.advanceDelayMs, 3150);
  assert.equal(finalWithStamps.collectDelayMs, 2800);
});

test('shouldPlayCountdownTick ticks once per second on human turn during final 5..1 seconds only', () => {
  assert.equal(
    shouldPlayCountdownTick({
      turnTimerSeconds: 20,
      remainingSeconds: 6,
      lastTickedSecond: null,
      isMyTurn: true,
      isBidPauseActive: false,
      isAutoLastCardTurn: false,
      phase: 'PLAYING',
    }),
    false
  );
  assert.equal(
    shouldPlayCountdownTick({
      turnTimerSeconds: 20,
      remainingSeconds: 5,
      lastTickedSecond: null,
      isMyTurn: true,
      isBidPauseActive: false,
      isAutoLastCardTurn: false,
      phase: 'PLAYING',
    }),
    true
  );
  assert.equal(
    shouldPlayCountdownTick({
      turnTimerSeconds: 20,
      remainingSeconds: 5,
      lastTickedSecond: 5,
      isMyTurn: true,
      isBidPauseActive: false,
      isAutoLastCardTurn: false,
      phase: 'PLAYING',
    }),
    false
  );
  assert.equal(
    shouldPlayCountdownTick({
      turnTimerSeconds: 20,
      remainingSeconds: 0,
      lastTickedSecond: 1,
      isMyTurn: true,
      isBidPauseActive: false,
      isAutoLastCardTurn: false,
      phase: 'PLAYING',
    }),
    false
  );
  assert.equal(
    shouldPlayCountdownTick({
      turnTimerSeconds: 20,
      remainingSeconds: 4,
      lastTickedSecond: null,
      isMyTurn: false,
      isBidPauseActive: false,
      isAutoLastCardTurn: false,
      phase: 'PLAYING',
    }),
    false
  );
  assert.equal(
    shouldPlayCountdownTick({
      turnTimerSeconds: 0,
      remainingSeconds: 3,
      lastTickedSecond: null,
      isMyTurn: true,
      isBidPauseActive: false,
      isAutoLastCardTurn: false,
      phase: 'BIDDING',
    }),
    false
  );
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
    shouldToggleMusicOnKeydown({ screen: 'LOBBY', key: ' ', code: 'Space', targetTagName: 'BODY' }),
    true
  );
  // Focused interactive controls or open modals must keep native Spacebar activation
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'LOBBY', key: ' ', code: 'Space', targetTagName: 'BUTTON' }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'TITLE', key: ' ', code: 'Space', targetTagName: 'A' }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({
      screen: 'LOBBY',
      key: ' ',
      code: 'Space',
      targetTagName: 'DIV',
      targetRole: 'switch',
    }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({
      screen: 'TITLE',
      key: ' ',
      code: 'Space',
      targetTagName: 'BODY',
      hasOpenDialog: true,
    }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'PLAYING', matchPhase: 'PLAYING', key: ' ', code: 'Space', targetTagName: 'BODY' }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({ screen: 'PLAYING', matchPhase: 'GAME_OVER', key: ' ', code: 'Space', targetTagName: 'BODY' }),
    true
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
  assert.equal(
    shouldToggleMusicOnKeydown({
      screen: 'TITLE',
      key: ' ',
      code: 'Space',
      targetTagName: 'DIV',
      targetRole: 'textbox',
    }),
    false
  );
  assert.equal(
    shouldToggleMusicOnKeydown({
      screen: 'LOBBY',
      key: ' ',
      code: 'Space',
      targetTagName: 'BODY',
      isMobile: true,
    }),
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

test('TRESSETTE_QUICK_REACTIONS replaces Attonnato/Serpiente with Busso/Secco!/Stecco! while leaving Bisca untouched', () => {
  const texts = TRESSETTE_QUICK_REACTIONS.map((r) => r.text);
  assert.equal(new Set(texts).size, TRESSETTE_QUICK_REACTIONS.length);
  for (const required of ['Busso', 'Secco!', 'Stecco!', 'Godo!', 'Lo zì...', 'Stai a fa il bambino', 'JAMOOOO', 'Beers?', 'Gni gni gni']) {
    assert.ok(texts.includes(required), `missing Tressette reaction ${required}`);
  }
  assert.ok(!texts.includes('Attonnato!'), 'Tressette quick reactions must exclude Attonnato!');
  assert.ok(!texts.includes('Serpiente!'), 'Tressette quick reactions must exclude Serpiente!');
  assert.ok(!texts.includes('Volo'), 'Tressette quick reactions must exclude Volo');
  assert.ok(!texts.includes('Piombo'), 'Tressette quick reactions must exclude Piombo');
  assert.equal(TRESSETTE_QUICK_REACTIONS.find((r) => r.text === 'Busso')?.emoji, '🚪');
  assert.equal(TRESSETTE_QUICK_REACTIONS.find((r) => r.text === 'Secco!')?.emoji, '🦅');
  assert.equal(TRESSETTE_QUICK_REACTIONS.find((r) => r.text === 'Stecco!')?.emoji, '🪵');
  // Bisca PIRATE_QUICK_REACTIONS still keeps Attonnato! and Serpiente!
  const biscaTexts = PIRATE_QUICK_REACTIONS.map((r) => r.text);
  assert.ok(biscaTexts.includes('Attonnato!'));
  assert.ok(biscaTexts.includes('Serpiente!'));
  for (const r of TRESSETTE_QUICK_REACTIONS) {
    assert.ok([...r.emoji].length >= 1 && [...r.emoji].length <= 8);
    assert.equal(r.emoji.slice(0, 8), r.emoji);
    assert.ok(r.text.length >= 1 && r.text.length <= 40);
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

test('shouldPlayHomepageThemeMusic plays on TITLE, LOBBY, and GAME_OVER final standings while stopping during active match play', () => {
  assert.equal(shouldPlayHomepageThemeMusic({ screen: 'TITLE', matchPhase: null }), true);
  assert.equal(shouldPlayHomepageThemeMusic({ screen: 'LOBBY', matchPhase: null }), true);
  // Returning from GAME_OVER back to LOBBY keeps music active
  assert.equal(shouldPlayHomepageThemeMusic({ screen: 'LOBBY', matchPhase: 'GAME_OVER' }), true);
  // Appearing final standings starts music
  assert.equal(shouldPlayHomepageThemeMusic({ screen: 'PLAYING', matchPhase: 'GAME_OVER' }), true);
  // Starting a new match or playing rounds stops music
  for (const activePhase of ['BIDDING', 'PLAYING', 'TRICK_COMPLETE', 'ROUND_SUMMARY']) {
    assert.equal(shouldPlayHomepageThemeMusic({ screen: 'PLAYING', matchPhase: activePhase }), false);
  }
});

test('evaluateParrotFlightFrame produces smooth monotonic forward arc with continuous frame steps', async () => {
  const { evaluateParrotFlightFrame, PARROT_FLIGHT_DURATION_MS } = await import('./handHelpers');
  const params = {
    startX: 720,
    startY: 420,
    startScale: 0.45,
    viewportWidth: 1440,
    viewportHeight: 900,
  };

  const first = evaluateParrotFlightFrame(0, params);
  assert.equal(first.x, 0);
  assert.equal(first.y, 0);
  assert.equal(first.scale, 0.45);
  assert.equal(first.opacity, 1);

  let prev = first;
  for (let ms = 16; ms <= PARROT_FLIGHT_DURATION_MS; ms += 16) {
    const cur = evaluateParrotFlightFrame(ms, params);
    assert.ok(cur.x >= prev.x, `expected smooth monotonic right flight at ${ms}ms (${prev.x} -> ${cur.x})`);
    assert.ok(cur.y <= 1, `expected ascending trajectory at ${ms}ms (${cur.y})`);
    assert.ok(Math.abs(cur.x - prev.x) < 20, `x step too large at ${ms}ms`);
    assert.ok(Math.abs(cur.y - prev.y) < 20, `y step too large at ${ms}ms`);
    assert.ok(Math.abs(cur.rotateDeg - prev.rotateDeg) < 2.5, `rotation jump at ${ms}ms`);
    prev = cur;
  }

  const end = evaluateParrotFlightFrame(PARROT_FLIGHT_DURATION_MS, params);
  assert.equal(end.progress, 1);
  assert.equal(end.opacity, 0);
  assert.ok(end.x > 200);
  assert.ok(end.y < -200);
});

test('shouldAceDenariShowParrotFled keeps parrot perched while PLAYING and triggers only alongside Piccionato stamps and active flight', async () => {
  const { shouldAceDenariShowParrotFled } = await import('./handHelpers');
  assert.equal(
    shouldAceDenariShowParrotFled({
      phase: 'PLAYING',
      hasPiccionatoStampVisible: true,
      flightTrickSig: '0-0-denari-10,denari-1',
      currentTrickSig: '0-0-denari-10,denari-1',
    }),
    false
  );
  assert.equal(
    shouldAceDenariShowParrotFled({
      phase: 'TRICK_COMPLETE',
      hasPiccionatoStampVisible: false,
      flightTrickSig: '0-0-denari-10,denari-1',
      currentTrickSig: '0-0-denari-10,denari-1',
    }),
    false
  );
  assert.equal(
    shouldAceDenariShowParrotFled({
      phase: 'TRICK_COMPLETE',
      hasPiccionatoStampVisible: true,
      flightTrickSig: null,
      currentTrickSig: '0-0-denari-10,denari-1',
    }),
    false
  );
  assert.equal(
    shouldAceDenariShowParrotFled({
      phase: 'TRICK_COMPLETE',
      hasPiccionatoStampVisible: true,
      flightTrickSig: '0-0-denari-10,denari-1',
      currentTrickSig: '0-0-denari-10,denari-1',
    }),
    true
  );
});

test('evaluateLeggeIvanPeekFrame slides smoothly from left to center, drives all 4 sprite frames during 2s hold without whole-image wobble, and exits back left', async () => {
  const {
    evaluateLeggeIvanPeekFrame,
    LEGGE_IVAN_ENTER_MS,
    LEGGE_IVAN_HOLD_MS,
    LEGGE_IVAN_EXIT_MS,
    LEGGE_IVAN_OVERLAY_DURATION_MS,
    LEGGE_IVAN_SPRITE_FRAME_COUNT,
  } = await import('./handHelpers');

  assert.equal(LEGGE_IVAN_HOLD_MS, 2000);
  assert.equal(LEGGE_IVAN_SPRITE_FRAME_COUNT, 4);
  assert.equal(
    LEGGE_IVAN_OVERLAY_DURATION_MS,
    LEGGE_IVAN_ENTER_MS + LEGGE_IVAN_HOLD_MS + LEGGE_IVAN_EXIT_MS
  );

  const opts = { viewportWidth: 1280 };
  const start = evaluateLeggeIvanPeekFrame(0, opts);
  assert.equal(start.phase, 'enter');
  assert.ok(start.x < -300);
  assert.equal(start.opacity, 0);
  assert.equal(start.spriteFrameIndex, 0);
  assert.equal(start.animOffsetX, 0);
  assert.equal(start.animOffsetY, 0);
  assert.equal(start.animScaleX, 1);
  assert.equal(start.animScaleY, 1);
  assert.equal(start.animTiltDeg, 0);

  const entered = evaluateLeggeIvanPeekFrame(LEGGE_IVAN_ENTER_MS, opts);
  assert.equal(entered.phase, 'hold');
  assert.equal(entered.x, 0);
  assert.equal(entered.y, 0);
  assert.equal(entered.scale, 1);
  assert.equal(entered.rotateDeg, 0);
  assert.equal(entered.opacity, 1);

  const seenFrames = new Set<number>();
  for (let ms = LEGGE_IVAN_ENTER_MS; ms <= LEGGE_IVAN_ENTER_MS + LEGGE_IVAN_HOLD_MS; ms += 16) {
    const f = evaluateLeggeIvanPeekFrame(ms, opts);
    assert.equal(f.x, 0);
    assert.equal(f.y, 0);
    assert.equal(f.scale, 1);
    assert.equal(f.rotateDeg, 0);
    assert.equal(f.opacity, 1);
    assert.ok(f.spriteFrameIndex >= 0 && f.spriteFrameIndex < LEGGE_IVAN_SPRITE_FRAME_COUNT);
    seenFrames.add(f.spriteFrameIndex);
    assert.equal(f.animOffsetX, 0);
    assert.equal(f.animOffsetY, 0);
    assert.equal(f.animScaleX, 1);
    assert.equal(f.animScaleY, 1);
    assert.equal(f.animTiltDeg, 0);
  }
  assert.equal(seenFrames.size, 4, `expected all 4 sprite frames during hold, saw ${[...seenFrames].join(',')}`);

  const startExit = evaluateLeggeIvanPeekFrame(LEGGE_IVAN_ENTER_MS + LEGGE_IVAN_HOLD_MS + 10, opts);
  assert.equal(startExit.phase, 'exit');
  assert.ok(startExit.x < 0);

  let prev = start;
  for (let ms = 16; ms <= LEGGE_IVAN_OVERLAY_DURATION_MS; ms += 16) {
    const cur = evaluateLeggeIvanPeekFrame(ms, opts);
    assert.equal(cur.animOffsetX, 0);
    assert.equal(cur.animOffsetY, 0);
    assert.equal(cur.animScaleX, 1);
    assert.equal(cur.animScaleY, 1);
    assert.equal(cur.animTiltDeg, 0);
    assert.ok(
      Math.abs(cur.rotateDeg - prev.rotateDeg) < 2.5,
      `stage rotation jump at ${ms}ms (${prev.rotateDeg} -> ${cur.rotateDeg})`
    );
    prev = cur;
  }

  const done = evaluateLeggeIvanPeekFrame(LEGGE_IVAN_OVERLAY_DURATION_MS, opts);
  assert.equal(done.phase, 'done');
  assert.equal(done.progress, 1);
  assert.ok(done.x < -300);
  assert.equal(done.opacity, 0);
  assert.equal(done.spriteFrameIndex, 0);
});

test('getLeggeIvanOverlayKey activates only on ROUND_SUMMARY when Legge Ivan triggered for any game', async () => {
  const { getLeggeIvanOverlayKey } = await import('./handHelpers');

  assert.equal(
    getLeggeIvanOverlayKey({
      phase: 'PLAYING',
      roundIndex: 0,
      latestEntry: { leggeIvanTriggered: true, roundNumber: 1 },
    }),
    null
  );
  assert.equal(
    getLeggeIvanOverlayKey({
      phase: 'ROUND_SUMMARY',
      roundIndex: 2,
      latestEntry: { leggeIvanTriggered: false, roundNumber: 3 },
    }),
    null
  );
  assert.equal(
    getLeggeIvanOverlayKey({
      phase: 'ROUND_SUMMARY',
      roundIndex: 2,
      latestEntry: { leggeIvanTriggered: true, roundNumber: 3 },
    }),
    '2:3'
  );
  assert.equal(
    getLeggeIvanOverlayKey({
      phase: 'ROUND_SUMMARY',
      roundIndex: 4,
      latestEntry: { leggeIvanTriggered: true, handNumber: 5 },
    }),
    '4:5'
  );
});

test('resolvePremoveConfirmationTransition handles concurrent turn arrival, TRICK_COMPLETE premoves, Asso di Denari choice, and stale/canceled guards', async () => {
  const { resolvePremoveConfirmationTransition } = await import('./handHelpers');
  const { createMatch, DEFAULT_BISCA_RULES } = await import('../games/bisca/biscaEngine');

  const base = createMatch(
    [
      { id: 'p1', name: 'P1', isBot: false },
      { id: 'p2', name: 'P2', isBot: true },
      { id: 'p3', name: 'P3', isBot: true },
    ],
    DEFAULT_BISCA_RULES
  );

  const setupMatch = {
    ...base,
    phase: 'PLAYING' as const,
    turnIndex: 1,
    leadPlayerIndex: 1,
    players: [
      {
        ...base.players[0],
        hand: [
          { id: 'denari-1', suit: 'denari' as const, rank: 1 as const },
          { id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const },
        ],
        declaration: 1,
      },
      {
        ...base.players[1],
        hand: [{ id: 'spade-4', suit: 'spade' as const, rank: 4 as const }],
        declaration: 0,
      },
      {
        ...base.players[2],
        hand: [{ id: 'bastoni-2', suit: 'bastoni' as const, rank: 2 as const }],
        declaration: 1,
      },
    ],
  };

  // Non-turn PLAYING sets premove cleanly (including aceChoice)
  const premovedAce = resolvePremoveConfirmationTransition({
    current: setupMatch,
    actorId: 'p1',
    cardId: 'denari-1',
    expectedRound: setupMatch.roundIndex,
    aceChoice: 'min',
  });
  assert.ok(premovedAce);
  assert.equal(premovedAce.mode, 'premoved');
  assert.deepEqual(premovedAce.nextState.premoves, [
    { playerId: 'p1', cardId: 'denari-1', aceChoice: 'min' },
  ]);

  // Works during TRICK_COMPLETE while other players' tricks resolve
  const trickComplete = { ...setupMatch, phase: 'TRICK_COMPLETE' as const };
  const premovedDuringTrickComplete = resolvePremoveConfirmationTransition({
    current: trickComplete,
    actorId: 'p1',
    cardId: 'coppe-5',
    expectedRound: trickComplete.roundIndex,
  });
  assert.ok(premovedDuringTrickComplete);
  assert.equal(premovedDuringTrickComplete.mode, 'premoved');
  assert.deepEqual(premovedDuringTrickComplete.nextState.premoves, [
    { playerId: 'p1', cardId: 'coppe-5' },
  ]);

  // When turn arrives right as user confirms, plays card directly instead of locking stale premove
  const myTurnNow = { ...setupMatch, turnIndex: 0 };
  const playedDirect = resolvePremoveConfirmationTransition({
    current: myTurnNow,
    actorId: 'p1',
    cardId: 'coppe-5',
    expectedRound: myTurnNow.roundIndex,
  });
  assert.ok(playedDirect);
  assert.equal(playedDirect.mode, 'played');
  assert.equal(playedDirect.nextState.tableTrick[0]?.card.id, 'coppe-5');

  // Canceled, wrong round, or 1-card non-turn premove cleanly return null
  assert.equal(
    resolvePremoveConfirmationTransition({
      current: setupMatch,
      actorId: 'p1',
      cardId: 'coppe-5',
      expectedRound: setupMatch.roundIndex,
      canceled: true,
    }),
    null
  );
  assert.equal(
    resolvePremoveConfirmationTransition({
      current: setupMatch,
      actorId: 'p1',
      cardId: 'coppe-5',
      expectedRound: setupMatch.roundIndex + 1,
    }),
    null
  );
  const oneCardLeft = {
    ...setupMatch,
    players: [
      { ...setupMatch.players[0], hand: [{ id: 'coppe-5', suit: 'coppe' as const, rank: 5 as const }] },
      setupMatch.players[1],
      setupMatch.players[2],
    ],
  };
  assert.equal(
    resolvePremoveConfirmationTransition({
      current: oneCardLeft,
      actorId: 'p1',
      cardId: 'coppe-5',
      expectedRound: oneCardLeft.roundIndex,
    }),
    null
  );
});

test('resolveGameTableKeyAction enforces 2-step confirmation for bids, cards, and Ace of Denari while blocking inputs/modals', () => {
  const baseParams = {
    key: 'Enter',
    repeat: false,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    targetTagName: 'BODY',
    isContentEditable: false,
    modalBlocked: false,
    pendingAceCardId: null,
    aceDraftChoice: null,
    isHumanTurnToBid: false,
    isBidSubmitting: false,
    cardsCount: 5,
    forbiddenBid: null,
    keyboardBidDraft: null,
    canPlayOrPremove: false,
    interactiveCardIds: [] as string[],
    selectedCardId: null,
    reactionsOpen: false,
  };

  // Input & modal guards suppress shortcuts
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      targetTagName: 'INPUT',
      isHumanTurnToBid: true,
      key: '2',
    }),
    { type: 'noop' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      modalBlocked: true,
      isHumanTurnToBid: true,
      key: '2',
    }),
    { type: 'noop' }
  );
  // Focused buttons/links retain native Enter/Space activation
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      targetTagName: 'BUTTON',
      canPlayOrPremove: true,
      interactiveCardIds: ['denari-1'],
      selectedCardId: 'denari-1',
      key: 'Enter',
    }),
    { type: 'noop' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      targetTagName: 'A',
      isHumanTurnToBid: true,
      keyboardBidDraft: 1,
      key: ' ',
    }),
    { type: 'noop' }
  );

  // Bidding: first press selects draft (never auto-submits), second press OR Enter submits
  assert.deepEqual(
    resolveGameTableKeyAction({ ...baseParams, isHumanTurnToBid: true, key: '3' }),
    { type: 'select_bid_draft', value: 3 }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      isHumanTurnToBid: true,
      key: '3',
      keyboardBidDraft: 3,
    }),
    { type: 'confirm_bid', value: 3 }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      isHumanTurnToBid: true,
      key: 'Enter',
      keyboardBidDraft: 2,
    }),
    { type: 'confirm_bid', value: 2 }
  );
  // Forbidden or out-of-range bid digits are ignored
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      isHumanTurnToBid: true,
      forbiddenBid: 2,
      key: '2',
    }),
    { type: 'noop' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      isHumanTurnToBid: true,
      cardsCount: 3,
      key: '6',
    }),
    { type: 'noop' }
  );
  // Arrow keys skip forbidden bid
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      isHumanTurnToBid: true,
      cardsCount: 3,
      forbiddenBid: 2,
      keyboardBidDraft: 1,
      key: 'ArrowRight',
    }),
    { type: 'select_bid_draft', value: 3 }
  );

  // Card play / premove: Enter does nothing unless selectedCardId is valid; ArrowLeft/Right cycles
  const cards = ['denari-1', 'coppe-5', 'spade-2'];
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      canPlayOrPremove: true,
      interactiveCardIds: cards,
      key: 'Enter',
      selectedCardId: null,
    }),
    { type: 'noop' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      canPlayOrPremove: true,
      interactiveCardIds: cards,
      key: 'ArrowRight',
      selectedCardId: null,
    }),
    { type: 'select_card', cardId: 'denari-1' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      canPlayOrPremove: true,
      interactiveCardIds: cards,
      key: 'ArrowRight',
      selectedCardId: 'denari-1',
    }),
    { type: 'select_card', cardId: 'coppe-5' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      canPlayOrPremove: true,
      interactiveCardIds: cards,
      key: 'Enter',
      selectedCardId: 'coppe-5',
    }),
    { type: 'confirm_card', cardId: 'coppe-5' }
  );

  // Ace of Denari modal: 1 selects 'max', pressing 1 again or Enter confirms 'max'
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      pendingAceCardId: 'denari-1',
      key: '1',
      aceDraftChoice: null,
    }),
    { type: 'select_ace_draft', choice: 'max' }
  );
  assert.deepEqual(
    resolveGameTableKeyAction({
      ...baseParams,
      pendingAceCardId: 'denari-1',
      key: 'Enter',
      aceDraftChoice: 'min',
    }),
    { type: 'confirm_ace', choice: 'min' }
  );
});

import { getDesktopHandContainerClass } from './handHelpers';

test('getDesktopHandContainerClass arranges 8 cards as 4+4 grid, 6 cards as 3+3, and <=5 as single flex row', () => {
  const cls8 = getDesktopHandContainerClass(8);
  assert.match(cls8, /\bsm:grid\b/);
  assert.match(cls8, /\bsm:grid-cols-4\b/);

  const cls7 = getDesktopHandContainerClass(7);
  assert.match(cls7, /\bsm:grid\b/);
  assert.match(cls7, /\bsm:grid-cols-4\b/);

  const cls6 = getDesktopHandContainerClass(6);
  assert.match(cls6, /\bsm:grid\b/);
  assert.match(cls6, /\bsm:grid-cols-3\b/);

  for (const count of [0, 1, 2, 3, 4, 5]) {
    const cls = getDesktopHandContainerClass(count);
    assert.match(cls, /\bsm:flex\b/);
    assert.doesNotMatch(cls, /grid-cols-/);
  }
});

import { triggerMobileVibration } from './handHelpers';

test('triggerMobileVibration prefers native Capacitor BiscaUpdater.vibrate and falls back to navigator.vibrate', () => {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const nativeCalls: Array<{ pattern: number[]; amplitude?: number }> = [];
  const webCalls: (number | number[])[] = [];

  try {
    (globalThis as Record<string, unknown>).window = {
      innerWidth: 390,
      matchMedia: () => ({ matches: true }),
      Capacitor: {
        isNativePlatform: () => true,
        Plugins: {
          BiscaUpdater: {
            vibrate: async (opts: { pattern: number[]; amplitude?: number }) => {
              nativeCalls.push(opts);
              return { vibrated: true };
            },
          },
        },
      },
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {
        vibrate: (p: number | number[]) => {
          webCalls.push(p);
          return true;
        },
      },
    });

    assert.equal(triggerMobileVibration([140, 80, 220]), true);
    assert.equal(triggerMobileVibration(14, 70), true);
    assert.deepEqual(nativeCalls, [
      { pattern: [140, 80, 220] },
      { pattern: [14], amplitude: 70 },
    ]);
    assert.equal(webCalls.length, 0);

    // Without native Capacitor, uses Web Vibration API fallback
    (globalThis as Record<string, unknown>).window = {
      innerWidth: 390,
      matchMedia: () => ({ matches: true }),
    };
    assert.equal(triggerMobileVibration([90, 70, 130]), true);
    assert.deepEqual(webCalls, [[90, 70, 130]]);
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as Record<string, unknown>).window;
    } else {
      (globalThis as Record<string, unknown>).window = prevWindow;
    }
    if (prevNavigator) {
      Object.defineProperty(globalThis, 'navigator', prevNavigator);
    }
  }
});

import {
  computeTrickCollectionVector,
  getCardFlightOrigin,
  getDesktopFanMetrics,
} from './handHelpers';

test('getDesktopFanMetrics curves 2-5 card hands symmetrically and keeps 1-card and 6+ grid hands flat', () => {
  const flat1 = getDesktopFanMetrics(1);
  assert.deepEqual(flat1, [{ rotateDeg: 0, archPx: 0, marginLeftPx: 0 }]);

  const flat6 = getDesktopFanMetrics(6);
  assert.equal(flat6.length, 6);
  assert.ok(flat6.every((item) => item.rotateDeg === 0 && item.archPx === 0 && item.marginLeftPx === 0));

  const fan5 = getDesktopFanMetrics(5);
  assert.equal(fan5.length, 5);
  assert.ok(fan5[0].rotateDeg < 0);
  assert.equal(fan5[2].rotateDeg, 0);
  assert.equal(fan5[2].archPx, 0);
  assert.equal(fan5[0].rotateDeg, -fan5[4].rotateDeg);
  assert.equal(fan5[0].archPx, fan5[4].archPx);
  assert.ok(fan5[0].archPx > 0);
  assert.equal(fan5[0].marginLeftPx, 0);
  assert.ok(fan5[1].marginLeftPx < 0);
});

test('computeTrickCollectionVector glides toward actual winning seat and clamps cleanly for desktop and mobile', () => {
  const trickRect = { left: 500, top: 320, width: 200, height: 140 };
  const topLeftSeat = { left: 80, top: 40, width: 120, height: 80 };
  const bottomHumanSeat = { left: 520, top: 680, width: 200, height: 100 };

  const toTopLeft = computeTrickCollectionVector(topLeftSeat, trickRect, false, false);
  assert.ok(toTopLeft.x < -100, `expected leftward pull, got ${toTopLeft.x}`);
  assert.ok(toTopLeft.y < -100, `expected upward pull, got ${toTopLeft.y}`);
  assert.ok(Math.abs(toTopLeft.x) <= 280);
  assert.ok(toTopLeft.y >= -185);

  const toHuman = computeTrickCollectionVector(bottomHumanSeat, trickRect, true, false);
  assert.ok(toHuman.y > 100, `expected downward pull to human, got ${toHuman.y}`);
  assert.ok(toHuman.y <= 155);

  // Mobile clamps tighter
  const toTopLeftMobile = computeTrickCollectionVector(
    { left: -400, top: -400, width: 100, height: 80 },
    trickRect,
    false,
    true
  );
  assert.equal(toTopLeftMobile.x, -140);
  assert.equal(toTopLeftMobile.y, -115);

  // Null fallback
  assert.deepEqual(computeTrickCollectionVector(null, null, true), { x: 0, y: 68 });
  assert.deepEqual(computeTrickCollectionVector(null, null, false), { x: 0, y: -64 });
});

test('getCardFlightOrigin launches cards from throwing seat direction toward center trick', () => {
  const trickRect = { left: 500, top: 320, width: 200, height: 140 };
  const rightSeat = { left: 1020, top: 100, width: 140, height: 80 };
  const humanSeat = { left: 520, top: 660, width: 180, height: 90 };

  const fromRight = getCardFlightOrigin(rightSeat, trickRect, false, false);
  assert.ok(fromRight.x > 0 && fromRight.x <= 120);
  assert.ok(fromRight.y < 0 && fromRight.y >= -82);

  const fromHuman = getCardFlightOrigin(humanSeat, trickRect, true, false);
  assert.ok(fromHuman.y > 0 && fromHuman.y <= 82);

  // Fallback
  assert.deepEqual(getCardFlightOrigin(null, null, true), { x: 0, y: 42 });
  assert.deepEqual(getCardFlightOrigin(null, null, false), { x: 0, y: -36 });
});

import { getCenterTrickDragUiState, resolvePremoveConfirmationTransition } from './handHelpers';

test('getCenterTrickDragUiState avoids double borders and overlaps for empty vs occupied trick zones', () => {
  // Inactive when not dragging
  assert.deepEqual(
    getCenterTrickDragUiState({
      isDragging: false,
      isReadyToPlay: false,
      phase: 'PLAYING',
      tableTrickLength: 0,
      canPlayNow: true,
      canPremoveNow: false,
    }),
    { isActive: false, promptText: null, highlightTarget: 'none' }
  );

  // Empty table while playing: highlights ONLY empty_slot
  assert.deepEqual(
    getCenterTrickDragUiState({
      isDragging: true,
      isReadyToPlay: false,
      phase: 'PLAYING',
      tableTrickLength: 0,
      canPlayNow: true,
      canPremoveNow: false,
    }),
    {
      isActive: true,
      promptText: 'Trascina verso il banco',
      highlightTarget: 'empty_slot',
    }
  );

  assert.deepEqual(
    getCenterTrickDragUiState({
      isDragging: true,
      isReadyToPlay: true,
      phase: 'PLAYING',
      tableTrickLength: 0,
      canPlayNow: true,
      canPremoveNow: false,
    }),
    {
      isActive: true,
      promptText: 'Rilascia per giocare',
      highlightTarget: 'empty_slot',
    }
  );

  // Occupied table while premoving: highlights ONLY trick_zone with premove prompt
  assert.deepEqual(
    getCenterTrickDragUiState({
      isDragging: true,
      isReadyToPlay: false,
      phase: 'PLAYING',
      tableTrickLength: 2,
      canPlayNow: false,
      canPremoveNow: true,
    }),
    {
      isActive: true,
      promptText: 'Trascina per premove',
      highlightTarget: 'trick_zone',
    }
  );

  assert.deepEqual(
    getCenterTrickDragUiState({
      isDragging: true,
      isReadyToPlay: true,
      phase: 'TRICK_COMPLETE',
      tableTrickLength: 4,
      canPlayNow: false,
      canPremoveNow: true,
    }),
    {
      isActive: true,
      promptText: 'Rilascia per premove',
      highlightTarget: 'trick_zone',
    }
  );
});

test('resolvePremoveConfirmationTransition respects allowActiveTurnPremove during active turn pause', () => {
  const base = createMatch(
    [
      { id: 'h1', name: 'Capitano', isBot: false },
      { id: 'b1', name: 'Mozzo', isBot: true },
    ],
    { ...DEFAULT_BISCA_RULES, initialCards: 3 },
    () => 0.25
  );
  const b1 = submitDeclaration(base, base.players[base.turnIndex].id, 1);
  const playing = submitDeclaration(b1, b1.players[b1.turnIndex].id, 0);
  const active = playing.players[playing.turnIndex];
  const card = active.hand[0];

  // With allowActiveTurnPremove: true, queues premove without playing immediately
  const premoved = resolvePremoveConfirmationTransition({
    current: playing,
    actorId: active.id,
    cardId: card.id,
    expectedRound: playing.roundIndex,
    playDirectlyIfMyTurn: true,
    allowActiveTurnPremove: true,
  });
  assert.ok(premoved);
  assert.equal(premoved.mode, 'premoved');
  assert.equal(premoved.nextState.tableTrick.length, 0);
  assert.equal(premoved.nextState.premoves?.[0]?.playerId, active.id);
  assert.equal(premoved.nextState.premoves?.[0]?.cardId, card.id);

  // With allowActiveTurnPremove: false, plays directly on active turn
  const played = resolvePremoveConfirmationTransition({
    current: playing,
    actorId: active.id,
    cardId: card.id,
    expectedRound: playing.roundIndex,
    playDirectlyIfMyTurn: true,
    allowActiveTurnPremove: false,
  });
  assert.ok(played);
  assert.equal(played.mode, 'played');
  assert.equal(played.nextState.tableTrick.length, 1);
});






