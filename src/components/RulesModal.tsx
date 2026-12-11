import React, { useEffect, useRef, useState } from 'react';
import { Award, BookOpen, Sparkles, Trophy, X } from 'lucide-react';
import {
  buildRoundSequence,
  PIRATE_AWARD_DEFINITIONS,
  type BiscaRules,
} from '../games/bisca/biscaEngine';
import {
  ADVANCED_BOT_ELO,
  INITIAL_ELO,
  LEADERBOARD_MIN_GAMES,
  RANKED_SOLO_MIN_BOTS,
} from '../services/accountProtocol';
import { ALL_RANKS } from '../data/deck';
import { InfinityPlusMark } from './InfinityPlusMark';
import { PirateCard } from './PirateCard';
import { SuitEmblem } from './SuitArtwork';

const SUITS_ORDER = ['denari', 'coppe', 'spade', 'bastoni'] as const;
const SUIT_TITLES: Record<(typeof SUITS_ORDER)[number], string> = {
  denari: 'Denari',
  coppe: 'Coppe',
  spade: 'Spade',
  bastoni: 'Bastoni',
};
const RANK_LABELS = ['1° Più forte', '2° Seme', '3° Seme', '4° Più debole'];

type RulesChapterId = 'gioco' | 'speciali' | 'elo' | 'badge';

const RULES_CHAPTERS: ReadonlyArray<{
  id: RulesChapterId;
  num: string;
  label: string;
  shortLabel: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'gioco', num: '1', label: 'Regole di Gioco', shortLabel: 'Gioco', Icon: BookOpen },
  { id: 'speciali', num: '2', label: 'Regole Speciali', shortLabel: 'Speciali', Icon: Sparkles },
  { id: 'elo', num: '3', label: 'Classifica & ELO', shortLabel: 'ELO', Icon: Trophy },
  { id: 'badge', num: '4', label: 'Badge Pirata', shortLabel: 'Badge', Icon: Award },
];

interface RulesModalProps {
  isOpen: boolean;
  onClose: () => void;
  rules: BiscaRules;
  playerCount?: number;
  perpetualIvanNickname?: string | null;
}

export const RulesModal: React.FC<RulesModalProps> = ({
  isOpen,
  onClose,
  rules,
  playerCount = 4,
  perpetualIvanNickname = null,
}) => {
  const [activeChapter, setActiveChapter] = useState<RulesChapterId>('gioco');
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setActiveChapter('gioco');
  }, [isOpen]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [activeChapter, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const sequence = buildRoundSequence(rules.initialCards, playerCount);
  const effectiveStart = sequence[0] ?? rules.initialCards;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rules-modal-title"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[88vh] flex flex-col rounded-xl bg-[#19120d] border border-[#d4a74a]/30 shadow-2xl p-4 sm:p-6 text-[#f5ecd8]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 pb-3.5 border-b border-white/10 shrink-0">
          <div>
            <h2 id="rules-modal-title" className="font-display text-2xl font-bold text-[#fdf8ec]">
              Codice dei Pirati
            </h2>
            <p className="text-xs text-[#cbbba0] mt-1">
              Inteso come regole vere e proprie, non come linee guida
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Chiudi regolamento"
            className="p-2 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Chapter Index Tabs */}
        <div
          role="tablist"
          aria-label="Capitoli del regolamento"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 py-3 border-b border-white/10 shrink-0"
        >
          {RULES_CHAPTERS.map(({ id, num, label, Icon }) => {
            const isActive = activeChapter === id;
            return (
              <button
                key={id}
                id={`rules-tab-${id}`}
                type="button"
                role="tab"
                aria-selected={isActive}
                aria-controls={`rules-panel-${id}`}
                onClick={() => setActiveChapter(id)}
                className={`flex items-center justify-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors cursor-pointer ${
                  isActive
                    ? 'bg-[#2b1e12] border-[#d4a74a] text-[#f5d078] shadow-sm'
                    : 'bg-[#110c09] border-white/10 text-[#cbbba0] hover:border-[#d4a74a]/40 hover:text-[#fdf8ec]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">
                  {num}. {label}
                </span>
              </button>
            );
          })}
        </div>

        {/* Active Chapter Body */}
        <div
          ref={bodyRef}
          id={`rules-panel-${activeChapter}`}
          role="tabpanel"
          aria-labelledby={`rules-tab-${activeChapter}`}
          className="flex-1 min-h-0 overflow-y-auto space-y-5 py-4 sm:py-5 pr-1 text-sm leading-relaxed text-[#e6dac3]"
        >
          {activeChapter === 'gioco' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.1 Obiettivo e Ciclo dei Round
                </h3>
                <p className="text-[#cbbba0]">
                  Con le impostazioni attuali, ogni pirata parte con {rules.initialLives}{' '}
                  {rules.initialLives === 1 ? 'vita' : 'vite'} e l’obiettivo è restare l’ultimo in
                  gioco. La partita prevede una serie di round nei quali il numero di carte
                  distribuite (e quindi di prese in palio) scende progressivamente da{' '}
                  {effectiveStart} fino a 1. Il round da una carta è giocato alla cieca: ciascuno
                  vede le carte degli avversari, ma non la propria. Concluso il round da una carta,
                  il ciclo riparte subito da {effectiveStart} carte e prosegue finché resta un solo
                  vincitore.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-2">
                  1.2 Gerarchia dei Semi e Valore delle Carte
                </h3>
                <p className="text-[#cbbba0] mb-3">
                  In ogni presa ciascun giocatore butta una carta senza alcun obbligo di rispondere
                  al seme giocato: vince la presa chi ha giocato la carta più forte e apre la mano
                  successiva. Il seme di grado superiore prevale sempre su qualsiasi carta di un
                  seme inferiore, indipendentemente dal valore numerico; a parità di seme vale
                  l’ordine riportato sotto.
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {SUITS_ORDER.map((suit, idx) => (
                    <div
                      key={suit}
                      className="flex items-center gap-2.5 rounded-lg bg-[#110c09] border border-white/10 px-3 py-2.5"
                    >
                      <SuitEmblem suit={suit} className="w-7 h-7 shrink-0" />
                      <div className="min-w-0">
                        <div className="font-semibold text-[#fdf8ec] text-xs">
                          {SUIT_TITLES[suit]}
                        </div>
                        <div className="text-[11px] text-[#b4a489]">{RANK_LABELS[idx]}</div>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="mt-4">
                  <div className="text-xs text-[#b4a489] mb-2">
                    Ordine di forza nello stesso seme (dalla più debole alla più forte):
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    {ALL_RANKS.map((r, idx) => (
                      <React.Fragment key={r}>
                        <PirateCard suit="coppe" rank={r} size="xs" />
                        {idx < ALL_RANKS.length - 1 && (
                          <span
                            className="text-xs font-mono-num text-[#a6957a]"
                            aria-hidden="true"
                          >
                            &lt;
                          </span>
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.3 Potere dell’Asso di Denari
                </h3>
                <p className="text-[#cbbba0]">
                  Chi gioca l’Asso di Denari decide al momento della giocata se attribuirgli valore
                  Massimo — vincendo la presa contro qualsiasi altra carta — oppure Minimo — cedendo
                  la presa anche alla carta più debole sul tavolo. Anche nel round alla cieca è
                  permesso scegliere tra valore Massimo e Minimo.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.4 Dichiarazioni, Perdita delle Vite e Spareggio Finale
                </h3>
                <p className="text-[#cbbba0]">
                  Prima di calare la prima carta di ogni round, a partire dal giocatore alla destra
                  del mazziere e procedendo in senso antiorario, ciascuno dichiara il numero esatto
                  di prese che conta di vincere in quel round. Al termine del round conserva
                  invariate le proprie vite solo chi centra esattamente la dichiarazione; per ogni
                  presa di scarto, in eccesso o in difetto, si perde una vita. Se tutti i giocatori
                  rimasti scendono a zero o meno vite nello stesso round (a Legge Ivan già usata o
                  disattivata), si confrontano le vite rimanenti anche in negativo: se c’è un solo
                  giocatore in testa vince subito la partita e gli altri si classificano in base
                  alle vite rimaste (a parimerito se uguali); se invece due o più giocatori
                  pareggiano in testa, chi ha meno vite viene eliminato e i giocatori in parità
                  continuano rigiocando con una vita.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.5 Limitazioni del Mazziere
                </h3>
                <p className="text-[#cbbba0]">
                  Nei round con due o più carte, la somma delle dichiarazioni non può mai coincidere
                  con il numero di prese in palio in quel round, altrimenti potrebbero salvarsi
                  tutti. Per garantire che almeno un giocatore commetta uno scarto e perda una vita,
                  il mazziere — essendo l’ultimo a parlare — non può chiamare il numero che
                  pareggerebbe il totale del round. Nel round alla cieca con una carta questo
                  divieto non si applica e il mazziere dichiara liberamente.
                </p>
              </section>
            </>
          )}

          {activeChapter === 'speciali' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.1 Legge Ivan
                </h3>
                <p className="text-[#cbbba0]">
                  Il primo giocatore a esaurire tutte le vite — oppure tutti i giocatori che
                  dovessero perdere l’ultima vita contemporaneamente nello stesso round — rientra
                  immediatamente in partita con una vita. Questa regola vale una sola volta per
                  partita e non si applica nelle partite iniziate con una sola vita a testa.
                </p>
              </section>

              <hr className="border-white/10" />

              <section data-testid="rules-legge-ivan-perpetual-note">
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5 inline-flex items-center gap-1.5">
                  <span>2.2 Legge Ivan</span>
                  <InfinityPlusMark className="h-[0.68em] w-auto" />
                </h3>
                <p className="text-[#cbbba0]">
                  Questa regola vale esclusivamente per Ivan
                  {perpetualIvanNickname ? ` (username: ${perpetualIvanNickname})` : ''},
                  contraddistinto al tavolo dal simbolo{' '}
                  <span className="inline-flex items-center align-middle">
                    <InfinityPlusMark className="h-[0.68em] w-auto" />
                  </span>{' '}
                  accanto al nome: finché la Legge Ivan è ancora attiva, se Ivan perde tutte le
                  vite da solo rientra in partita con una vita senza consumarla, potendo così
                  risorgere più volte nella stessa partita. Se invece esaurisce le vite nello
                  stesso round insieme ad almeno un altro giocatore, oppure se a perdere per primo
                  tutte le vite è un altro pirata, la Legge Ivan si consuma normalmente per tutti.
                  Come la versione classica, la Legge Ivan{' '}
                  <span className="inline-flex items-center align-middle">
                    <InfinityPlusMark className="h-[0.68em] w-auto" />
                  </span>{' '}
                  non si applica nelle partite iniziate con una sola vita a testa.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.3 Bonus Balù
                </h3>
                <p className="text-[#cbbba0]">
                  Se attivato nelle opzioni della stanza (disponibile solo con almeno due vite
                  iniziali e con più di due giocatori rimasti al tavolo), nel round alla cieca da
                  una carta permette a chi dichiara 1 e vince la presa di recuperare immediatamente
                  una vita, senza però superare il numero massimo di vite. Il bonus resta valido in
                  ogni round alla cieca finché al tavolo ci sono almeno tre giocatori.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.4 Vista Fantasma
                </h3>
                <p className="text-[#cbbba0]">
                  Se attivata nelle opzioni della stanza, consente a chi perde tutte le vite e viene
                  abbandonato sull’isola di sbirciare le mani dei pirati ancora in gioco fino al
                  termine della partita.
                </p>
              </section>
            </>
          )}

          {activeChapter === 'elo' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.1 Partite Classificate
                </h3>
                <p className="text-[#cbbba0]">
                  Una partita online è valida per l’ELO e le statistiche classificate quando al
                  tavolo ci sono almeno 2 giocatori loggati, oppure 1 giocatore loggato contro
                  almeno {RANKED_SOLO_MIN_BOTS} bot. Se nella stanza sono presenti bot, devono
                  essere tutti di livello Avanzato (valutati {ADVANCED_BOT_ELO} ELO); le partite
                  online con bot non Avanzati o con meno di {RANKED_SOLO_MIN_BOTS} bot Avanzati in
                  solitaria non incidono sull’ELO e vengono registrate nelle statistiche offline.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.2 Calcolo dell’ELO e Calibrazione
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni nuovo account parte da {INITIAL_ELO} ELO: si guadagnano o si perdono punti in
                  base al piazzamento finale e alla forza degli avversari, con peso maggiore nelle
                  partite con più vite e carte. Nelle prime {LEADERBOARD_MIN_GAMES} partite
                  classificate le fluttuazioni di rating sono più ampie per calibrare rapidamente il
                  tuo livello, poi si assestano progressivamente (e diventano ancora più stabili nei
                  gradi più alti). Un tetto massimo alle perdite e uno scudo legato alle
                  dichiarazioni esatte proteggono dalle partite sfortunate.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.3 Classifica Globale
                </h3>
                <p className="text-[#cbbba0]">
                  Dopo {LEADERBOARD_MIN_GAMES} partite online valide si entra nella Classifica
                  Globale, dove i giocatori sono ordinati in base al proprio rating ELO con grado
                  pirata, vittorie, statistiche e storico dei badge conquistati.
                </p>
              </section>
            </>
          )}

          {activeChapter === 'badge' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  4.1 Come Funzionano
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine della partita, nella classifica finale vengono assegnati dei badge
                  speciali che celebrano imprese, rimonte e beffe avvenute al tavolo. I badge
                  vengono salvati nelle statistiche dell’account e, quando un’impresa riesce più
                  volte nella stessa partita, mostrano anche il relativo moltiplicatore.
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-2.5">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  4.2 Legenda Completa
                </h3>
                <div className="rounded-lg bg-[#110c09] border border-white/10 p-3.5 space-y-2">
                  <dl className="space-y-1.5 text-xs leading-relaxed">
                    {PIRATE_AWARD_DEFINITIONS.map((def) => (
                      <div
                        key={def.id}
                        className="flex flex-col sm:flex-row sm:items-baseline gap-0.5 sm:gap-2"
                      >
                        <dt className="font-semibold text-[#f5d078] shrink-0 sm:min-w-[118px]">
                          {def.label}
                        </dt>
                        <dd className="text-[#cbbba0]">{def.description}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </section>
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex justify-end pt-3 border-t border-white/10 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-5 py-2.5 rounded-lg bg-[#d4a74a] text-[#140e09] font-semibold text-sm hover:bg-[#e4ba60] transition-colors cursor-pointer"
          >
            Chiudi
          </button>
        </div>
      </div>
    </div>
  );
};
