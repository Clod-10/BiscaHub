import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildAndroidAppIntentUrl,
  buildRoomInviteShareData,
  detectIsAndroidBrowser,
  detectIsIOSPlatform,
  extractRoomCodeFromUrl,
  getDownloadModalContent,
  PUBLIC_APP_ORIGIN,
  resolveShareableOrigin,
} from './pwaHelpers';

test('detectIsIOSPlatform identifies iPhone, iPad, iPod, and iPadOS desktop UA', () => {
  assert.equal(
    detectIsIOSPlatform(
      'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15'
    ),
    true
  );
  assert.equal(
    detectIsIOSPlatform(
      'Mozilla/5.0 (iPad; CPU OS 17_4 like Mac OS X) AppleWebKit/605.1.15'
    ),
    true
  );
  assert.equal(
    detectIsIOSPlatform(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      5
    ),
    true
  );
  assert.equal(
    detectIsIOSPlatform(
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      0
    ),
    false
  );
  assert.equal(
    detectIsIOSPlatform(
      'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36'
    ),
    false
  );
});

test('getDownloadModalContent keeps APK copy on non-iOS and swaps to Scarica + PWA instructions on iOS', () => {
  const androidContent = getDownloadModalContent(false, false);
  assert.equal(androidContent.triggerLabel, 'Scarica APK');
  assert.equal(androidContent.confirmTitle, 'Scaricare BiscApp?');
  assert.match(androidContent.confirmDescription, /BiscaHub\.apk/i);

  const iosShareContent = getDownloadModalContent(true, true);
  assert.equal(iosShareContent.triggerLabel, 'Scarica');
  assert.equal(iosShareContent.confirmTitle, 'Scaricare BiscApp?');
  assert.match(iosShareContent.confirmDescription, /schermata Home/i);
  assert.match(iosShareContent.doneDescription, /Aggiungi alla schermata Home/);

  const iosFallbackContent = getDownloadModalContent(true, false);
  assert.equal(iosFallbackContent.triggerLabel, 'Scarica');
  assert.match(iosFallbackContent.doneDescription, /Condividi/);
});

test('buildRoomInviteShareData builds clean invite URL and replaces APK localhost origin with public URL', () => {
  const share = buildRoomInviteShareData('https://biscahub.app/', 'A7K9P2');
  assert.equal(share.url, 'https://biscahub.app/?room=A7K9P2');
  assert.match(share.text, /A7K9P2/);
  assert.match(share.title, /BiscaHub/);

  const apkShare = buildRoomInviteShareData('https://localhost', 'A7K9P2');
  assert.equal(apkShare.url, `${PUBLIC_APP_ORIGIN}/?room=A7K9P2`);
  assert.equal(resolveShareableOrigin('capacitor://localhost'), PUBLIC_APP_ORIGIN);
});

test('extractRoomCodeFromUrl and buildAndroidAppIntentUrl handle web, custom scheme, and Android browser detection', () => {
  assert.equal(extractRoomCodeFromUrl('https://biscahub.app/?room=a7k9p2'), 'A7K9P2');
  assert.equal(extractRoomCodeFromUrl('biscahub://join?room=ROOM99'), 'ROOM99');
  assert.equal(extractRoomCodeFromUrl('biscahub://room/XYZ123'), 'XYZ123');
  assert.equal(extractRoomCodeFromUrl('https://biscahub.app/'), null);

  const intentUrl = buildAndroidAppIntentUrl('A7K9P2', 'https://biscahub.app/?room=A7K9P2');
  assert.match(intentUrl, /^intent:\/\/join\?room=A7K9P2#Intent;scheme=biscahub;package=com\.biscahub\.app;/);
  assert.match(intentUrl, /S\.browser_fallback_url=/);

  assert.equal(detectIsAndroidBrowser('Mozilla/5.0 (Linux; Android 14)', false, false), true);
  assert.equal(detectIsAndroidBrowser('Mozilla/5.0 (Linux; Android 14)', true, false), false);
  assert.equal(detectIsAndroidBrowser('Mozilla/5.0 (Linux; Android 14)', false, true), false);
  assert.equal(detectIsAndroidBrowser('Mozilla/5.0 (iPhone)', false, false), false);
});

