import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildGoogleOAuthAuthorizeUrl,
  buildReturnRedirectUrl,
  isAllowedAuthReturnTo,
  sha256Hex,
  signOAuthState,
  verifyGoogleIdToken,
  verifyOAuthState,
  type GoogleJwk,
} from './googleAuth';
import { normalizeLeaderboardSortBy } from './accountStore';
import { validateOfflineStatsRequest } from './statsStore';

function toBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function createSignedTestJwt(
  privateKey: CryptoKey,
  header: Record<string, unknown>,
  payload: Record<string, unknown>
): Promise<string> {
  const enc = new TextEncoder();
  const h = toBase64Url(enc.encode(JSON.stringify(header)));
  const p = toBase64Url(enc.encode(JSON.stringify(payload)));
  const sigBuf = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', privateKey, enc.encode(`${h}.${p}`));
  const s = toBase64Url(new Uint8Array(sigBuf));
  return `${h}.${p}.${s}`;
}

describe('Google OIDC ID token verification & OAuth helpers', () => {
  it('cryptographically verifies valid RS256 Google ID tokens and rejects tampered, expired, or wrong-aud tokens', async () => {
    const keyPair = await crypto.subtle.generateKey(
      {
        name: 'RSASSA-PKCS1-v1_5',
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: 'SHA-256',
      },
      true,
      ['sign', 'verify']
    );
    const exportedPublic = (await crypto.subtle.exportKey('jwk', keyPair.publicKey)) as JsonWebKey;
    const testJwk: GoogleJwk = { ...exportedPublic, kid: 'test-kid-1', kty: 'RSA', alg: 'RS256' };
    const resolveJwk = async (kid: string) => (kid === 'test-kid-1' ? testJwk : null);

    const nowMs = 1_750_000_000_000;
    const nowSec = Math.floor(nowMs / 1000);
    const clientId = '1234567890-abc.apps.googleusercontent.com';

    const validToken = await createSignedTestJwt(
      keyPair.privateKey,
      { alg: 'RS256', kid: 'test-kid-1', typ: 'JWT' },
      {
        iss: 'https://accounts.google.com',
        aud: clientId,
        sub: '109283746501234567890',
        email: 'never-stored@example.com',
        name: 'Never Stored',
        iat: nowSec - 10,
        exp: nowSec + 3600,
      }
    );

    const verified = await verifyGoogleIdToken({
      idToken: validToken,
      expectedClientId: clientId,
      nowMs,
      resolveJwk,
    });
    assert.deepEqual(verified, { googleSub: '109283746501234567890' });

    // Tampered payload rejected
    const parts = validToken.split('.');
    const fakePayload = toBase64Url(
      new TextEncoder().encode(
        JSON.stringify({
          iss: 'https://accounts.google.com',
          aud: clientId,
          sub: '999999999999999999999',
          iat: nowSec - 10,
          exp: nowSec + 3600,
        })
      )
    );
    const tampered = await verifyGoogleIdToken({
      idToken: `${parts[0]}.${fakePayload}.${parts[2]}`,
      expectedClientId: clientId,
      nowMs,
      resolveJwk,
    });
    assert.equal(tampered, null);

    // Wrong audience rejected
    const wrongAud = await verifyGoogleIdToken({
      idToken: validToken,
      expectedClientId: 'other-client.apps.googleusercontent.com',
      nowMs,
      resolveJwk,
    });
    assert.equal(wrongAud, null);

    // Expired token rejected
    const expired = await verifyGoogleIdToken({
      idToken: validToken,
      expectedClientId: clientId,
      nowMs: nowMs + 4_000_000,
      resolveJwk,
    });
    assert.equal(expired, null);
  });

  it('signs/verifies OAuth state with HMAC, enforces returnTo allowlist, and sanitizes leaderboard sortBy', async () => {
    const secret = 'super-long-test-secret-for-biscahub-oauth-state-hmac-40chars';
    const nowMs = 1_750_000_000_000;
    const state = await signOAuthState({
      returnTo: 'https://biscahub.ai.studio',
      clientNonce: 'abcdef0123456789abcdef0123456789',
      secret,
      nowMs,
    });
    const ok = await verifyOAuthState({ state, secret, nowMs: nowMs + 5_000 });
    assert.deepEqual(ok, {
      returnTo: 'https://biscahub.ai.studio',
      clientNonce: 'abcdef0123456789abcdef0123456789',
    });

    assert.equal(
      await verifyOAuthState({ state: `${state}x`, secret, nowMs: nowMs + 5_000 }),
      null
    );
    assert.equal(
      await verifyOAuthState({ state, secret, nowMs: nowMs + 15 * 60 * 1000 }),
      null
    );

    assert.equal(isAllowedAuthReturnTo('https://biscahub.ai.studio'), true);
    assert.equal(
      isAllowedAuthReturnTo('https://ais-pre-njisdsqgo5exmlqk2e3rxa-267297260159.europe-west2.run.app'),
      true
    );
    assert.equal(isAllowedAuthReturnTo('biscahub://auth/callback'), true);
    assert.equal(isAllowedAuthReturnTo('http://localhost:3000'), true);
    // Strict closed allowlist: wildcards MUST be rejected!
    assert.equal(isAllowedAuthReturnTo('https://attacker.run.app'), false);
    assert.equal(isAllowedAuthReturnTo('https://attacker.ai.studio'), false);
    assert.equal(isAllowedAuthReturnTo('https://biscahub-evil.workers.dev'), false);
    assert.equal(isAllowedAuthReturnTo('https://evil.example.com'), false);
    assert.equal(isAllowedAuthReturnTo('javascript:alert(1)'), false);

    const authUrl = buildGoogleOAuthAuthorizeUrl({
      clientId: 'cid.apps.googleusercontent.com',
      redirectUri: 'https://biscahub-realtime.claudiomuzi1999.workers.dev/api/auth/google/callback',
      state,
    });
    assert.match(authUrl, /scope=openid(&|$)/);
    assert.doesNotMatch(authUrl, /email|profile/);

    assert.equal(
      buildReturnRedirectUrl('https://biscahub.ai.studio', 'abc123', 'abcdef0123456789abcdef0123456789'),
      'https://biscahub.ai.studio/#auth_code=abc123&auth_nonce=abcdef0123456789abcdef0123456789'
    );
    assert.equal(
      buildReturnRedirectUrl('biscahub://auth/callback', 'abc123'),
      'biscahub://auth/callback?code=abc123'
    );

    const hash = await sha256Hex('token-value');
    assert.equal(hash.length, 64);

    assert.equal(normalizeLeaderboardSortBy('elo'), 'elo');
    assert.equal(normalizeLeaderboardSortBy('exactBidRate'), 'exactBidRate');
    assert.equal(normalizeLeaderboardSortBy('badge:ivano'), 'badge:ivano');
    assert.equal(normalizeLeaderboardSortBy('elo; DROP TABLE users'), 'elo');

    // Offline stats validation
    assert.equal(validateOfflineStatsRequest({ gameType: 'poker', botDifficulty: 'difficile' }).ok, false);
    assert.equal(validateOfflineStatsRequest({ gameType: 'bisca', botDifficulty: 'godmode' }).ok, false);
    const validOffline = validateOfflineStatsRequest({
      gameType: 'bisca',
      botDifficulty: 'difficile',
      won: true,
      bisca: { roundsPlayed: 5, exactBids: 99, livesLost: 2 },
      badges: { re_dei_pirati: 1, 'INVALID BADGE!': 5 },
    });
    assert.equal(validOffline.ok, true);
    if (validOffline.ok) {
      assert.equal(validOffline.payload.bisca?.exactBids, 5); // clamped to roundsPlayed
      assert.deepEqual(validOffline.payload.badges, { re_dei_pirati: 1 });
    }
  });
});
