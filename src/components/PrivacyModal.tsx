import React, { useEffect } from 'react';
import { ShieldCheck, X } from 'lucide-react';
import type { CreatorPublicIdentity } from '../services/accountProtocol';
import { CreatorEmblem } from './VerifiedAccountBadge';

interface PrivacyModalProps {
  isOpen: boolean;
  onClose: () => void;
  creator?: CreatorPublicIdentity | null;
  onOpenCreatorProfile?: (userId: string) => void;
}

export const PrivacyModal: React.FC<PrivacyModalProps> = ({
  isOpen,
  onClose,
  creator = null,
  onOpenCreatorProfile,
}) => {
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="privacy-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[88vh] overflow-y-auto rounded-xl bg-[#19120d] border border-[#d4a74a]/30 shadow-2xl p-6 text-[#f5ecd8] animate-modal-panel">
        <div className="flex items-start justify-between gap-4 pb-4 border-b border-white/10">
          <div className="flex items-center gap-2.5">
            <ShieldCheck className="w-5 h-5 text-[#d4a74a] shrink-0" />
            <h2 id="privacy-modal-title" className="font-display text-xl sm:text-2xl font-bold text-[#fdf8ec]">
              Informativa Privacy e Note Legali
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi informativa privacy"
            className="p-2 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="space-y-4 py-5 text-sm leading-relaxed text-[#e6dac3]">
          <section>
            <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
              1. Natura e Proprietà Intellettuale
            </h3>
            <p className="text-[#cbbba0]">
              BiscaHub è un progetto amatoriale gratuito e privo di qualsiasi scopo di lucro (non contiene pubblicità, abbonamenti, vendite o meccanismi di monetizzazione). I nomi e i riferimenti grafici ispirati a personaggi od opere note hanno carattere esclusivamente parodistico e ricreativo: questo sito non è affiliato, sponsorizzato né approvato dai rispettivi titolari dei diritti, ai quali appartengono tutti i marchi eventualmente richiamati.
            </p>
          </section>

          <hr className="border-white/10" />

          <section>
            <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
              2. Dati Personali, Uso Anonimo e Account Google Opzionale
            </h3>
            <p className="text-[#cbbba0]">
              Il sito e l’app possono essere usati liberamente da anonimi senza alcuna registrazione: in questo caso viene generato localmente solo un identificativo tecnico anonimo e una chiave di riconnessione sul dispositivo.
            </p>
            <p className="text-[#cbbba0] mt-2">
              Se scegli facoltativamente di accedere con Google (tramite Google Identity Services su web/PWA o Google Credential Manager nativo su app Android) per salvare profilo, statistiche online/offline, storico e picco ELO, titoli pirata, lista amici e badge, BiscaHub memorizza sul database Cloudflare D1 esclusivamente l’identificativo tecnico numerico di Google, il nickname che scegli tu (modificabile liberamente una volta dopo la creazione e poi ogni 7 giorni), l’eventuale avatar pirata in-app scelto da te (modificabile fino a 3 volte ogni 24 ore), i dati di gioco (incluso lo storico delle ultime partite classificate e le relazioni di amicizia approvate o in attesa) e l’hash cifrato della sessione di accesso. Il tuo nome reale, la tua email e la foto del tuo account Google non vengono mai richiesti, salvati né mostrati. Puoi disconnetterti o eliminare definitivamente il tuo account e tutti i dati associati (statistiche, storico ELO, amicizie, token push e voci nel registro birre) in qualsiasi momento dalla schermata Profilo (quando non sei in una stanza online).
            </p>
            <p className="text-[#cbbba0] mt-2">
              La visita al profilo del Creator registra inoltre in un registro goliardico dedicato il nickname (o il nome inserito da ospite) e il conteggio delle birre promesse; per gli ospiti anonimi viene conservato temporaneamente solo un hash crittografico non reversibile dell’indirizzo IP (mai l’IP in chiaro) per limitare l’invio a 3 notifiche ogni 24 ore.
            </p>
          </section>

          <hr className="border-white/10" />

          <section>
            <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
              3. Cookie e Memoria Locale del Dispositivo
            </h3>
            <p className="text-[#cbbba0]">
              BiscaHub non utilizza cookie di profilazione, analytics pubblicitari o sistemi di tracciamento di terze parti. Sul dispositivo vengono salvate esclusivamente preferenze tecniche locali (<code className="text-[#e7c97f]">localStorage</code>, <code className="text-[#e7c97f]">sessionStorage</code> e, su app Android, <code className="text-[#e7c97f]">SharedPreferences</code>) strettamente funzionali all’esperienza di gioco: tema del tavolo e dorso carte, impostazioni audio/vibrazione e notifiche, identificativo anonimo, token di sessione dell’eventuale account Google e codice dell’ultima stanza per permettere il rientro rapido.
            </p>
          </section>

          <hr className="border-white/10" />

          <section>
            <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
              4. Sincronizzazione Online, Notifiche Push e Aggiornamenti App
            </h3>
            <p className="text-[#cbbba0]">
              Le modalità multiplayer si appoggiano a stanze effimere in tempo reale su infrastruttura Cloudflare Workers (Durable Objects e WebSocket) esclusivamente per trasmettere lo stato delle carte, le dichiarazioni, la chat temporanea e le reazioni rapide tra i partecipanti collegati al medesimo codice stanza. Le stanze vengono eliminate automaticamente dopo 10 minuti di inattività, mentre i profili facoltativi e le classifiche globali sono archiviati su Cloudflare D1.
            </p>
            <p className="text-[#cbbba0] mt-2">
              Sull’app Android, se autorizzi le notifiche, viene utilizzato Google Firebase Cloud Messaging (FCM) con il solo token tecnico del dispositivo (associato anche al tuo account Google, se hai effettuato l’accesso, e rimosso per quel dispositivo al logout o del tutto all’eliminazione dell’account) per avvisarti quando inizia la partita, tocca a te, la ciurma suona la campana, ricevi menzioni/reazioni in chat oppure — anche fuori da una stanza — quando ricevi richieste di amicizia, inviti al tavolo da amici o notifiche goliardiche del profilo Creator (puoi disattivarle in qualsiasi momento dall’icona campanella in app o dalle impostazioni Android). Inoltre l’app Android consulta l’API pubblica di GitHub Releases per verificare la disponibilità di nuove versioni APK. Non vengono effettuati incroci di dati, profilazioni né cessioni a terzi per finalità commerciali.
            </p>
          </section>

          <hr className="border-white/10" />

          <section>
            <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
              5. Richieste di Rimozione o Adeguamento
            </h3>
            <p className="text-[#cbbba0]">
              Qualora un legittimo titolare di diritti di copyright o marchio ritenesse che un nome, un’illustrazione o un riferimento debba essere rimosso o modificato, può inviare segnalazione tramite la piattaforma di hosting per consentirne l’immediata rimozione o sostituzione.
            </p>
          </section>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-white/10">
          {creator && onOpenCreatorProfile ? (
            <button
              type="button"
              data-testid="privacy-creator-signature"
              onClick={() => onOpenCreatorProfile(creator.userId)}
              className="inline-flex items-center gap-1.5 text-xs text-[#b4a489] hover:text-[#f5d078] transition-colors cursor-pointer"
            >
              <span>Creato da</span>
              <CreatorEmblem size="xs" />
              <span className="font-semibold text-[#f5d078] underline underline-offset-4 decoration-[#d4a74a]/45 hover:decoration-[#f5d078]/85">
                {creator.nickname}
              </span>
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e4ba60] transition-colors cursor-pointer ml-auto"
          >
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
};
