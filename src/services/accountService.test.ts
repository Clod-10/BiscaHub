import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStoredAccountSession,
  extractAuthCallbackHash,
  getStoredAccountToken,
  getStoredAccountUser,
  saveAccountSession,
  saveCachedAccountUser,
} from './accountService';
import type { AuthUserSummary } from './accountProtocol';

test('extractAuthCallbackHash parses auth_code and auth_error cleanly and ignores unrelated hashes', () => {
  assert.deepEqual(extractAuthCallbackHash('#auth_code=abc123_XYZ'), { code: 'abc123_XYZ' });
  assert.deepEqual(extractAuthCallbackHash('auth_error=cancelled'), { error: 'cancelled' });
  assert.equal(extractAuthCallbackHash('#section-rules'), null);
  assert.equal(extractAuthCallbackHash(''), null);
});

test('account session storage caches token, nickname, and specialRules safely for offline play', () => {
  const store = new Map<string, string>();
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
    },
  };

  try {
    const sampleUser: AuthUserSummary = {
      id: 'usr_ivan_01',
      nickname: 'Ivan',
      nicknameChangedAt: 1700000000000,
      nextNicknameChangeAt: null,
      needsNickname: false,
      specialRules: ['legge_ivan_perpetua'],
      createdAt: 1700000000000,
    };

    saveAccountSession('tok_0123456789abcdef_secret', sampleUser);
    assert.equal(getStoredAccountToken(), 'tok_0123456789abcdef_secret');
    assert.deepEqual(getStoredAccountUser(), sampleUser);

    // Updating cached user preserves specialRules filtering
    saveCachedAccountUser({ ...sampleUser, nickname: 'CapitanIvan' });
    assert.equal(getStoredAccountUser()?.nickname, 'CapitanIvan');
    assert.deepEqual(getStoredAccountUser()?.specialRules, ['legge_ivan_perpetua']);

    clearStoredAccountSession();
    assert.equal(getStoredAccountToken(), null);
    assert.equal(getStoredAccountUser(), null);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});
