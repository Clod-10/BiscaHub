import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateLobbyRankedStatus } from './lobbyRankedStatus';

test('offline lobbies are never ranked regardless of bots or difficulty', () => {
  const status = evaluateLobbyRankedStatus({
    isOnline: false,
    botDifficulty: 'difficile',
    currentUserId: 'human-1',
    verifiedAccountsByUid: { 'human-1': 'acc-1' },
    players: [
      { id: 'human-1', isBot: false, accountUserId: 'acc-1' },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(status.isRanked, false);
  assert.equal(status.label, 'Partita non classificata');
  assert.match(status.detail, /offline/i);
});

test('online solo logged-in player requires at least 3 Avanzato bots', () => {
  const withTwoAdvancedBots = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
    ],
  });
  assert.equal(withTwoAdvancedBots.isRanked, false);
  assert.match(withTwoAdvancedBots.detail, /ne manca 1/i);

  const withThreeAdvancedBots = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(withThreeAdvancedBots.isRanked, true);
  assert.equal(withThreeAdvancedBots.label, 'Partita classificata');

  const withThreeIntermediateBots = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'intermedio',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(withThreeIntermediateBots.isRanked, false);
  assert.match(withThreeIntermediateBots.detail, /Avanzato o Maestro/i);
});

test('online match with 2 logged-in humans is ranked without bots or with Avanzato bots, unranked with non-Avanzato bots', () => {
  const twoHumansOnly = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'principiante',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
    ],
  });
  assert.equal(twoHumansOnly.isRanked, true);

  const twoHumansPlusIntermediateBot = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'intermedio',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
    ],
  });
  assert.equal(twoHumansPlusIntermediateBot.isRanked, false);

  const twoHumansPlusAdvancedBot = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
    ],
  });
  assert.equal(twoHumansPlusAdvancedBot.isRanked, true);
});

test('online match with 0 logged-in humans is never ranked and guest in ranked room gets sign-in reminder', () => {
  const guestsOnly = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'difficile',
    currentUserId: 'g1',
    players: [
      { id: 'g1', isBot: false },
      { id: 'g2', isBot: false },
    ],
  });
  assert.equal(guestsOnly.isRanked, false);
  assert.match(guestsOnly.detail, /loggato/i);

  const guestWithTwoLoggedHumans = evaluateLobbyRankedStatus({
    isOnline: true,
    botDifficulty: 'difficile',
    currentUserId: 'g1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'g1', isBot: false },
    ],
  });
  assert.equal(guestWithTwoLoggedHumans.isRanked, true);
  assert.match(guestWithTwoLoggedHumans.detail, /Accedi/i);
});

test('tressette_perdere ranked status enforces 4..8 seats and Avanzato bots cleanly', () => {
  const twoHumansTooFewForTressette = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'tressette_perdere',
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
    ],
  });
  assert.equal(twoHumansTooFewForTressette.isRanked, false);
  assert.match(twoHumansTooFewForTressette.detail, /almeno 4 giocatori/i);

  const twoHumansTwoAdvancedBots = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'tressette_perdere',
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
    ],
  });
  assert.equal(twoHumansTwoAdvancedBots.isRanked, true);

  const soloThreeAdvancedBots = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'tressette_perdere',
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(soloThreeAdvancedBots.isRanked, true);

  const soloThreeIntermediateBots = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'tressette_perdere',
    botDifficulty: 'intermedio',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(soloThreeIntermediateBots.isRanked, false);
  assert.match(soloThreeIntermediateBots.detail, /Avanzato o Maestro/i);

  const soloThreeMaestroBots = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'tressette_perdere',
    botDifficulty: 'maestro',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(soloThreeMaestroBots.isRanked, true);
});

test('Maestro bots enable ranked matches on bisca and tressette_perdere identically to Avanzato', () => {
  const soloTwoMaestroBisca = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'bisca',
    botDifficulty: 'maestro',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
    ],
  });
  assert.equal(soloTwoMaestroBisca.isRanked, false);
  assert.match(soloTwoMaestroBisca.detail, /ne manca 1/i);

  const soloThreeMaestroBisca = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'bisca',
    botDifficulty: 'maestro',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
    ],
  });
  assert.equal(soloThreeMaestroBisca.isRanked, true);
  assert.match(soloThreeMaestroBisca.detail, /3 bot Maestro/i);

  const twoHumansOneMaestroBisca = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'bisca',
    botDifficulty: 'maestro',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
    ],
  });
  assert.equal(twoHumansOneMaestroBisca.isRanked, true);
  assert.match(twoHumansOneMaestroBisca.detail, /con bot Maestro/i);

  const twoHumansTwoMaestroTressette = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'tressette_perdere',
    botDifficulty: 'maestro',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
    ],
  });
  assert.equal(twoHumansTwoMaestroTressette.isRanked, true);
  assert.match(twoHumansTwoMaestroTressette.detail, /con bot Maestro/i);
});

test('briscola_chiamata ranked status enforces exact 5 seats and Avanzato/Maestro bots', () => {
  const fourPlayersNotEnough = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'briscola_chiamata',
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
    ],
  });
  assert.equal(fourPlayersNotEnough.isRanked, false);
  assert.match(fourPlayersNotEnough.detail, /esattamente 5 giocatori/i);

  const soloFourAdvancedBots = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'briscola_chiamata',
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
      { id: 'bot-4', isBot: true },
    ],
  });
  assert.equal(soloFourAdvancedBots.isRanked, true);

  const soloFourMaestroBots = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'briscola_chiamata',
    botDifficulty: 'maestro',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
      { id: 'bot-4', isBot: true },
    ],
  });
  assert.equal(soloFourMaestroBots.isRanked, true);
  assert.match(soloFourMaestroBots.detail, /4 bot Maestro/i);

  const sixPlayersTooMany = evaluateLobbyRankedStatus({
    isOnline: true,
    gameType: 'briscola_chiamata',
    botDifficulty: 'difficile',
    currentUserId: 'u1',
    verifiedAccountsByUid: { u1: 'acc-1', u2: 'acc-2' },
    players: [
      { id: 'u1', isBot: false },
      { id: 'u2', isBot: false },
      { id: 'bot-1', isBot: true },
      { id: 'bot-2', isBot: true },
      { id: 'bot-3', isBot: true },
      { id: 'bot-4', isBot: true },
    ],
  });
  assert.equal(sixPlayersTooMany.isRanked, false);
  assert.match(sixPlayersTooMany.detail, /Massimo 5 giocatori/i);
});

