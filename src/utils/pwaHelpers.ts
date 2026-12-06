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

export interface RoomInviteShareData {
  title: string;
  text: string;
  url: string;
}

export function buildRoomInviteShareData(origin: string, roomCode: string): RoomInviteShareData {
  const cleanOrigin = origin.replace(/\/+$/, '');
  const url = `${cleanOrigin}/?room=${encodeURIComponent(roomCode)}`;
  return {
    title: 'BiscaHub — Invito partita',
    text: `Unisciti alla mia ciurma su BiscaHub! Codice stanza: ${roomCode}`,
    url,
  };
}

