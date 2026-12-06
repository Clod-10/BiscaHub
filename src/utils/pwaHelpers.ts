export function detectIsIOSPlatform(
  userAgent: string,
  maxTouchPoints: number = 0
): boolean {
  const ua = userAgent.toLowerCase();
  if (/iphone|ipad|ipod/.test(ua)) {
    return true;
  }
  // iPadOS 13+ desktop-mode UA reports Macintosh with touch points > 1
  if (/macintosh/.test(ua) && maxTouchPoints > 1) {
    return true;
  }
  return false;
}

export interface DownloadModalContent {
  triggerLabel: string;
  confirmTitle: string;
  confirmDescription: string;
  doneTitle: string;
  doneDescription: string;
}

export function getDownloadModalContent(
  isIOS: boolean,
  iosShareTriggered: boolean
): DownloadModalContent {
  if (!isIOS) {
    return {
      triggerLabel: 'Scarica APK',
      confirmTitle: 'Scaricare BiscApp?',
      confirmDescription:
        'Vuoi scaricare l’ultima versione aggiornata di BiscaHub.apk per Android?',
      doneTitle: 'Download avviato!',
      doneDescription:
        'Grazie per aver scaricato BiscaHub! Controlla le notifiche del tuo browser per aprire e installare l’app.',
    };
  }

  return {
    triggerLabel: 'Scarica',
    confirmTitle: 'Scaricare BiscApp?',
    confirmDescription:
      'Vuoi installare la web app di BiscaHub sulla schermata Home del tuo iPhone o iPad?',
    doneTitle: iosShareTriggered ? 'Quasi fatto!' : 'Aggiungi alla schermata Home',
    doneDescription: iosShareTriggered
      ? 'Nel menu che si è aperto, scorri verso il basso e tocca «Aggiungi alla schermata Home» per completare l’installazione.'
      : 'Tocca il tasto Condividi nella barra di Safari e seleziona «Aggiungi alla schermata Home» per installare BiscaHub.',
  };
}

export const PUBLIC_APP_ORIGIN =
  'https://ais-pre-dwlakp6znj2gqekb6sm3rq-1029291837060.europe-west2.run.app';
export const ANDROID_APP_PACKAGE_ID = 'com.biscahub.app';

export function resolveShareableOrigin(origin: string): string {
  const trimmed = origin.trim().replace(/\/+$/, '');
  if (!trimmed) return PUBLIC_APP_ORIGIN;
  try {
    const parsed = new URL(trimmed);
    const hostname = parsed.hostname.toLowerCase();
    if (
      (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') ||
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '0.0.0.0' ||
      hostname === '::1'
    ) {
      return PUBLIC_APP_ORIGIN;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return PUBLIC_APP_ORIGIN;
  }
}

export interface RoomInviteShareData {
  title: string;
  text: string;
  url: string;
}

export function buildRoomInviteShareData(origin: string, roomCode: string): RoomInviteShareData {
  const cleanOrigin = resolveShareableOrigin(origin);
  const url = `${cleanOrigin}/?room=${encodeURIComponent(roomCode)}`;
  return {
    title: 'BiscaHub — Invito partita',
    text: `Unisciti alla mia ciurma su BiscaHub! Codice stanza: ${roomCode}`,
    url,
  };
}

export function extractRoomCodeFromUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const param = parsed.searchParams.get('room');
    if (param) {
      const clean = param.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      if (clean.length >= 4) return clean;
    }
    // Support biscahub://room/CODE or https://host/room/CODE
    const pathCombined =
      parsed.protocol === 'biscahub:' && parsed.hostname.toLowerCase() === 'room'
        ? parsed.pathname
        : parsed.pathname.startsWith('/room/')
          ? parsed.pathname.slice('/room/'.length)
          : '';
    if (pathCombined) {
      const candidate = pathCombined.replace(/^\/+/, '').split('/')[0] ?? '';
      const clean = candidate.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
      if (clean.length >= 4) return clean;
    }
  } catch {
    return null;
  }
  return null;
}

export function buildAndroidAppIntentUrl(roomCode: string, fallbackHttpUrl: string): string {
  const cleanCode = roomCode.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
  return `intent://join?room=${encodeURIComponent(cleanCode)}#Intent;scheme=biscahub;package=${ANDROID_APP_PACKAGE_ID};S.browser_fallback_url=${encodeURIComponent(fallbackHttpUrl)};end`;
}

export function detectIsAndroidBrowser(
  userAgent: string,
  isNativeCapacitor: boolean,
  isStandalone: boolean
): boolean {
  if (isNativeCapacitor || isStandalone) return false;
  return /android/i.test(userAgent);
}


