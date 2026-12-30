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
import {
  APP_DISPLAY_VERSION_FALLBACK,
  compareAppVersions,
  formatAppDisplayVersion,
  formatDownloadProgressText,
  formatUpdateBytes,
  isRemoteReleaseNewer,
  LATEST_APK_DOWNLOAD_URL,
  parseLatestApkReleaseInfo,
} from './appUpdate';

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
  assert.equal(
    resolveShareableOrigin('https://ais-pre-abc123.europe-west2.run.app'),
    PUBLIC_APP_ORIGIN
  );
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

test('appUpdate compares versions, parses GitHub release metadata, and gates newer APK prompts', () => {
  assert.equal(compareAppVersions('1.0.12', '1.0.9'), 1);
  assert.equal(compareAppVersions('v1.0.10', '1.0.10'), 0);
  assert.equal(compareAppVersions('1.0.4', '1.1.0'), -1);

  const parsed = parseLatestApkReleaseInfo({
    tag_name: 'latest',
    name: 'BiscaHub APK v1.0.25',
    body: 'Ultima versione APK Android. [version:1.0.25] [versionCode:7771234]',
    published_at: '2026-12-06T20:00:00Z',
    assets: [
      {
        name: 'BiscaHub.apk',
        browser_download_url: LATEST_APK_DOWNLOAD_URL,
      },
    ],
  });
  assert.ok(parsed);
  assert.equal(parsed.version, '1.0.25');
  assert.equal(parsed.buildCode, 7771234);
  assert.equal(parsed.downloadUrl, LATEST_APK_DOWNLOAD_URL);

  assert.equal(isRemoteReleaseNewer('1.0.24', 7771000, parsed), true);
  assert.equal(isRemoteReleaseNewer('1.0.25', 7771234, parsed), false);
  assert.equal(isRemoteReleaseNewer('1.0.25', 7771000, parsed), true);
  assert.equal(isRemoteReleaseNewer('1.0.26', 7772000, parsed), false);
  assert.equal(isRemoteReleaseNewer('0.0.0', null, parsed), false);

  assert.equal(formatUpdateBytes(0), '0 MB');
  assert.equal(formatUpdateBytes(512 * 1024), '0.5 MB');
  assert.equal(formatUpdateBytes(12 * 1024 * 1024), '12.0 MB');
  assert.equal(formatDownloadProgressText(0, -1, 0), 'Connessione al server...');
  assert.equal(formatDownloadProgressText(2 * 1024 * 1024, -1, 0), '2.0 MB scaricati');
  assert.equal(
    formatDownloadProgressText(6 * 1024 * 1024, 12 * 1024 * 1024, 50),
    '50% · 6.0 MB / 12.0 MB'
  );

  assert.equal(formatAppDisplayVersion(null, null), `v${APP_DISPLAY_VERSION_FALLBACK}`);
  assert.equal(formatAppDisplayVersion('0.0.0', null), `v${APP_DISPLAY_VERSION_FALLBACK}`);
  assert.equal(formatAppDisplayVersion('1.8.42', null), 'v1.8.42');
  assert.equal(formatAppDisplayVersion('1.8.42', 'v1.8.45'), 'v1.8.45');
  assert.equal(formatAppDisplayVersion('v1.8.10', '0.0.0'), 'v1.8.10');
});


