import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ADVANCED_BOT_ELO,
  BOT_DIFFICULTY_ELO,
  buildBiscaMatchPlayerStats,
  computeExpectedPairwiseScore,
  computeMatchLuckWeight,
  computePairwiseEloUpdates,
  ELO_LEGEND_K_FACTOR,
  ELO_LOGISTIC_SCALE,
  ELO_MASTER_K_FACTOR,
  ELO_MAX_LUCK_BRAKE,
  ELO_MAX_SINGLE_MATCH_LOSS,
  ELO_MAX_SKILL_SHIELD,
  ELO_PLACEMENT_GAMES,
  ELO_PLACEMENT_K_FACTOR,
  ELO_PLACEMENT_MAX_LOSS,
  ELO_VARIANCE_FLOOR,
  evaluateEloMilestoneCelebration,
  formatEloMilestoneMessage,
  getEloTier,
  getHighestPirateTitleCode,
  getBotDifficultyElo,
  getLifetimePirateTitle,
  getPirateTitleByCode,
  GOD_BOT_THEORETICAL_ELO,
  INITIAL_ELO,
  isRankedBotDifficulty,
  MAESTRO_BOT_ELO_BY_GAME,
  PIRATE_TITLES,
  resolvePlayerBaseKFactor,
  resolvePlayerMaxSingleMatchLoss,
} from './elo';
import {
  createMatch,
  DEFAULT_BISCA_RULES,
  type BiscaMatchState,
} from './bisca/biscaEngine';

test('ELO scale constants align with 3000 theoretical ceiling and calibrated bot anchors', () => {
  assert.equal(INITIAL_ELO, 1000);
  assert.equal(BOT_DIFFICULTY_ELO.principiante, 1000);
  assert.equal(BOT_DIFFICULTY_ELO.intermedio, 1500);
  assert.equal(BOT_DIFFICULTY_ELO.difficile, 2000);
  assert.equal(ADVANCED_BOT_ELO, 2000);
  assert.equal(GOD_BOT_THEORETICAL_ELO, 3000);
  assert.equal(ELO_LOGISTIC_SCALE, 800);
  assert.equal(ELO_VARIANCE_FLOOR, 0.12);

  // Symmetry & card-variance floor checks
  assert.equal(computeExpectedPairwiseScore(1200, 1200), 0.5);
  const eLow = computeExpectedPairwiseScore(1200, 2000);
  const eHigh = computeExpectedPairwiseScore(2000, 1200);
  assert.ok(Math.abs(eLow + eHigh - 1) < 1e-12, 'expected scores must remain strictly symmetric');
  assert.ok(eLow > 0.18 && eLow < 0.20, `expected 1200 vs 2000 pairwise ~0.189, got ${eLow}`);
});

test('computePairwiseEloUpdates: 2-player established equal ELO win/loss is zero-sum (+16 / -16) and ties are 0', () => {
  const winLoss = computePairwiseEloUpdates([
    { id: 'u1', elo: INITIAL_ELO, rank: 1, isBot: false, gamesPlayed: 20 },
    { id: 'u2', elo: INITIAL_ELO, rank: 2, isBot: false, gamesPlayed: 20 },
  ]);
  assert.equal(winLoss.u1.delta, 16);
  assert.equal(winLoss.u2.delta, -16);
  assert.equal(winLoss.u1.newElo, 1016);
  assert.equal(winLoss.u2.newElo, 984);

  const tie = computePairwiseEloUpdates([
    { id: 'u1', elo: INITIAL_ELO, rank: 1, isBot: false, gamesPlayed: 20 },
    { id: 'u2', elo: INITIAL_ELO, rank: 1, isBot: false, gamesPlayed: 20 },
  ]);
  assert.equal(tie.u1.delta, 0);
  assert.equal(tie.u2.delta, 0);
});

test('computePairwiseEloUpdates: dynamic K-factor tapers smoothly over first 20 games and stabilizes Master/Legend tiers', () => {
  assert.equal(ELO_PLACEMENT_GAMES, 20);
  // Game 1 (gamesPlayed=0) starts at K=64 and smoothly decreases every game down to K=32 at game 20 (gamesPlayed=19)
  assert.equal(resolvePlayerBaseKFactor(1200, 0), ELO_PLACEMENT_K_FACTOR);
  assert.equal(resolvePlayerBaseKFactor(1200, 19), 32);
  assert.equal(resolvePlayerBaseKFactor(1200, 20), 32);
  assert.equal(resolvePlayerMaxSingleMatchLoss(0), ELO_PLACEMENT_MAX_LOSS);
  assert.equal(resolvePlayerMaxSingleMatchLoss(19), ELO_MAX_SINGLE_MATCH_LOSS);
  assert.equal(resolvePlayerMaxSingleMatchLoss(20), ELO_MAX_SINGLE_MATCH_LOSS);
  for (let g = 1; g < ELO_PLACEMENT_GAMES; g++) {
    assert.ok(
      resolvePlayerBaseKFactor(1200, g) < resolvePlayerBaseKFactor(1200, g - 1),
      `expected K to decrease strictly from game ${g} to ${g + 1}`
    );
    assert.ok(
      resolvePlayerMaxSingleMatchLoss(g) < resolvePlayerMaxSingleMatchLoss(g - 1),
      `expected maxLoss to decrease strictly from game ${g} to ${g + 1}`
    );
  }
  assert.equal(resolvePlayerBaseKFactor(2250, 30), ELO_MASTER_K_FACTOR);
  assert.equal(resolvePlayerBaseKFactor(2650, 50), ELO_LEGEND_K_FACTOR);

  // First ranked game (gamesPlayed=0) gets full K=64 (+32 on equal 1v1 win, capped at -28 on loss)
  const game1 = computePairwiseEloUpdates([
    { id: 'u1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 0 },
    { id: 'u2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 0 },
  ]);
  assert.equal(game1.u1.delta, 32);
  assert.equal(game1.u2.delta, -ELO_PLACEMENT_MAX_LOSS);

  // Mid-calibration (game 10, gamesPlayed=9) sits cleanly between game 1 (+32) and game 20 (+16)
  const game10 = computePairwiseEloUpdates([
    { id: 'u1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 9 },
    { id: 'u2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 9 },
  ]);
  assert.ok(game10.u1.delta > 16 && game10.u1.delta < 32, `unexpected mid-calibration delta: ${game10.u1.delta}`);

  // Game 20 (gamesPlayed=19) reaches normal established K=32 (+16 / -16)
  const game20 = computePairwiseEloUpdates([
    { id: 'u1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 19 },
    { id: 'u2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 19 },
  ]);
  assert.equal(game20.u1.delta, 16);
  assert.equal(game20.u2.delta, -16);

  // Legend players (2600+) get K=16 (+8 / -8 on equal 1v1)
  const legend = computePairwiseEloUpdates([
    { id: 'u1', elo: 2700, rank: 1, isBot: false, gamesPlayed: 80 },
    { id: 'u2', elo: 2700, rank: 2, isBot: false, gamesPlayed: 80 },
  ]);
  assert.equal(legend.u1.delta, 8);
  assert.equal(legend.u2.delta, -8);
});

test('computeMatchLuckWeight and luck-adjusted ELO dampen short high-luck matches and reward deep skill matches', () => {
  // Default Bisca (3 lives, 5 cards) is exact neutral 1.00
  assert.equal(computeMatchLuckWeight({ initialLives: 3, initialCards: 5 }), 1);
  assert.equal(computeMatchLuckWeight(undefined), 1);

  // Short high-luck match (1 life, 3 cards) clamps to 0.60x
  const shortWeight = computeMatchLuckWeight({ initialLives: 1, initialCards: 3 });
  assert.equal(shortWeight, 0.6);

  // Deep skill match (5 lives, 8 cards) scales up above 1.20x
  const deepWeight = computeMatchLuckWeight({ initialLives: 5, initialCards: 8 });
  assert.ok(deepWeight > 1.2 && deepWeight <= 1.25, `unexpected deepWeight: ${deepWeight}`);

  const shortRes = computePairwiseEloUpdates(
    [
      { id: 'u1', elo: 1400, rank: 1, isBot: false, gamesPlayed: 20 },
      { id: 'u2', elo: 1400, rank: 2, isBot: false, gamesPlayed: 20 },
    ],
    { luckContext: { initialLives: 1, initialCards: 3 } }
  );
  const stdRes = computePairwiseEloUpdates(
    [
      { id: 'u1', elo: 1400, rank: 1, isBot: false, gamesPlayed: 20 },
      { id: 'u2', elo: 1400, rank: 2, isBot: false, gamesPlayed: 20 },
    ],
    { luckContext: { initialLives: 3, initialCards: 5 } }
  );
  const deepRes = computePairwiseEloUpdates(
    [
      { id: 'u1', elo: 1400, rank: 1, isBot: false, gamesPlayed: 20 },
      { id: 'u2', elo: 1400, rank: 2, isBot: false, gamesPlayed: 20 },
    ],
    { luckContext: { initialLives: 5, initialCards: 8 } }
  );

  assert.equal(shortRes.u1.delta, 10);
  assert.equal(stdRes.u1.delta, 16);
  assert.ok(deepRes.u1.delta > stdRes.u1.delta && deepRes.u1.delta <= 20);
  assert.ok(Number.isInteger(shortRes.u1.newElo) && Number.isInteger(shortRes.u1.delta));
  assert.ok(Number.isInteger(deepRes.u1.newElo) && Number.isInteger(deepRes.u1.delta));
});

test('computePairwiseEloUpdates: multi-player with Avanzato bots (2000) rewards beating stronger bots', () => {
  const res = computePairwiseEloUpdates([
    { id: 'u1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 20 },
    { id: 'u2', elo: 1200, rank: 3, isBot: false, gamesPlayed: 20 },
    { id: 'bot1', elo: ADVANCED_BOT_ELO, rank: 2, isBot: true },
    { id: 'bot2', elo: ADVANCED_BOT_ELO, rank: 4, isBot: true },
  ]);
  assert.equal('bot1' in res, false);
  assert.equal('bot2' in res, false);
  assert.ok(Number.isInteger(res.u1.newElo) && Number.isInteger(res.u1.delta));
  assert.ok(Number.isInteger(res.u2.newElo) && Number.isInteger(res.u2.delta));
  // u1 beat u2 (1200) and 2 Avanzato bots (2000) -> strong gain (~+23)
  assert.ok(res.u1.delta >= 21 && res.u1.delta <= 25, `unexpected u1 delta: ${res.u1.delta}`);
  // u2 (1200) beat one 2000 bot -> breaks even / tiny gain finishing 3rd (~+1)
  assert.ok(res.u2.delta >= 0 && res.u2.delta <= 3, `unexpected u2 delta: ${res.u2.delta}`);

  // Finishing last behind 1200 human and two 2000 bots loses moderate ELO (not catastrophic, ~-9)
  const lastPlace = computePairwiseEloUpdates([
    { id: 'u1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 20 },
    { id: 'u2', elo: 1200, rank: 4, isBot: false, gamesPlayed: 20 },
    { id: 'bot1', elo: ADVANCED_BOT_ELO, rank: 2, isBot: true },
    { id: 'bot2', elo: ADVANCED_BOT_ELO, rank: 3, isBot: true },
  ]);
  assert.ok(Number.isInteger(lastPlace.u2.newElo) && Number.isInteger(lastPlace.u2.delta));
  assert.ok(lastPlace.u2.delta <= -7 && lastPlace.u2.delta >= -11, `unexpected lastPlace delta: ${lastPlace.u2.delta}`);

  // Pure-bot solo table (humanShare === 0) disables asymmetric skill shield so bots cannot be farmed
  const soloVsBotsBadBids = computePairwiseEloUpdates([
    { id: 'u1', elo: 1600, rank: 4, isBot: false, gamesPlayed: 30, performanceScore: 0.3 },
    { id: 'b1', elo: ADVANCED_BOT_ELO, rank: 1, isBot: true },
    { id: 'b2', elo: ADVANCED_BOT_ELO, rank: 2, isBot: true },
    { id: 'b3', elo: ADVANCED_BOT_ELO, rank: 3, isBot: true },
  ]);
  const soloVsBotsGoodBids = computePairwiseEloUpdates([
    { id: 'u1', elo: 1600, rank: 4, isBot: false, gamesPlayed: 30, performanceScore: 0.85 },
    { id: 'b1', elo: ADVANCED_BOT_ELO, rank: 1, isBot: true },
    { id: 'b2', elo: ADVANCED_BOT_ELO, rank: 2, isBot: true },
    { id: 'b3', elo: ADVANCED_BOT_ELO, rank: 3, isBot: true },
  ]);
  assert.equal(soloVsBotsBadBids.u1.delta, soloVsBotsGoodBids.u1.delta);
});

test('getEloTier maps all One Piece pirate ELO brackets cleanly (<1200 / 1200 / 1500 / 1800 / 2200 / 2600 / 3000+)', () => {
  assert.equal(getEloTier(750).label, 'Mozzo');
  assert.equal(getEloTier(1000).label, 'Mozzo');
  assert.equal(getEloTier(1199).label, 'Mozzo');
  assert.equal(getEloTier(1200).label, 'Bucaniere');
  assert.equal(getEloTier(1499).label, 'Bucaniere');
  assert.equal(getEloTier(1500).label, 'Supernova');
  assert.equal(getEloTier(1799).label, 'Supernova');
  assert.equal(getEloTier(1800).label, 'Flotta dei 7');
  assert.equal(getEloTier(2199).label, 'Flotta dei 7');
  assert.equal(getEloTier(2200).label, 'Ammiraglio');
  assert.equal(getEloTier(2599).label, 'Ammiraglio');
  assert.equal(getEloTier(2600).label, 'Imperatore');
  assert.equal(getEloTier(2999).label, 'Imperatore');
  assert.equal(getEloTier(3000).label, 'Re dei Pirati');
  assert.equal(getEloTier(3450).label, 'Re dei Pirati');
  assert.equal(PIRATE_TITLES.length, 4);
});

test('lifetime pirate titles & milestone celebration only trigger on first-time peak breakthroughs', () => {
  assert.equal(getLifetimePirateTitle(1799), null);
  assert.equal(getLifetimePirateTitle(1800)?.code, 'F7');
  assert.equal(getLifetimePirateTitle(2199)?.code, 'F7');
  assert.equal(getLifetimePirateTitle(2200)?.code, 'AMM');
  assert.equal(getLifetimePirateTitle(2599)?.code, 'AMM');
  assert.equal(getLifetimePirateTitle(2600)?.code, 'IMP');
  assert.equal(getLifetimePirateTitle(2999)?.code, 'IMP');
  assert.equal(getLifetimePirateTitle(3000)?.code, 'GDR');
  assert.equal(getLifetimePirateTitle(3500)?.code, 'GDR');
  assert.equal(getHighestPirateTitleCode([1350, 1790]), null);
  assert.equal(getHighestPirateTitleCode([1350, 2220, 1850]), 'AMM');

  // Crossing 1100 from 1000 triggers a plain +100 milestone (still Mozzo)
  const m1100 = evaluateEloMilestoneCelebration({
    oldElo: 1085,
    newElo: 1108,
    previousPeakElo: 1090,
  });
  assert.ok(m1100);
  assert.equal(m1100.milestoneElo, 1100);
  assert.equal(m1100.title, null);

  // Crossing 1200 triggers Bucaniere base rank promotion
  const m1200 = evaluateEloMilestoneCelebration({
    oldElo: 1188,
    newElo: 1206,
    previousPeakElo: 1192,
  });
  assert.ok(m1200);
  assert.equal(m1200.milestoneElo, 1200);
  assert.equal(m1200.title, null);

  // Crossing 1300 for the first time triggers a plain +100 milestone (still Bucaniere)
  const m1300 = evaluateEloMilestoneCelebration({
    oldElo: 1285,
    newElo: 1304,
    previousPeakElo: 1292,
  });
  assert.ok(m1300);
  assert.equal(m1300.milestoneElo, 1300);
  assert.equal(m1300.title, null);

  // Crossing 1500 triggers Supernova base rank promotion
  const m1500 = evaluateEloMilestoneCelebration({
    oldElo: 1488,
    newElo: 1506,
    previousPeakElo: 1492,
  });
  assert.ok(m1500);
  assert.equal(m1500.milestoneElo, 1500);
  assert.equal(m1500.title, null);

  // Re-crossing 1300 after dropping from a previous peak of 1340 must NOT re-trigger
  const repeat1300 = evaluateEloMilestoneCelebration({
    oldElo: 1285,
    newElo: 1308,
    previousPeakElo: 1340,
  });
  assert.equal(repeat1300, null);

  // Crossing 1800 for the first time unlocks F7 title + 1800 milestone
  const unlockF7 = evaluateEloMilestoneCelebration({
    oldElo: 1790,
    newElo: 1806,
    previousPeakElo: 1795,
  });
  assert.ok(unlockF7);
  assert.equal(unlockF7.milestoneElo, 1800);
  assert.equal(unlockF7.title?.code, 'F7');

  // Crossing 2200 unlocks AMM, 2600 unlocks IMP, 3000 unlocks GDR
  const unlockAmm = evaluateEloMilestoneCelebration({
    oldElo: 2190,
    newElo: 2208,
    previousPeakElo: 2195,
  });
  assert.equal(unlockAmm?.title?.code, 'AMM');
  assert.equal(unlockAmm?.milestoneElo, 2200);

  const unlockImp = evaluateEloMilestoneCelebration({
    oldElo: 2592,
    newElo: 2604,
    previousPeakElo: 2596,
  });
  assert.equal(unlockImp?.title?.code, 'IMP');
  assert.equal(unlockImp?.milestoneElo, 2600);

  const unlockGdr = evaluateEloMilestoneCelebration({
    oldElo: 2990,
    newElo: 3006,
    previousPeakElo: 2995,
  });
  assert.equal(unlockGdr?.title?.code, 'GDR');
  assert.equal(unlockGdr?.milestoneElo, 3000);

  // Above 3000, no extra title exists; crossing 3100 triggers a plain +100 milestone
  const over3000 = evaluateEloMilestoneCelebration({
    oldElo: 3092,
    newElo: 3105,
    previousPeakElo: 3096,
  });
  assert.ok(over3000);
  assert.equal(over3000.kind, 'milestone');
  assert.equal(over3000.milestoneElo, 3100);
  assert.equal(over3000.title, null);

  // Crossing 1800 again after already unlocking F7 (peak 1850) must NOT re-trigger
  const repeatF7 = evaluateEloMilestoneCelebration({
    oldElo: 1788,
    newElo: 1812,
    previousPeakElo: 1850,
  });
  assert.equal(repeatF7, null);
});

test('formatEloMilestoneMessage adapts Italian articles for titles, new base tiers, and intermediate +100 milestones', () => {
  assert.equal(
    formatEloMilestoneMessage({ title: getPirateTitleByCode('F7'), newElo: 1805 }),
    'Congratulazioni! Hai raggiunto quota 1800 ELO per la prima volta, hai sbloccato il titolo di membro della Flotta dei 7!'
  );
  assert.equal(
    formatEloMilestoneMessage({ title: getPirateTitleByCode('AMM'), newElo: 2210 }),
    'Congratulazioni! Hai raggiunto quota 2200 ELO per la prima volta, hai sbloccato il titolo di Ammiraglio!'
  );
  assert.equal(
    formatEloMilestoneMessage({ title: getPirateTitleByCode('IMP'), newElo: 2604 }),
    'Congratulazioni! Hai raggiunto quota 2600 ELO per la prima volta, hai sbloccato il titolo di Imperatore!'
  );
  assert.equal(
    formatEloMilestoneMessage({ title: getPirateTitleByCode('GDR'), newElo: 3008 }),
    'Congratulazioni! Hai raggiunto quota 3000 ELO per la prima volta, hai sbloccato il titolo di Re dei Pirati!'
  );

  // Exact tier-entry milestones announce the newly achieved base pirate rank
  assert.equal(
    formatEloMilestoneMessage({ reachedMilestoneElo: 1200, newElo: 1208 }),
    'Congratulazioni! Hai raggiunto quota 1200 ELO per la prima volta, sei diventato un Bucaniere!'
  );
  assert.equal(
    formatEloMilestoneMessage({ reachedMilestoneElo: 1500, newElo: 1506 }),
    'Congratulazioni! Hai raggiunto quota 1500 ELO per la prima volta, sei diventato una Supernova!'
  );

  // Intermediate +100 milestones inside an already-held rank do NOT repeat "sei diventato ..."
  for (const milestone of [1100, 1300, 1400, 1600, 1700, 1900, 2000, 2100, 2300, 2400, 2500, 2700, 2800, 2900, 3100]) {
    assert.equal(
      formatEloMilestoneMessage({ reachedMilestoneElo: milestone, newElo: milestone + 5 }),
      `Congratulazioni! Hai raggiunto quota ${milestone} ELO per la prima volta!`
    );
  }
});

test('computePairwiseEloUpdates: single remaining human yields delta 0, respects floor, and has no upper cap above 3000', () => {
  const solo = computePairwiseEloUpdates([
    { id: 'u1', elo: 1250, rank: 1, isBot: false, gamesPlayed: 15 },
  ]);
  assert.equal(solo.u1.delta, 0);
  assert.equal(solo.u1.newElo, 1250);

  const floored = computePairwiseEloUpdates([
    { id: 'u1', elo: 105, rank: 2, isBot: false, gamesPlayed: 15 },
    { id: 'u2', elo: 105, rank: 1, isBot: false, gamesPlayed: 15 },
  ]);
  assert.equal(floored.u1.newElo, 100);

  // No upper ceiling: winning at 3000 (even vs 1200 or future 3200+ bots) rises freely past 3000
  const uncappedVs1200 = computePairwiseEloUpdates([
    { id: 'g', elo: GOD_BOT_THEORETICAL_ELO, rank: 1, isBot: false, gamesPlayed: 100 },
    { id: 'o', elo: 1200, rank: 2, isBot: false, gamesPlayed: 100 },
  ]);
  assert.ok(uncappedVs1200.g.newElo > GOD_BOT_THEORETICAL_ELO);
  assert.ok(uncappedVs1200.g.delta >= 1);

  const uncappedVsBossBot = computePairwiseEloUpdates([
    { id: 'g', elo: 3000, rank: 1, isBot: false, gamesPlayed: 100 },
    { id: 'boss', elo: 3200, rank: 2, isBot: true },
  ]);
  assert.ok(uncappedVsBossBot.g.newElo >= 3008);
  assert.equal(getEloTier(uncappedVsBossBot.g.newElo).label, 'Re dei Pirati');
});

test('anti-bad-luck ELO: favorite softening, exact-bid skill shield, loss cap, and rank monotonicity', () => {
  // 2100 favorite finishing last vs three 1200 friends is capped at -18 (not crushed by -30)
  const favLastBadBids = computePairwiseEloUpdates([
    { id: 'fav', elo: 2100, rank: 4, isBot: false, gamesPlayed: 30, performanceScore: 0.3 },
    { id: 'f1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 30 },
    { id: 'f2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 30 },
    { id: 'f3', elo: 1200, rank: 3, isBot: false, gamesPlayed: 30 },
  ]);
  assert.equal(favLastBadBids.fav.delta, -ELO_MAX_SINGLE_MATCH_LOSS);

  // Same unlucky 4th place, but with 85% exact bids -> exact-bid skill shield reduces loss significantly
  const favLastGoodBids = computePairwiseEloUpdates([
    { id: 'fav', elo: 2100, rank: 4, isBot: false, gamesPlayed: 30, performanceScore: 0.85 },
    { id: 'f1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 30 },
    { id: 'f2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 30 },
    { id: 'f3', elo: 1200, rank: 3, isBot: false, gamesPlayed: 30 },
  ]);
  assert.ok(
    favLastGoodBids.fav.delta > favLastBadBids.fav.delta && favLastGoodBids.fav.delta < 0,
    `expected skill shield to soften loss, got ${favLastGoodBids.fav.delta} vs ${favLastBadBids.fav.delta}`
  );

  // Strict rank monotonicity for a 2100 favorite across ranks 1..5 vs four 1200 opponents
  const deltasByRank: number[] = [];
  for (let rank = 1; rank <= 5; rank++) {
    const others = [1, 2, 3, 4, 5].filter((r) => r !== rank);
    const res = computePairwiseEloUpdates([
      { id: 'fav', elo: 2100, rank, isBot: false, gamesPlayed: 30 },
      ...others.map((r, idx) => ({ id: `o${idx}`, elo: 1200, rank: r, isBot: false, gamesPlayed: 30 })),
    ]);
    deltasByRank.push(res.fav.delta);
  }
  assert.ok(deltasByRank[0] >= 1, 'sole 1st place earns at least +1 below 3000');
  assert.equal(deltasByRank[1], 0, '2nd place out of 5 as favorite is protected from negative delta');
  for (let i = 1; i < deltasByRank.length; i++) {
    assert.ok(
      deltasByRank[i] <= deltasByRank[i - 1],
      `monotonicity violated at rank ${i + 1}: ${deltasByRank.join(', ')}`
    );
  }

  // Symmetric table-relative luck brake & chaotic-table neutrality (25% / 25%)
  assert.equal(ELO_MAX_SKILL_SHIELD, 0.25);
  assert.equal(ELO_MAX_LUCK_BRAKE, 0.25);

  // Lucky winner (30% exact bids) vs table averaging 60% -> gain trimmed by 25% (+16 -> +12)
  const luckyWin = computePairwiseEloUpdates([
    { id: 'lucky', elo: 1200, rank: 1, isBot: false, gamesPlayed: 30, performanceScore: 0.30 },
    { id: 'p2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 30, performanceScore: 0.60 },
    { id: 'p3', elo: 1200, rank: 3, isBot: false, gamesPlayed: 30, performanceScore: 0.60 },
    { id: 'p4', elo: 1200, rank: 4, isBot: false, gamesPlayed: 30, performanceScore: 0.60 },
  ]);
  assert.equal(luckyWin.lucky.delta, 12);

  // Chaotic match where everyone only hit 35% exact bids -> winner gets full +16 (no unfair penalty)
  const chaoticWin = computePairwiseEloUpdates([
    { id: 'w', elo: 1200, rank: 1, isBot: false, gamesPlayed: 30, performanceScore: 0.35 },
    { id: 'p2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 30, performanceScore: 0.35 },
    { id: 'p3', elo: 1200, rank: 3, isBot: false, gamesPlayed: 30, performanceScore: 0.35 },
    { id: 'p4', elo: 1200, rank: 4, isBot: false, gamesPlayed: 30, performanceScore: 0.35 },
  ]);
  assert.equal(chaoticWin.w.delta, 16);
  assert.equal(chaoticWin.p4.delta, -16);
});

test('buildBiscaMatchPlayerStats extracts exact bids, lives lost, ranks, and badge counts', () => {
  const base = createMatch(
    [
      { id: 'p1', name: 'Alice', isBot: false },
      { id: 'p2', name: 'Bob', isBot: false },
    ],
    DEFAULT_BISCA_RULES,
    () => 0.5
  );
  const finished: BiscaMatchState = {
    ...base,
    phase: 'GAME_OVER',
    winnerIds: ['p1'],
    players: [
      { ...base.players[0], id: 'p1', name: 'Alice', lives: 2, eliminated: false },
      { ...base.players[1], id: 'p2', name: 'Bob', lives: 0, eliminated: true },
    ],
    awardEvents: [
      { kind: 'attonnato', playerId: 'p2', roundNumber: 1 },
      { kind: 'attonnato', playerId: 'p2', roundNumber: 2 },
      { kind: 'serpente', playerId: 'p1', roundNumber: 1 },
    ],
    history: [
      {
        roundNumber: 1,
        cardsCount: 3,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          {
            playerId: 'p1',
            name: 'Alice',
            declared: 2,
            won: 2,
            livesDelta: 0,
            livesAfter: 3,
            eliminatedNow: false,
            revivedByLeggeIvan: false,
          },
          {
            playerId: 'p2',
            name: 'Bob',
            declared: 0,
            won: 2,
            livesDelta: -2,
            livesAfter: 1,
            eliminatedNow: false,
            revivedByLeggeIvan: false,
          },
        ],
      },
      {
        roundNumber: 2,
        cardsCount: 2,
        isBlind: false,
        leggeIvanTriggered: false,
        results: [
          {
            playerId: 'p1',
            name: 'Alice',
            declared: 1,
            won: 2,
            livesDelta: -1,
            livesAfter: 2,
            eliminatedNow: false,
            revivedByLeggeIvan: false,
          },
          {
            playerId: 'p2',
            name: 'Bob',
            declared: 1,
            won: 0,
            livesDelta: -1,
            livesAfter: 0,
            eliminatedNow: true,
            revivedByLeggeIvan: false,
          },
        ],
      },
    ],
  };

  const rows = buildBiscaMatchPlayerStats(finished);
  const p1 = rows.find((r) => r.playerId === 'p1')!;
  const p2 = rows.find((r) => r.playerId === 'p2')!;

  assert.equal(p1.rank, 1);
  assert.equal(p1.isWinner, true);
  assert.equal(p1.roundsPlayed, 2);
  assert.equal(p1.exactBids, 1);
  assert.equal(p1.livesLost, 1);
  assert.equal(p1.badges.re_dei_pirati, 1);
  assert.equal(p1.badges.serpiente, 1);

  assert.equal(p2.rank, 2);
  assert.equal(p2.isWinner, false);
  assert.equal(p2.roundsPlayed, 2);
  assert.equal(p2.exactBids, 0);
  assert.equal(p2.livesLost, 3);
  assert.equal(p2.badges.attonnato, 2);
});

test('ELO guards: no asymmetric loss-cap inflation in pure solo-bot games, no synthetic 0.55 luck brake, and finite ELO fallback', () => {
  // 1. Pure solo-bot match (humanShare === 0): losing at high ELO vs 1200 bots is NOT artificially capped at -18,
  //    preventing asymmetric upward ELO farming inflation over repeated bot games.
  const highVsBotsLoss = computePairwiseEloUpdates([
    { id: 'hero', elo: 2100, rank: 4, isBot: false, gamesPlayed: 40 },
    { id: 'b1', elo: 1200, rank: 1, isBot: true },
    { id: 'b2', elo: 1200, rank: 2, isBot: true },
    { id: 'b3', elo: 1200, rank: 3, isBot: true },
  ]);
  const highVsHumansLoss = computePairwiseEloUpdates([
    { id: 'hero', elo: 2100, rank: 4, isBot: false, gamesPlayed: 40 },
    { id: 'h1', elo: 1200, rank: 1, isBot: false, gamesPlayed: 40 },
    { id: 'h2', elo: 1200, rank: 2, isBot: false, gamesPlayed: 40 },
    { id: 'h3', elo: 1200, rank: 3, isBot: false, gamesPlayed: 40 },
  ]);
  // Against humans, loss cap (-18) still protects the favorite
  assert.ok(highVsHumansLoss.hero.delta >= -18);
  // Against bots only, loss reflects real Elo risk (stricter than human-table cap)
  assert.ok(highVsBotsLoss.hero.delta < -18);

  // 2. Luck brake must NOT penalize a winner when no opponent reported a performanceScore (otherPerfCount === 0)
  const winWithNoOppPerf = computePairwiseEloUpdates([
    { id: 'a', elo: 1200, rank: 1, isBot: false, gamesPlayed: 30, performanceScore: 0.2 },
    { id: 'b', elo: 1200, rank: 2, isBot: false, gamesPlayed: 30 },
  ]);
  const winWithoutAnyPerf = computePairwiseEloUpdates([
    { id: 'a', elo: 1200, rank: 1, isBot: false, gamesPlayed: 30 },
    { id: 'b', elo: 1200, rank: 2, isBot: false, gamesPlayed: 30 },
  ]);
  assert.equal(winWithNoOppPerf.a.delta, winWithoutAnyPerf.a.delta);

  // 3. Non-finite ELO inputs gracefully fall back to INITIAL_ELO without producing NaN
  const nanSafe = computePairwiseEloUpdates([
    { id: 'a', elo: Number.NaN, rank: 1, isBot: false, gamesPlayed: 10 },
    { id: 'b', elo: Number.POSITIVE_INFINITY, rank: 2, isBot: false, gamesPlayed: 10 },
  ]);
  assert.equal(Number.isFinite(nanSafe.a.newElo), true);
  assert.equal(Number.isFinite(nanSafe.b.newElo), true);
  assert.equal(nanSafe.a.oldElo, 1000);
  assert.equal(nanSafe.b.oldElo, 1000);
});

test('computeMatchLuckWeight scales Tressette targetScore cleanly around default 71 = 1.00', () => {
  assert.equal(computeMatchLuckWeight({ tressetteTargetScore: 71 }), 1);
  assert.equal(computeMatchLuckWeight({ tressetteTargetScore: 31 }), 0.72);
  assert.equal(computeMatchLuckWeight({ tressetteTargetScore: 51 }), 0.86);
  assert.equal(computeMatchLuckWeight({ tressetteTargetScore: 101 }), 1.15);
  assert.ok(
    computeMatchLuckWeight({ tressetteTargetScore: 31 }) <
      computeMatchLuckWeight({ tressetteTargetScore: 51 }) &&
      computeMatchLuckWeight({ tressetteTargetScore: 51 }) <
        computeMatchLuckWeight({ tressetteTargetScore: 71 }) &&
      computeMatchLuckWeight({ tressetteTargetScore: 71 }) <
        computeMatchLuckWeight({ tressetteTargetScore: 101 })
  );
});

test('computeMatchLuckWeight scales Briscola targetScore cleanly around default 4 = 1.00', () => {
  assert.equal(computeMatchLuckWeight({ briscolaTargetScore: 3 }), 0.85);
  assert.equal(computeMatchLuckWeight({ briscolaTargetScore: 4 }), 1);
  assert.equal(computeMatchLuckWeight({ briscolaTargetScore: 5 }), 1.1);
  assert.equal(computeMatchLuckWeight({ briscolaTargetScore: 6 }), 1.2);
  assert.ok(
    computeMatchLuckWeight({ briscolaTargetScore: 3 }) <
      computeMatchLuckWeight({ briscolaTargetScore: 4 }) &&
      computeMatchLuckWeight({ briscolaTargetScore: 4 }) <
        computeMatchLuckWeight({ briscolaTargetScore: 5 }) &&
      computeMatchLuckWeight({ briscolaTargetScore: 5 }) <
        computeMatchLuckWeight({ briscolaTargetScore: 6 })
  );
});

test('Maestro difficulty is ranked-eligible and uses calibrated per-game ELO anchors', () => {
  assert.equal(BOT_DIFFICULTY_ELO.maestro, 2400);
  assert.equal(MAESTRO_BOT_ELO_BY_GAME.bisca, 2400);
  assert.equal(MAESTRO_BOT_ELO_BY_GAME.tressette_perdere, 2400);
  assert.ok(BOT_DIFFICULTY_ELO.maestro > ADVANCED_BOT_ELO);
  assert.equal(getBotDifficultyElo('principiante', 'bisca'), 1000);
  assert.equal(getBotDifficultyElo('intermedio', 'tressette_perdere'), 1500);
  assert.equal(getBotDifficultyElo('difficile', 'bisca'), ADVANCED_BOT_ELO);
  assert.equal(getBotDifficultyElo('maestro', 'bisca'), MAESTRO_BOT_ELO_BY_GAME.bisca);
  assert.equal(
    getBotDifficultyElo('maestro', 'tressette_perdere'),
    MAESTRO_BOT_ELO_BY_GAME.tressette_perdere
  );
  assert.ok(MAESTRO_BOT_ELO_BY_GAME.bisca > ADVANCED_BOT_ELO);
  assert.ok(MAESTRO_BOT_ELO_BY_GAME.tressette_perdere > ADVANCED_BOT_ELO);

  assert.equal(isRankedBotDifficulty('principiante'), false);
  assert.equal(isRankedBotDifficulty('intermedio'), false);
  assert.equal(isRankedBotDifficulty('difficile'), true);
  assert.equal(isRankedBotDifficulty('maestro'), true);
});
