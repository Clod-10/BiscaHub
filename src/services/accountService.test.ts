import test from 'node:test';
import assert from 'node:assert/strict';
import {
  clearStoredAccountSession,
  consumeAndVerifyOAuthClientNonce,
  createAndStoreOAuthClientNonce,
  extractAuthCallbackHash,
  getStoredAccountToken,
  getStoredAccountUser,
  saveAccountSession,
  saveCachedAccountUser,
} from './accountService';
import type { AuthUserSummary } from './accountProtocol';

test('extractAuthCallbackHash parses auth_code, auth_nonce, and auth_error cleanly', () => {
  assert.deepEqual(extractAuthCallbackHash('#auth_code=abc123_XYZ&auth_nonce=nonce_0123456789abcdef'), {
    code: 'abc123_XYZ',
    nonce: 'nonce_0123456789abcdef',
  });
  assert.deepEqual(extractAuthCallbackHash('#auth_code=abc123_XYZ'), { code: 'abc123_XYZ' });
  assert.deepEqual(extractAuthCallbackHash('auth_error=cancelled'), { error: 'cancelled' });
  assert.equal(extractAuthCallbackHash('#section-rules'), null);
  assert.equal(extractAuthCallbackHash(''), null);
});

test('account session storage caches token, nickname, and specialRules safely for offline play and verifies OAuth CSRF nonce', () => {
  const store = new Map<string, string>();
  const sessStore = new Map<string, string>();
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
    sessionStorage: {
      getItem: (k: string) => sessStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        sessStore.set(k, v);
      },
      removeItem: (k: string) => {
        sessStore.delete(k);
      },
    },
  };

  try {
    // OAuth CSRF nonce: valid once, rejects missing/forged/replayed nonces
    const nonce = createAndStoreOAuthClientNonce();
    assert.ok(nonce.length >= 16);
    assert.equal(consumeAndVerifyOAuthClientNonce('wrong_nonce_value'), false);
    // Consumed on attempt, so replay fails
    const nonce2 = createAndStoreOAuthClientNonce();
    assert.equal(consumeAndVerifyOAuthClientNonce(nonce2), true);
    assert.equal(consumeAndVerifyOAuthClientNonce(nonce2), false);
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

    // Updating cached user preserves specialRules filtering and optional isCreator flag
    saveCachedAccountUser({ ...sampleUser, nickname: 'CapitanIvan', isCreator: true });
    assert.equal(getStoredAccountUser()?.nickname, 'CapitanIvan');
    assert.deepEqual(getStoredAccountUser()?.specialRules, ['legge_ivan_perpetua']);
    assert.equal(getStoredAccountUser()?.isCreator, true);

    saveCachedAccountUser({ ...sampleUser, nickname: 'CapitanIvan', isCreator: false });
    assert.equal(getStoredAccountUser()?.isCreator, undefined);

    clearStoredAccountSession();
    assert.equal(getStoredAccountToken(), null);
    assert.equal(getStoredAccountUser(), null);
  } finally {
    (globalThis as { window?: unknown }).window = prevWindow;
  }
});
