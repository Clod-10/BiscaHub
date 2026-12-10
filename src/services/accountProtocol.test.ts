import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  isSpecialRuleId,
  NICKNAME_CHANGE_COOLDOWN_DAYS,
  NICKNAME_CHANGE_COOLDOWN_MS,
  normalizeNicknameKey,
  validateNickname,
} from './accountProtocol';

test('validateNickname enforces 3-16 chars, allowed characters, and case-insensitive keys', () => {
  assert.equal(validateNickname('ab').ok, false);
  assert.equal(validateNickname('   ').ok, false);
  assert.equal(validateNickname('a'.repeat(17)).ok, false);
  assert.equal(validateNickname('Pirata<script>').ok, false);
  assert.equal(validateNickname(123).ok, false);

  const ok1 = validateNickname('  Capitano   Balù  ');
  assert.equal(ok1.ok, true);
  if (ok1.ok) {
    assert.equal(ok1.nickname, 'Capitano Balù');
    assert.equal(ok1.nicknameKey, 'capitano balù');
  }

  const ok2 = validateNickname('Ivan_99-PRO.1');
  assert.equal(ok2.ok, true);
  if (ok2.ok) {
    assert.equal(ok2.nickname, 'Ivan_99-PRO.1');
    assert.equal(ok2.nicknameKey, normalizeNicknameKey('ivan_99-pro.1'));
  }

  assert.equal(NICKNAME_CHANGE_COOLDOWN_DAYS, 30);
  assert.equal(NICKNAME_CHANGE_COOLDOWN_MS, 30 * 24 * 60 * 60 * 1000);
});

test('isSpecialRuleId accepts only known server special rules', () => {
  assert.equal(isSpecialRuleId('legge_ivan_perpetua'), true);
  assert.equal(isSpecialRuleId('infinite_lives'), false);
  assert.equal(isSpecialRuleId(null), false);
});
