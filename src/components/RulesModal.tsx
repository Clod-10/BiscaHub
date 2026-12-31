import React, { useEffect, useRef, useState } from 'react';
import { Award, BookOpen, Sparkles, Trophy, X } from 'lucide-react';
import {
  buildRoundSequence,
  DEFAULT_BISCA_RULES,
  PIRATE_AWARD_DEFINITIONS,
  type BiscaRules,
} from '../games/bisca/biscaEngine';
import {
  DEFAULT_TRESSETTE_RULES,
  TRESSETTE_AWARD_DEFINITIONS,
  type TressetteRules,
} from '../games/tressette/tressetteEngine';
import {
  BRISCOLA_AWARD_DEFINITIONS,
  DEFAULT_BRISCOLA_RULES,
  type BriscolaRules,
} from '../games/briscola/briscolaEngine';
import {
  GAME_CATALOG,
  isPlayableGameType,
  PLAYABLE_GAME_TYPES,
  shouldShowGameSelector,
  type GameType,
} from '../games/gameTypes';
import {
  isBiscaRules,
  isBriscolaRules,
  isTressetteRules,
  type RealtimeGameRules,
} from '../services/realtimeProtocol';
import {
  ADVANCED_BOT_ELO,
  INITIAL_ELO,
  LEADERBOARD_MIN_GAMES,
  MAESTRO_BOT_ELO_BY_GAME,
  RANKED_SOLO_MIN_BOTS,
} from '../services/accountProtocol';
import { ALL_RANKS, type Rank } from '../data/deck';
import { ELO_PLACEMENT_GAMES, type PirateTitleCode } from '../games/elo';
import { InfinityPlusMark } from './InfinityPlusMark';
import { PirateCard } from './PirateCard';
import { SuitEmblem } from './SuitArtwork';
import {
  PirateTitleTag,
  VerifiedAccountBadge,
} from './VerifiedAccountBadge';

const RULES_BASE_RANKS: ReadonlyArray<{ label: string; range: string }> = [
  { label: 'Mozzo', range: '< 1200 ELO' },
  { label: 'Bucaniere', range: '1200 – 1499 ELO' },
  { label: 'Supernova', range: '1500 – 1799 ELO' },
];

const RULES_LIFETIME_TITLES: ReadonlyArray<{
  code: PirateTitleCode;
  label: string;
  range: string;
}> = [
  { code: 'F7', label: 'Flotta dei 7', range: '1800+ ELO' },
  { code: 'AMM', label: 'Ammiraglio', range: '2200+ ELO' },
  { code: 'IMP', label: 'Imperatore', range: '2600+ ELO' },
  { code: 'GDR', label: 'Re dei Pirati', range: '3000+ ELO' },
];

const SUITS_ORDER = ['denari', 'coppe', 'spade', 'bastoni'] as const;
const SUIT_TITLES: Record<(typeof SUITS_ORDER)[number], string> = {
  denari: 'Denari',
  coppe: 'Coppe',
  spade: 'Spade',
  bastoni: 'Bastoni',
};
const RANK_LABELS = ['1° Più forte', '2° Seme', '3° Seme', '4° Più debole'];

const TRESSETTE_STRENGTH_ORDER: readonly Rank[] = [4, 5, 6, 7, 8, 9, 10, 1, 2, 3];

const BRISCOLA_STRENGTH_ORDER: readonly Rank[] = [2, 4, 5, 6, 7, 8, 9, 10, 3, 1];

const BRISCOLA_POINT_ROWS: ReadonlyArray<{ card: string; pts: string }> = [
  { card: 'Asso (carico)', pts: '11 punti' },
  { card: 'Tre (carico)', pts: '10 punti' },
  { card: 'Re', pts: '4 punti' },
  { card: 'Cavallo', pts: '3 punti' },
  { card: 'Fante', pts: '2 punti' },
  { card: '7 · 6 · 5 · 4 · 2', pts: '0 punti' },
];

const TRESSETTE_DECK_ROWS: ReadonlyArray<{ players: string; cards: string; note: string }> = [
  { players: '4 giocatori', cards: '10 carte', note: 'Mazzo intero da 40' },
  { players: '5 giocatori', cards: '8 carte', note: 'Mazzo intero da 40' },
  { players: '6 giocatori', cards: '6 carte', note: 'Senza i quattro 4' },
  { players: '7 giocatori', cards: '5 carte', note: 'Senza i quattro 4 + un 5 scoperto' },
  { players: '8 giocatori', cards: '5 carte', note: 'Mazzo intero da 40' },
];

type BiscaRulesChapterId = 'gioco' | 'speciali' | 'elo' | 'badge';
type TressetteRulesChapterId = 'gioco' | 'speciali' | 'elo' | 'badge';
type RulesChapterId = BiscaRulesChapterId | TressetteRulesChapterId;

const BISCA_RULES_CHAPTERS: ReadonlyArray<{
  id: BiscaRulesChapterId;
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

const TRESSETTE_RULES_CHAPTERS: ReadonlyArray<{
  id: TressetteRulesChapterId;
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
  initialGameType?: GameType;
  rules: RealtimeGameRules;
  playerCount?: number;
  perpetualIvanNickname?: string | null;
}

export const RulesModal: React.FC<RulesModalProps> = ({
  isOpen,
  onClose,
  initialGameType = 'bisca',
  rules,
  playerCount = 4,
  perpetualIvanNickname = null,
}) => {
  const [selectedGame, setSelectedGame] = useState<GameType>(() =>
    isPlayableGameType(initialGameType) ? initialGameType : 'bisca'
  );
  const [activeChapter, setActiveChapter] = useState<RulesChapterId>('gioco');
  const bodyRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setSelectedGame(isPlayableGameType(initialGameType) ? initialGameType : 'bisca');
    setActiveChapter('gioco');
  }, [isOpen, initialGameType]);

  useEffect(() => {
    if (bodyRef.current) {
      bodyRef.current.scrollTop = 0;
    }
  }, [selectedGame, activeChapter, isOpen]);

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

  const biscaRules: BiscaRules = isBiscaRules(rules) ? rules : DEFAULT_BISCA_RULES;
  const tressetteRules: TressetteRules = isTressetteRules(rules)
    ? rules
    : DEFAULT_TRESSETTE_RULES;
  const briscolaRules: BriscolaRules = isBriscolaRules(rules)
    ? rules
    : DEFAULT_BRISCOLA_RULES;
  const sequence = buildRoundSequence(biscaRules.initialCards, playerCount);
  const effectiveStart = sequence[0] ?? biscaRules.initialCards;
  const isBisca = selectedGame === 'bisca';
  const isTressette = selectedGame === 'tressette_perdere';
  const isBriscola = selectedGame === 'briscola_chiamata';
  const activeChapters = isTressette ? TRESSETTE_RULES_CHAPTERS : BISCA_RULES_CHAPTERS;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-2.5 sm:p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="rules-modal-title"
      data-testid="rules-modal"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl max-h-[88dvh] flex flex-col rounded-xl bg-[#19120d] border border-[#d4a74a]/30 shadow-2xl p-4 sm:p-6 text-[#f5ecd8] animate-modal-panel"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-4 pb-3 border-b border-white/10 shrink-0">
          <div className="min-w-0">
            <h2 id="rules-modal-title" className="font-display text-xl sm:text-2xl font-bold text-[#fdf8ec]">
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
            className="p-2 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Game Tabs (Bisca | Tressette a perdere | Briscola a 5) */}
        {shouldShowGameSelector() && (
          <div
            role="tablist"
            aria-label="Scegli regolamento del gioco"
            className="grid grid-cols-3 gap-1.5 pt-2.5 pb-1 shrink-0"
          >
            {PLAYABLE_GAME_TYPES.map((gid) => {
              const entry = GAME_CATALOG[gid];
              const isSelected = selectedGame === gid;
              const isTresTab = gid === 'tressette_perdere';
              return (
                <button
                  key={gid}
                  type="button"
                  role="tab"
                  aria-selected={isSelected}
                  data-testid={`rules-game-tab-${gid}`}
                  onClick={() => {
                    setSelectedGame(gid);
                    setActiveChapter('gioco');
                  }}
                  className={`py-2 px-1.5 sm:px-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer min-w-0 leading-tight ${
                    isSelected
                      ? 'bg-[#d4a74a] text-[#140e09]'
                      : 'bg-[#110c09] border border-white/10 text-[#cbbba0] hover:text-[#fdf8ec] hover:border-[#d4a74a]/45'
                  }`}
                >
                  {isTresTab ? (
                    <span className="block truncate sm:inline">
                      Tressette<span className="hidden sm:inline"> a perdere</span>
                    </span>
                  ) : (
                    <span className="block truncate">{entry.label}</span>
                  )}
                </button>
              );
            })}
          </div>
        )}

        {/* Chapter Index Tabs */}
        <div
          role="tablist"
          aria-label="Capitoli del regolamento"
          className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 py-2.5 sm:py-3 border-b border-white/10 shrink-0"
        >
          {activeChapters.map(({ id, num, label, shortLabel, Icon }) => {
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
                className={`flex items-center justify-center gap-1 sm:gap-1.5 rounded-lg border px-2 sm:px-2.5 py-2 text-[11px] sm:text-xs font-medium transition-colors cursor-pointer min-w-0 ${
                  isActive
                    ? 'bg-[#2b1e12] border-[#d4a74a] text-[#f5d078] shadow-sm'
                    : 'bg-[#110c09] border-white/10 text-[#cbbba0] hover:border-[#d4a74a]/40 hover:text-[#fdf8ec]'
                }`}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate sm:hidden">
                  {num}. {shortLabel}
                </span>
                <span className="truncate hidden sm:inline">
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
          {isBisca && activeChapter === 'gioco' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.1 Obiettivo e Svolgimento
                </h3>
                <p className="text-[#cbbba0]">
                  A <span className="font-semibold text-[#f5d078]">Bisca</span> gioca ognuno per sé
                  da <span className="font-semibold text-[#f5d078]">2 a 8 pirati</span>. Con le
                  impostazioni attuali, ciascuno parte con{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {biscaRules.initialLives} {biscaRules.initialLives === 1 ? 'vita' : 'vite'}
                  </span>{' '}
                  e l’obiettivo è restare l’ultimo in gioco. Si gioca in{' '}
                  <span className="font-semibold text-[#f5d078]">senso antiorario</span> a partire
                  dal giocatore alla destra del mazziere (che ruota a ogni round). Le carte
                  distribuite — e quindi le prese in palio — scendono progressivamente da{' '}
                  <span className="font-semibold text-[#f5d078]">{effectiveStart} fino a 1</span>:
                  il round da una carta si gioca{' '}
                  <span className="font-semibold text-[#f5d078]">alla cieca</span> (vedi le carte
                  degli avversari, ma non la tua), poi il ciclo riparte da {effectiveStart} carte
                  finché resta un solo vincitore.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-2">
                  1.2 Gerarchia dei Semi e Forza delle Carte
                </h3>
                <p className="text-[#cbbba0] mb-3">
                  In ogni presa ciascun giocatore cala una carta{' '}
                  <span className="font-semibold text-[#f5d078]">
                    senza alcun obbligo di rispondere al seme d’uscita
                  </span>
                  : vince la presa chi ha giocato la carta più forte e apre la presa successiva. Il{' '}
                  <span className="font-semibold text-[#f5d078]">seme di grado superiore</span>{' '}
                  prevale sempre su qualsiasi carta di un seme inferiore, indipendentemente dal
                  valore numerico; a parità di seme vale l’ordine riportato sotto.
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
                  1.3 Carta Chiave: Asso di Denari
                </h3>
                <p className="text-[#cbbba0]">
                  Chi gioca l’<span className="font-semibold text-[#f5d078]">Asso di Denari</span>{' '}
                  decide al momento della giocata se attribuirgli valore{' '}
                  <span className="font-semibold text-[#f5d078]">Massimo</span> — vincendo la
                  presa contro qualsiasi altra carta — oppure{' '}
                  <span className="font-semibold text-[#f5d078]">Minimo</span> — cedendo la presa
                  anche alla carta più debole sul tavolo. Anche nel{' '}
                  <span className="font-semibold text-[#f5d078]">round alla cieca</span> è permesso
                  scegliere tra valore Massimo e Minimo.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.4 Dichiarazioni e Limitazioni del Mazziere
                </h3>
                <p className="text-[#cbbba0]">
                  Prima di calare la prima carta di ogni round, procedendo in senso antiorario,
                  ciascuno dichiara il{' '}
                  <span className="font-semibold text-[#f5d078]">numero esatto di prese</span> che
                  conta di vincere. Nei round con due o più carte, la{' '}
                  <span className="font-semibold text-[#f5d078]">somma delle dichiarazioni</span>{' '}
                  non può mai coincidere con il numero di prese in palio: per garantire che almeno
                  un pirata perda una vita, il{' '}
                  <span className="font-semibold text-[#f5d078]">mazziere</span> — ultimo a parlare
                  — non può chiamare il valore che pareggerebbe il totale del round. Nel{' '}
                  <span className="font-semibold text-[#f5d078]">round alla cieca</span> con una
                  carta questo divieto non si applica e il mazziere dichiara liberamente.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.5 Calcolo delle Vite e Spareggio Finale
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine del round conserva invariate le proprie vite solo chi centra
                  esattamente la dichiarazione; per{' '}
                  <span className="font-semibold text-[#f5d078]">ogni presa di scarto</span>, in
                  eccesso o in difetto, si perde{' '}
                  <span className="font-semibold text-[#f5d078]">una vita</span>. Se tutti i
                  giocatori rimasti scendono a zero o meno vite nello stesso round (a Legge Ivan già
                  usata o non applicabile), si confrontano le{' '}
                  <span className="font-semibold text-[#f5d078]">
                    vite rimanenti anche in negativo
                  </span>
                  : chi è da solo in testa vince subito e gli altri si classificano in base alle
                  vite rimaste (a parimerito se uguali); se due o più giocatori pareggiano in testa,
                  chi ha meno vite viene eliminato e i giocatori in parità rigiocano con{' '}
                  <span className="font-semibold text-[#f5d078]">una vita</span>.
                </p>
              </section>
            </>
          )}

          {isBisca && activeChapter === 'speciali' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.1 Legge Ivan
                </h3>
                <p className="text-[#cbbba0]">
                  Il{' '}
                  <span className="font-semibold text-[#f5d078]">
                    primo giocatore a esaurire tutte le vite
                  </span>{' '}
                  — oppure tutti i giocatori che dovessero perdere l’ultima vita contemporaneamente
                  nello stesso round — rientra immediatamente in partita con{' '}
                  <span className="font-semibold text-[#f5d078]">una vita</span>. Questa regola vale{' '}
                  <span className="font-semibold text-[#f5d078]">una sola volta per partita</span> e
                  non si applica nelle partite iniziate con una sola vita a testa.
                </p>
              </section>

              <hr className="border-white/10" />

              <section data-testid="rules-legge-ivan-perpetual-note">
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5 inline-flex items-center gap-1.5">
                  <span>2.2 Legge Ivan</span>
                  <InfinityPlusMark className="h-[0.68em] w-auto" />
                </h3>
                <p className="text-[#cbbba0]">
                  Questa regola vale{' '}
                  <span className="font-semibold text-[#f5d078]">esclusivamente per Ivan</span>
                  {perpetualIvanNickname ? ` (username: ${perpetualIvanNickname})` : ''},
                  contraddistinto al tavolo dal simbolo{' '}
                  <span className="inline-flex items-center align-middle">
                    <InfinityPlusMark className="h-[0.68em] w-auto" />
                  </span>{' '}
                  accanto al nome: finché la Legge Ivan è ancora attiva, se Ivan perde tutte le
                  vite da solo rientra in partita con{' '}
                  <span className="font-semibold text-[#f5d078]">una vita senza consumarla</span>,
                  potendo così risorgere più volte nella stessa partita. Se invece esaurisce le vite
                  nello stesso round insieme ad almeno un altro giocatore, oppure se a perdere per
                  primo tutte le vite è un altro pirata, la Legge Ivan si consuma normalmente per
                  tutti. Come la versione classica, la Legge Ivan{' '}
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
                  Se attivato nelle opzioni della stanza, nel round alla cieca da una carta permette
                  a chi{' '}
                  <span className="font-semibold text-[#f5d078]">
                    dichiara 1 e vince la presa
                  </span>{' '}
                  di recuperare immediatamente{' '}
                  <span className="font-semibold text-[#f5d078]">una vita</span>, senza però
                  superare il numero massimo di vite. Il bonus resta valido in ogni round alla cieca
                  finché al tavolo ci sono{' '}
                  <span className="font-semibold text-[#f5d078]">almeno quattro giocatori</span>.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.4 Vista Fantasma
                </h3>
                <p className="text-[#cbbba0]">
                  Se attivata nelle opzioni della stanza, consente a chi perde tutte le vite e viene
                  abbandonato sull’isola di{' '}
                  <span className="font-semibold text-[#f5d078]">
                    sbirciare le mani dei pirati ancora in gioco
                  </span>{' '}
                  fino al termine della partita.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.5 Personalità dei Bot
                </h3>
                <p className="text-[#cbbba0] mb-2.5">
                  Quando attiva nelle opzioni della stanza, ogni pirata della ciurma AI gioca con
                  uno stile riconoscibile sia nelle dichiarazioni sia nella scelta delle carte (senza
                  modificare le regole del gioco):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Jack Sparrow · Imprevedibile:</span>{' '}
                    <span className="text-[#cbbba0]">ama gli 0 coraggiosi, varia le chiamate al limite e prepara trappole.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Davy Jones · Aggressivo:</span>{' '}
                    <span className="text-[#cbbba0]">spinge verso chiamate alte e attacca presto per prendere il controllo.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Barbossa · Spietato:</span>{' '}
                    <span className="text-[#cbbba0]">cerca attivamente di sabotare le dichiarazioni altrui e attonnare gli avversari.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Will Turner · Impulsivo:</span>{' '}
                    <span className="text-[#cbbba0]">evita lo 0 quando può e gioca subito carte intermedie in modo proattivo.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Pintel &amp; Ragetti · Guardingo:</span>{' '}
                    <span className="text-[#cbbba0]">chiamate prudenti, prediligono lo 0 sicuro e attendono prima di esporsi.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Cotton · Opportunista:</span>{' '}
                    <span className="text-[#cbbba0]">legge molto il tavolo adattandosi alle chiamate altrui e parla di rado.</span>
                  </div>
                </div>
              </section>
            </>
          )}

          {isBisca && activeChapter === 'elo' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.1 Partite Classificate
                </h3>
                <p className="text-[#cbbba0]">
                  Una partita online di Bisca (da 2 a 8 giocatori) è valida per l’ELO e le
                  statistiche classificate quando al tavolo ci sono{' '}
                  <span className="font-semibold text-[#f5d078]">
                    almeno 2 giocatori loggati
                  </span>
                  , oppure{' '}
                  <span className="font-semibold text-[#f5d078]">
                    1 giocatore loggato contro almeno {RANKED_SOLO_MIN_BOTS} bot
                  </span>
                  . Se nella stanza sono presenti bot, devono essere tutti di livello{' '}
                    <span className="font-semibold text-[#f5d078]">
                      Avanzato (valutati {ADVANCED_BOT_ELO} ELO) o Maestro (valutati {MAESTRO_BOT_ELO_BY_GAME.bisca} ELO)
                    </span>
                    ; le partite online con bot Principiante o Intermedio, con un solo giocatore loggato contro
                    soli ospiti anonimi oppure con meno di {RANKED_SOLO_MIN_BOTS} bot Avanzati o Maestro in
                    solitaria non incidono sull’ELO e vengono registrate nelle statistiche offline. Se
                  un giocatore loggato si disconnette durante una partita classificata e l’host lo
                  affida a un bot, l’host sceglie il verdetto:{' '}
                  <span className="font-semibold text-[#f5d078]">Sconfitta</span> (ultimo posto ai
                  fini ELO senza ereditare i badge del bot) oppure{' '}
                  <span className="font-semibold text-[#f5d078]">Non conta</span> (escluso dal
                  calcolo ELO della partita). Nelle partite classificate in solitaria contro i bot,
                  abbandonare a partita avviata (dopo almeno 2 round completati) mentre si è in
                  svantaggio — o già eliminati — comporta una{' '}
                  <span className="font-semibold text-[#f5d078]">
                    penalità pari a metà dell’ELO previsto per l’ultimo posto
                  </span>
                  ; uscire nei primi 2 round oppure in parità o vantaggio non comporta penalità.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.2 Calcolo dell’ELO e Calibrazione
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni nuovo account parte da{' '}
                  <span className="font-semibold text-[#f5d078]">{INITIAL_ELO} ELO</span> su una
                  graduatoria dedicata: si guadagnano o si perdono punti in base al piazzamento
                  finale e alla forza degli avversari, con peso proporzionale a vite iniziali e
                  numero di carte. Nelle prime{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {ELO_PLACEMENT_GAMES} partite classificate
                  </span>{' '}
                  le fluttuazioni partono più ampie e si stabilizzano gradualmente fino alla
                  ventesima partita (diventando ancora più stabili nei gradi più alti). Un{' '}
                  <span className="font-semibold text-[#f5d078]">
                    tetto massimo anti-sfortuna alle perdite
                  </span>{' '}
                  protegge sempre dalle partite più negative, mentre nei tavoli con altri giocatori
                  umani un{' '}
                  <span className="font-semibold text-[#f5d078]">
                    bilanciamento sulle dichiarazioni esatte
                  </span>{' '}
                  rispetto alla media del tavolo (fino al ±25%) attutisce sia le sconfitte
                  sfortunate sia le vittorie molto fortunate.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.3 Classifica Globale
                </h3>
                <p className="text-[#cbbba0]">
                  Dopo{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {LEADERBOARD_MIN_GAMES} partite online valide
                  </span>{' '}
                  si entra nella{' '}
                  <span className="font-semibold text-[#f5d078]">Classifica Globale</span> di
                  Bisca, ordinabile per ELO, partite, vittorie, % vittorie, serie massima, %
                  dichiarazioni esatte e storico completo dei badge pirata conquistati.
                </p>
              </section>

              <hr className="border-white/10" />

              <section data-testid="rules-pirate-ranks-section" className="space-y-3">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  3.4 Gradi Pirata e Titoli a Vita
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni account ha un grado pirata legato al proprio ELO. Fino a{' '}
                  <span className="font-semibold text-[#f5d078]">1799 ELO</span> i gradi sono
                  dinamici e non prevedono sigle (gli account verificati mostrano la spunta dorata{' '}
                  <span className="inline-flex items-center align-middle mx-0.5">
                    <VerifiedAccountBadge size="xs" />
                  </span>{' '}
                  in lobby, al tavolo e in chat):
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {RULES_BASE_RANKS.map((rank) => (
                    <div
                      key={rank.label}
                      className="flex items-center justify-between sm:flex-col sm:items-start gap-1 rounded-lg bg-[#110c09] border border-white/10 px-3 py-2"
                    >
                      <span className="font-semibold text-[#fdf8ec] text-xs">{rank.label}</span>
                      <span className="text-[11px] font-mono-num text-[#b4a489]">{rank.range}</span>
                    </div>
                  ))}
                </div>

                <p className="text-[#cbbba0]">
                  A partire da <span className="font-semibold text-[#f5d078]">1800 ELO</span> si
                  sbloccano i{' '}
                  <span className="font-semibold text-[#f5d078]">titoli permanenti a vita</span>,
                  calcolati sul tuo <span className="font-semibold text-[#f5d078]">picco ELO</span>{' '}
                  massimo mai raggiunto: una volta conquistato, un titolo resta tuo per sempre anche
                  se il rating attuale dovesse scendere. Non esiste un tetto massimo all’ELO: puoi
                  continuare a salire oltre i 3000 mantenendo il grado supremo di Re dei Pirati. I
                  titoli sono indipendenti per ciascun gioco (in homepage viene mostrato il più alto
                  raggiunto); in lobby, al tavolo, in chat e in classifica la sigla del titolo del
                  gioco attivo sostituisce la spunta gialla:
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {RULES_LIFETIME_TITLES.map((item) => (
                    <div
                      key={item.code}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#110c09] border border-[#d4a74a]/30 px-3 py-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <PirateTitleTag code={item.code} size="sm" />
                        <span className="font-semibold text-[#fdf8ec] text-xs truncate">
                          {item.label}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono-num text-[#e7c97f] shrink-0">
                        {item.range}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {isBisca && activeChapter === 'badge' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  4.1 Come Funzionano
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine della partita, nella classifica finale vengono assegnati dei{' '}
                  <span className="font-semibold text-[#f5d078]">badge speciali</span> che celebrano
                  imprese, rimonte e beffe avvenute al tavolo. I badge vengono salvati nelle
                  statistiche dell’account e, quando un’impresa riesce più volte nella stessa
                  partita, mostrano anche il relativo{' '}
                  <span className="font-semibold text-[#f5d078]">moltiplicatore</span>. I badge con
                  moltiplicatore vengono assegnati in classifica finale solo a chi ha realizzato
                  quell’impresa più volte nella partita (a pari merito in caso di parità).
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

          {isTressette && activeChapter === 'gioco' && (
            <>
              <section className="space-y-2.5">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.1 Obiettivo e Svolgimento
                </h3>
                <p className="text-[#cbbba0]">
                  A <span className="font-semibold text-[#f5d078]">Tressette a perdere</span> gioca
                  ognuno per sé da <span className="font-semibold text-[#f5d078]">4 a 8 pirati</span>.
                  L’obiettivo è totalizzare{' '}
                  <span className="font-semibold text-[#f5d078]">meno punti possibile</span>{' '}
                  evitando di chiudere al primo posto in classifica punti (il punteggio più alto)
                  una volta raggiunta la soglia scelta di{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {tressetteRules.targetScore} punti
                  </span>{' '}
                  (31, 51, 71 o 101). Si gioca in{' '}
                  <span className="font-semibold text-[#f5d078]">senso antiorario</span> a partire
                  dal giocatore alla destra del mazziere (che ruota a ogni mano); il mazzo da 40
                  carte viene diviso in parti uguali:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  {TRESSETTE_DECK_ROWS.map((row) => (
                    <div
                      key={row.players}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#110c09] border border-white/10 px-3 py-2"
                    >
                      <span className="font-semibold text-[#fdf8ec]">{row.players}</span>
                      <span className="text-right font-mono-num">
                        <strong className="text-[#f5d078]">{row.cards}</strong>
                        <span className="block text-[10px] text-[#9e8d73] font-sans">
                          {row.note}
                        </span>
                      </span>
                    </div>
                  ))}
                </div>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-3">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.2 Gerarchia e Forza delle Carte
                </h3>
                <p className="text-[#cbbba0]">
                  Non esiste alcuna briscola né gerarchia tra i semi: in ogni presa vince chi ha
                  giocato la carta più forte del{' '}
                  <span className="font-semibold text-[#f5d078]">seme d’uscita</span> e apre la
                  presa successiva secondo l’ordine riportato sotto.
                </p>
                <div>
                  <div className="text-xs text-[#b4a489] mb-2">
                    Ordine di forza nello stesso seme (dalla più debole alla più forte):
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    {TRESSETTE_STRENGTH_ORDER.map((r, idx) => (
                      <React.Fragment key={r}>
                        <PirateCard suit="coppe" rank={r} size="xs" />
                        {idx < TRESSETTE_STRENGTH_ORDER.length - 1 && (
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

              <section className="space-y-2">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.3 Calcolo dei Punti e Sciacquone
                </h3>
                <p className="text-[#cbbba0]">
                  L’<span className="font-semibold text-[#f5d078]">Asso di Bastoni vale 11 punti</span>{' '}
                  da solo. Gli altri tre Assi (Denari, Coppe, Spade) valgono{' '}
                  <span className="font-semibold text-[#f5d078]">1 punto</span>; le figure (Re,
                  Cavallo, Fante), il Due e il Tre valgono{' '}
                  <span className="font-semibold text-[#f5d078]">⅓ di punto</span>; 7, 6, 5 e 4
                  valgono <span className="font-semibold text-[#f5d078]">0 punti</span>. A fine
                  mano i terzi avanzati di ciascun giocatore si troncano e si contano solo i punti
                  interi.
                </p>
                <p className="text-[#cbbba0]">
                  Chi conquista l’<span className="font-semibold text-[#f5d078]">ultima presa</span>{' '}
                  della mano prende lo{' '}
                  <span className="font-semibold text-[#f5d078]">Sciacquone</span>: invece del solo
                  punto finale assorbe tutti i punti rimanenti della mano (
                  <span className="font-semibold text-[#f5d078]">
                    21 − somma dei punti interi degli altri
                  </span>
                  ), così ogni mano assegna sempre 21 punti esatti.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.4 Obbligo al Seme e Prima Presa
                </h3>
                <p className="text-[#cbbba0]">
                  In ogni presa è{' '}
                  <span className="font-semibold text-[#f5d078]">
                    obbligatorio rispondere al seme d’uscita
                  </span>{' '}
                  se possiedi almeno una carta legale di quel seme; se non ne hai puoi scartare
                  qualsiasi altra carta legale. Nella{' '}
                  <span className="font-semibold text-[#f5d078]">prima presa di ogni mano</span>{' '}
                  nessuno può giocare carte di{' '}
                  <span className="font-semibold text-[#f5d078]">Bastoni</span> (né in uscita, né in
                  risposta, né in scarto), a meno che non possieda esclusivamente Bastoni in mano.
                  Non sono previste accuse/napoli né segnali (busso, striscio o volo).
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.5 Fine Partita e Spareggio Finale
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine di ogni mano, se almeno un pirata raggiunge o supera la soglia di{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {tressetteRules.targetScore} punti
                  </span>{' '}
                  e c’è un unico giocatore in coda con il punteggio più alto, quello perde e la
                  partita termina (vince chi ha meno punti, ammessi più vincitori a parimerito). Se
                  due o più giocatori pareggiano al massimo oltre soglia, si gioca una mano extra
                  finché non emerge un unico perdente.
                </p>
              </section>
            </>
          )}

          {isTressette && activeChapter === 'speciali' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.1 Legge Ivan
                </h3>
                <p className="text-[#cbbba0]">
                  Se attivata nelle opzioni della stanza, la{' '}
                  <span className="font-semibold text-[#f5d078]">
                    prima volta che uno o più giocatori raggiungono o superano la soglia di sconfitta
                  </span>{' '}
                  rientrano immediatamente in gioco: a soglia{' '}
                  <span className="font-semibold text-[#f5d078]">31</span> ripartono da{' '}
                  <span className="font-semibold text-[#f5d078]">25</span> punti, a{' '}
                  <span className="font-semibold text-[#f5d078]">51</span> da{' '}
                  <span className="font-semibold text-[#f5d078]">45</span>, a{' '}
                  <span className="font-semibold text-[#f5d078]">71</span> da{' '}
                  <span className="font-semibold text-[#f5d078]">65</span> e a{' '}
                  <span className="font-semibold text-[#f5d078]">101</span> da{' '}
                  <span className="font-semibold text-[#f5d078]">95</span>. Questa regola vale{' '}
                  <span className="font-semibold text-[#f5d078]">una sola volta per partita</span>:
                  dopodiché chi supera nuovamente la soglia determina normalmente la fine del match.
                </p>
              </section>

              <hr className="border-white/10" />

              <section data-testid="tressette-rules-legge-ivan-perpetual-note">
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5 inline-flex items-center gap-1.5">
                  <span>2.2 Legge Ivan</span>
                  <InfinityPlusMark className="h-[0.68em] w-auto" />
                </h3>
                <p className="text-[#cbbba0]">
                  Quando l’opzione <span className="font-semibold text-[#f5d078]">Legge Ivan</span> è
                  attiva nella stanza, questa variante vale{' '}
                  <span className="font-semibold text-[#f5d078]">esclusivamente per Ivan</span>
                  {perpetualIvanNickname ? ` (username: ${perpetualIvanNickname})` : ''},
                  contraddistinto al tavolo dal simbolo{' '}
                  <span className="inline-flex items-center align-middle">
                    <InfinityPlusMark className="h-[0.68em] w-auto" />
                  </span>{' '}
                  accanto al nome: finché la Legge Ivan è ancora attiva, se Ivan raggiunge o supera la
                  soglia di sconfitta da solo rientra in partita al relativo punteggio di ripartenza (
                  <span className="font-semibold text-[#f5d078]">25 / 45 / 65 / 95</span>){' '}
                  <span className="font-semibold text-[#f5d078]">senza consumarla</span>, potendo così
                  risorgere più volte nello stesso match. Se invece supera la soglia nella stessa mano
                  insieme ad almeno un altro giocatore, oppure se a superarla per primo è un altro
                  pirata, la Legge Ivan si consuma normalmente per tutti.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.3 Il Cappotto
                </h3>
                <p className="text-[#cbbba0]">
                  Se un pirata chiude l’intera mano totalizzando tutti i{' '}
                  <span className="font-semibold text-[#6ee7b7]">21 punti</span> (mentre tutti gli
                  altri restano a 0 punti interi), realizza un{' '}
                  <span className="font-semibold text-[#6ee7b7]">Cappotto</span>: il punteggio si
                  ribalta, assegnando{' '}
                  <span className="font-semibold text-[#6ee7b7]">0 punti</span> all’autore del
                  Cappotto e <span className="font-semibold text-[#fca5a5]">+21 punti</span> a
                  ciascun altro giocatore al tavolo.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.4 Personalità dei Bot
                </h3>
                <p className="text-[#cbbba0] mb-2.5">
                  Quando attiva nelle opzioni della stanza, ogni pirata della ciurma AI gioca con
                  uno stile riconoscibile nella gestione di tagli, carichi, Cappotti e reazioni al
                  tavolo (senza modificare le regole del gioco):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Jack Sparrow · Imprevedibile:</span>{' '}
                    <span className="text-[#cbbba0]">apre tagli creativi, osa tentativi di Cappotto e varia le uscite al limite.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Davy Jones · Aggressivo:</span>{' '}
                    <span className="text-[#cbbba0]">attacca sui semi lunghi per forzare gli scarti e mettere pressione ai leader.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Barbossa · Spietato:</span>{' '}
                    <span className="text-[#cbbba0]">colpisce chi è vicino alla soglia scaricando l’Asso di Bastoni e spezzando i Cappotti.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Will Turner · Impulsivo:</span>{' '}
                    <span className="text-[#cbbba0]">libera subito le carte alte rischiose e risponde d’istinto sugli scarti.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Pintel &amp; Ragetti · Guardingo:</span>{' '}
                    <span className="text-[#cbbba0]">evita prese inutili, protegge le carte basse e rifugge ogni rischio di Cappotto.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Cotton · Opportunista:</span>{' '}
                    <span className="text-[#cbbba0]">legge i vuoti al tavolo mirando chi rischia la sconfitta e parla di rado.</span>
                  </div>
                </div>
              </section>
            </>
          )}

          {isTressette && activeChapter === 'elo' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.1 Partite Classificate
                </h3>
                <p className="text-[#cbbba0]">
                  Una partita online di Tressette a perdere (da 4 a 8 giocatori) è valida per
                  l’ELO e le statistiche classificate quando al tavolo ci sono{' '}
                  <span className="font-semibold text-[#f5d078]">
                    almeno 2 giocatori loggati
                  </span>
                  , oppure{' '}
                  <span className="font-semibold text-[#f5d078]">
                    1 giocatore loggato contro almeno {RANKED_SOLO_MIN_BOTS} bot
                  </span>
                  . Se nella stanza sono presenti bot, devono essere tutti di livello{' '}
                    <span className="font-semibold text-[#f5d078]">
                      Avanzato (valutati {ADVANCED_BOT_ELO} ELO) o Maestro (valutati {MAESTRO_BOT_ELO_BY_GAME.tressette_perdere} ELO)
                    </span>
                    ; le partite online con bot Principiante o Intermedio, con un solo giocatore loggato contro
                    soli ospiti anonimi oppure con meno di {RANKED_SOLO_MIN_BOTS} bot Avanzati o Maestro in
                    solitaria non incidono sull’ELO e vengono registrate nelle statistiche offline. Se
                  un giocatore loggato si disconnette durante una partita classificata e l’host lo
                  affida a un bot, l’host sceglie il verdetto:{' '}
                  <span className="font-semibold text-[#f5d078]">Sconfitta</span> (ultimo posto ai
                  fini ELO senza ereditare i badge del bot) oppure{' '}
                  <span className="font-semibold text-[#f5d078]">Non conta</span> (escluso dal
                  calcolo ELO della partita). Nelle partite classificate in solitaria contro i bot,
                  abbandonare a partita avviata (dopo almeno 2 mani completate) mentre si è in
                  svantaggio comporta una{' '}
                  <span className="font-semibold text-[#f5d078]">
                    penalità pari a metà dell’ELO previsto per l’ultimo posto
                  </span>
                  ; uscire nelle prime 2 mani oppure in parità o vantaggio non comporta penalità.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.2 Calcolo dell’ELO e Calibrazione
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni nuovo account parte da{' '}
                  <span className="font-semibold text-[#f5d078]">{INITIAL_ELO} ELO</span> su una
                  graduatoria dedicata: si guadagnano o si perdono punti in base al piazzamento
                  finale (dal punteggio più basso al più alto, con parimerito trattati come pareggi)
                  e alla forza degli avversari, con peso proporzionale alla soglia di punti scelta
                  (31–101). Nelle prime{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {ELO_PLACEMENT_GAMES} partite classificate
                  </span>{' '}
                  le fluttuazioni partono più ampie e si stabilizzano gradualmente fino alla
                  ventesima partita (diventando ancora più stabili nei gradi più alti). Un{' '}
                  <span className="font-semibold text-[#f5d078]">
                    tetto massimo anti-sfortuna alle perdite
                  </span>{' '}
                  protegge sempre dalle partite più negative.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.3 Classifica Globale
                </h3>
                <p className="text-[#cbbba0]">
                  Dopo{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {LEADERBOARD_MIN_GAMES} partite online valide
                  </span>{' '}
                  si entra nella{' '}
                  <span className="font-semibold text-[#f5d078]">Classifica Globale</span> di
                  Tressette a perdere, ordinabile per ELO, partite, vittorie, % vittorie, media
                  punti a mano, Cappotti fatti/subiti, sconfitte e storico completo dei badge pirata
                  conquistati.
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-3">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  3.4 Gradi Pirata e Titoli a Vita
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni account ha un grado pirata legato al proprio ELO. Fino a{' '}
                  <span className="font-semibold text-[#f5d078]">1799 ELO</span> i gradi sono
                  dinamici e non prevedono sigle (gli account verificati mostrano la spunta dorata{' '}
                  <span className="inline-flex items-center align-middle mx-0.5">
                    <VerifiedAccountBadge size="xs" />
                  </span>{' '}
                  in lobby, al tavolo e in chat):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {RULES_BASE_RANKS.map((rank) => (
                    <div
                      key={rank.label}
                      className="flex items-center justify-between sm:flex-col sm:items-start gap-1 rounded-lg bg-[#110c09] border border-white/10 px-3 py-2"
                    >
                      <span className="font-semibold text-[#fdf8ec] text-xs">{rank.label}</span>
                      <span className="text-[11px] font-mono-num text-[#b4a489]">{rank.range}</span>
                    </div>
                  ))}
                </div>
                <p className="text-[#cbbba0]">
                  A partire da <span className="font-semibold text-[#f5d078]">1800 ELO</span> si
                  sbloccano i{' '}
                  <span className="font-semibold text-[#f5d078]">titoli permanenti a vita</span>,
                  calcolati sul tuo <span className="font-semibold text-[#f5d078]">picco ELO</span>{' '}
                  massimo mai raggiunto: una volta conquistato, un titolo resta tuo per sempre anche
                  se il rating attuale dovesse scendere. Non esiste un tetto massimo all’ELO: puoi
                  continuare a salire oltre i 3000 mantenendo il grado supremo di Re dei Pirati. I
                  titoli sono indipendenti per ciascun gioco (in homepage viene mostrato il più alto
                  raggiunto); in lobby, al tavolo, in chat e in classifica la sigla del titolo del
                  gioco attivo sostituisce la spunta gialla:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {RULES_LIFETIME_TITLES.map((item) => (
                    <div
                      key={item.code}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#110c09] border border-[#d4a74a]/30 px-3 py-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <PirateTitleTag code={item.code} size="sm" />
                        <span className="font-semibold text-[#fdf8ec] text-xs truncate">
                          {item.label}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono-num text-[#e7c97f] shrink-0">
                        {item.range}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {isTressette && activeChapter === 'badge' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  4.1 Come Funzionano
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine della partita, nella classifica finale vengono assegnati dei{' '}
                  <span className="font-semibold text-[#f5d078]">badge speciali</span> che celebrano
                  imprese, rimonte e beffe avvenute al tavolo. I badge vengono salvati nelle
                  statistiche dell’account e, quando un’impresa riesce più volte nella stessa
                  partita, mostrano anche il relativo{' '}
                  <span className="font-semibold text-[#f5d078]">moltiplicatore</span>. I badge con
                  moltiplicatore vengono assegnati in classifica finale solo a chi ha realizzato
                  quell’impresa più volte nella partita (a pari merito in caso di parità).
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-2.5">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  4.2 Legenda Completa
                </h3>
                <div className="rounded-lg bg-[#110c09] border border-white/10 p-3.5 space-y-2">
                  <dl className="space-y-1.5 text-xs leading-relaxed">
                    {TRESSETTE_AWARD_DEFINITIONS.map((def) => (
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

          {isBriscola && activeChapter === 'gioco' && (
            <>
              <section className="space-y-2">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.1 Obiettivo e Svolgimento
                </h3>
                <p className="text-[#cbbba0]">
                  A <span className="font-semibold text-[#f5d078]">Briscola a chiamata a 5</span> si
                  gioca esclusivamente in{' '}
                  <span className="font-semibold text-[#f5d078]">5 pirati</span> con l’intero mazzo
                  da 40 carte (<span className="font-semibold text-[#f5d078]">8 carte a testa</span>
                  ). Il turno procede in{' '}
                  <span className="font-semibold text-[#f5d078]">senso antiorario</span> a partire
                  dal giocatore alla destra del mazziere, che ruota a ogni mano. In ogni mano si
                  forma un’alleanza segreta tra il{' '}
                  <span className="font-semibold text-[#f5d078]">Chiamante</span> e il suo{' '}
                  <span className="font-semibold text-[#f5d078]">Socio</span> (2 contro 3): vince la
                  partita chi chiude con il punteggio più alto al raggiungimento della soglia di{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {briscolaRules.targetScore} punti
                  </span>{' '}
                  (3, 4, 5 o 6 punti).
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-2">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.2 Asta a Punti e Carta Chiamata
                </h3>
                <p className="text-[#cbbba0]">
                  All’inizio di ogni mano si apre un’
                  <span className="font-semibold text-[#f5d078]">asta a punti da 61 a 120</span> con
                  rilancio minimo di <span className="font-semibold text-[#f5d078]">+1</span>. Chi
                  siede alla destra del mazziere parla per primo e{' '}
                  <span className="font-semibold text-[#f5d078]">non può foldare</span> (deve offrire
                  almeno 61); ogni giocatore successivo può rilanciare oppure{' '}
                  <span className="font-semibold text-[#f5d078]">Foldare (passare)</span> uscendo
                  definitivamente dall’asta della mano. L’asta si conclude appena resta un unico
                  offerente oppure immediatamente se qualcuno offre{' '}
                  <span className="font-semibold text-[#f5d078]">120</span>.
                </p>
                <p className="text-[#cbbba0]">
                  Il vincitore dell’asta diventa il{' '}
                  <span className="font-semibold text-[#f5d078]">Chiamante</span> e nomina una carta
                  precisa del mazzo: il seme di quella carta diventa la{' '}
                  <span className="font-semibold text-[#f5d078]">Briscola</span> della mano, chi la
                  possiede è il{' '}
                  <span className="font-semibold text-[#f5d078]">Socio segreto</span> e la prima
                  carta della mano è sempre giocata dal Chiamante.
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-3">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.3 Gerarchia delle Prese e Valore dei 120 Punti
                </h3>
                <p className="text-[#cbbba0]">
                  In ogni presa ciascun giocatore cala liberamente una carta{' '}
                  <span className="font-semibold text-[#f5d078]">
                    senza obbligo di rispondere al seme d’uscita
                  </span>
                  . Vince la presa chi ha giocato la{' '}
                  <span className="font-semibold text-[#f5d078]">Briscola più alta</span> oppure, in
                  assenza di briscole, la carta più forte del{' '}
                  <span className="font-semibold text-[#f5d078]">seme d’uscita</span>; chi prende
                  apre la presa successiva. Il mazzo contiene esattamente{' '}
                  <span className="font-semibold text-[#f5d078]">120 punti</span> totali:
                </p>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                  {BRISCOLA_POINT_ROWS.map((row) => (
                    <div
                      key={row.card}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#110c09] border border-white/10 px-3 py-2"
                    >
                      <span className="font-semibold text-[#fdf8ec]">{row.card}</span>
                      <span className="font-mono-num text-[#f5d078] shrink-0">{row.pts}</span>
                    </div>
                  ))}
                </div>
                <div>
                  <div className="text-xs text-[#b4a489] mb-2">
                    Ordine di forza nello stesso seme (dalla più debole alla più forte):
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                    {BRISCOLA_STRENGTH_ORDER.map((r, idx) => (
                      <React.Fragment key={r}>
                        <PirateCard suit="coppe" rank={r} size="xs" />
                        {idx < BRISCOLA_STRENGTH_ORDER.length - 1 && (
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

              <section className="space-y-2">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.4 Socio Segreto e Rivelazione
                </h3>
                <p className="text-[#cbbba0]">
                  L’identità del <span className="font-semibold text-[#f5d078]">Socio</span> rimane
                  segreta fino al momento in cui cala sul tavolo la carta chiamata, oppure finché
                  decide di uscire allo scoperto premendo il tasto{' '}
                  <span className="font-semibold text-[#f5d078]">Rivelati</span>. Il tasto di
                  rivelazione è utilizzabile in{' '}
                  <span className="font-semibold text-[#f5d078]">
                    qualsiasi momento durante la fase di gioco
                  </span>
                  , anche fuori dal proprio turno, per coordinare tagli e carichi con il Chiamante.
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-2">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  1.5 Calcolo Punti e Fine Partita
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine delle 8 prese si sommano i punti catturati dalla squadra del Chiamante:
                  la chiamata riesce se la squadra raggiunge{' '}
                  <span className="font-semibold text-[#f5d078]">
                    almeno la cifra dell’asta
                  </span>
                  . I punteggi cumulativi di partita sono a somma zero e{' '}
                  <span className="font-semibold text-[#f5d078]">possono andare in negativo</span>:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-[#110c09] border border-[#34d399]/35 px-3 py-2 space-y-0.5">
                    <div className="font-semibold text-[#6ee7b7]">Chiamata 2 vs 3 riuscita</div>
                    <div className="text-[#cbbba0] font-mono-num">
                      Chiamante +2 · Socio +1 · Difesa −1
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-[#f87171]/35 px-3 py-2 space-y-0.5">
                    <div className="font-semibold text-[#fca5a5]">Chiamata 2 vs 3 fallita</div>
                    <div className="text-[#cbbba0] font-mono-num">
                      Chiamante −2 · Socio −1 · Difesa +1
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-[#34d399]/35 px-3 py-2 space-y-0.5">
                    <div className="font-semibold text-[#6ee7b7]">Da solo (1 vs 4) riuscita</div>
                    <div className="text-[#cbbba0] font-mono-num">
                      Chiamante +4 · Difesa −1 ciascuno
                    </div>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-[#f87171]/35 px-3 py-2 space-y-0.5">
                    <div className="font-semibold text-[#fca5a5]">Da solo (1 vs 4) fallita</div>
                    <div className="text-[#cbbba0] font-mono-num">
                      Chiamante −4 · Difesa +1 ciascuno
                    </div>
                  </div>
                </div>
                <p className="text-[#cbbba0]">
                  La partita si chiude al termine della prima mano in cui almeno un giocatore
                  raggiunge o supera la soglia di{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {briscolaRules.targetScore} punti
                  </span>
                  : vince esclusivamente chi detiene il{' '}
                  <span className="font-semibold text-[#f5d078]">punteggio massimo</span> (es. con
                  soglia 4, chi chiude a +5 batte chi chiude a +4); si ha vittoria a parimerito solo
                  in caso di punteggio massimo identico.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  1.6 Timer di Turno e Timeout
                </h3>
                <p className="text-[#cbbba0]">
                  Quando il timer di turno scade durante l’
                  <span className="font-semibold text-[#f5d078]">asta</span>, il sistema offre
                  automaticamente <span className="font-semibold text-[#f5d078]">61</span> se sei il
                  primo di mano obbligato ad aprire, oppure{' '}
                  <span className="font-semibold text-[#f5d078]">Folda</span> in tutti gli altri
                  casi. Se invece il timer scade durante la{' '}
                  <span className="font-semibold text-[#f5d078]">scelta della carta chiamata</span> o
                  il gioco di una carta, interviene automaticamente il motore AI del livello più
                  vicino al tuo ELO (Principiante per gli ospiti anonimi).
                </p>
              </section>
            </>
          )}

          {isBriscola && activeChapter === 'speciali' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.1 Chiamarsi da Solo (1 contro 4)
                </h3>
                <p className="text-[#cbbba0]">
                  Se attivata nelle opzioni della stanza, permette al vincitore dell’asta di chiamare
                  una carta che{' '}
                  <span className="font-semibold text-[#f5d078]">possiede già nella propria mano</span>
                  : in questo caso affronta da solo tutti gli altri 4 pirati per{' '}
                  <span className="font-semibold text-[#f5d078]">+4 / −4 punti</span>. Gli avversari
                  non sanno che la chiamata è in solitaria finché il Chiamante non cala la carta
                  chiamata o preme il tasto{' '}
                  <span className="font-semibold text-[#fcd34d]">1vsALL!</span> (utilizzabile
                  in qualsiasi momento della fase di gioco).
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.2 Contatore Punti Live
                </h3>
                <p className="text-[#cbbba0]">
                  Per impostazione predefinita il contatore punti durante la mano è{' '}
                  <span className="font-semibold text-[#f5d078]">nascosto</span>, così si contano i
                  punti a mente fino al riepilogo finale dei 120 punti. Se attivato nelle opzioni
                  della stanza, mostra i punti individuali catturati da ciascun pirata sulla
                  propria targhetta fino alla rivelazione del socio; dopo la rivelazione, ogni
                  targhetta mostra la{' '}
                  <span className="font-semibold text-[#f5d078]">
                    somma totale dei punti della propria squadra
                  </span>
                  .
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  2.3 Personalità dei Bot
                </h3>
                <p className="text-[#cbbba0] mb-2.5">
                  Quando attiva nelle opzioni della stanza, ogni pirata della ciurma AI gioca con
                  uno stile riconoscibile su aste, carte chiamate, rivelazioni tattiche e tagli
                  (senza modificare le regole del gioco):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Jack Sparrow · Imprevedibile:</span>{' '}
                    <span className="text-[#cbbba0]">ama le chiamate a sorpresa su carte basse, resta coperto a lungo e spiazza la difesa.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Davy Jones · Aggressivo:</span>{' '}
                    <span className="text-[#cbbba0]">rilancia alto in asta, taglia i carichi senza esitazione e tenta la chiamata da solo.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Barbossa · Spietato:</span>{' '}
                    <span className="text-[#cbbba0]">prende di mira il leader in classifica, rilancia per ostacolarlo e punisce le aste alte.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Will Turner · Impulsivo:</span>{' '}
                    <span className="text-[#cbbba0]">rilanci decisi, tagli immediati sulle prime prese e rivelazione rapida quando è socio.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Pintel &amp; Ragetti · Guardingo:</span>{' '}
                    <span className="text-[#cbbba0]">aste prudenti, conservano le briscole per il finale e si rivelano solo al sicuro.</span>
                  </div>
                  <div className="rounded-lg bg-[#110c09] border border-white/10 px-3 py-2">
                    <span className="font-semibold text-[#f5d078]">Cotton · Opportunista:</span>{' '}
                    <span className="text-[#cbbba0]">calibra asta e difesa sulla distanza dalla soglia finale e parla di rado al tavolo.</span>
                  </div>
                </div>
              </section>
            </>
          )}

          {isBriscola && activeChapter === 'elo' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.1 Partite Classificate
                </h3>
                <p className="text-[#cbbba0]">
                  Una partita online di Briscola a chiamata a 5 (sempre 5 giocatori al tavolo) è
                  valida per l’ELO e le statistiche classificate quando ci sono{' '}
                  <span className="font-semibold text-[#f5d078]">almeno 2 giocatori loggati</span>,
                  oppure{' '}
                  <span className="font-semibold text-[#f5d078]">
                    1 giocatore loggato contro 4 bot
                  </span>
                  . Se nella stanza sono presenti bot, devono essere tutti di livello{' '}
                  <span className="font-semibold text-[#f5d078]">
                    Avanzato (valutati {ADVANCED_BOT_ELO} ELO) o Maestro (valutati{' '}
                    {MAESTRO_BOT_ELO_BY_GAME.briscola_chiamata} ELO)
                  </span>
                  ; le partite online con bot Principiante o Intermedio oppure con un solo giocatore
                  loggato contro soli ospiti anonimi non incidono sull’ELO e vengono registrate
                  nelle statistiche offline. Se un giocatore loggato si disconnette durante una
                  partita classificata e l’host lo affida a un bot, l’host sceglie il verdetto:{' '}
                  <span className="font-semibold text-[#f5d078]">Sconfitta</span> (ultimo posto ai
                  fini ELO senza ereditare i badge del bot) oppure{' '}
                  <span className="font-semibold text-[#f5d078]">Non conta</span> (escluso dal
                  calcolo ELO della partita). Nelle partite classificate in solitaria contro i bot,
                  abbandonare a partita avviata (dopo almeno 2 mani completate) mentre si è in
                  svantaggio comporta una{' '}
                  <span className="font-semibold text-[#f5d078]">
                    penalità pari a metà dell’ELO previsto per l’ultimo posto
                  </span>
                  ; uscire nelle prime 2 mani oppure in parità o vantaggio non comporta penalità.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.2 Calcolo dell’ELO e Calibrazione
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni nuovo account parte da{' '}
                  <span className="font-semibold text-[#f5d078]">{INITIAL_ELO} ELO</span> su una
                  graduatoria dedicata: si guadagnano o si perdono punti in base al piazzamento
                  finale (dal punteggio più alto al più basso, con parimerito trattati come pareggi)
                  e alla forza degli avversari, con peso proporzionale alla soglia vittoria scelta
                  (3–6 punti). Nelle prime{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {ELO_PLACEMENT_GAMES} partite classificate
                  </span>{' '}
                  le fluttuazioni partono più ampie e si stabilizzano gradualmente fino alla
                  ventesima partita (diventando ancora più stabili nei gradi più alti). Un{' '}
                  <span className="font-semibold text-[#f5d078]">
                    tetto massimo anti-sfortuna alle perdite
                  </span>{' '}
                  protegge sempre dalle partite più negative.
                </p>
              </section>

              <hr className="border-white/10" />

              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  3.3 Classifica Globale
                </h3>
                <p className="text-[#cbbba0]">
                  Dopo{' '}
                  <span className="font-semibold text-[#f5d078]">
                    {LEADERBOARD_MIN_GAMES} partite online valide
                  </span>{' '}
                  si entra nella{' '}
                  <span className="font-semibold text-[#f5d078]">Classifica Globale</span> di
                  Briscola a chiamata a 5, ordinabile per ELO, partite, vittorie, % vittorie, serie
                  massima, aste vinte, % aste riuscite, asta media, volte socio, vittorie da solo
                  vittorie da solo (1 contro 4), sconfitte e storico completo dei badge pirata
                  conquistati.
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-3">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  3.4 Gradi Pirata e Titoli a Vita
                </h3>
                <p className="text-[#cbbba0]">
                  Ogni account ha un grado pirata legato al proprio ELO. Fino a{' '}
                  <span className="font-semibold text-[#f5d078]">1799 ELO</span> i gradi sono
                  dinamici e non prevedono sigle (gli account verificati mostrano la spunta dorata{' '}
                  <span className="inline-flex items-center align-middle mx-0.5">
                    <VerifiedAccountBadge size="xs" />
                  </span>{' '}
                  in lobby, al tavolo e in chat):
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {RULES_BASE_RANKS.map((rank) => (
                    <div
                      key={rank.label}
                      className="flex items-center justify-between sm:flex-col sm:items-start gap-1 rounded-lg bg-[#110c09] border border-white/10 px-3 py-2"
                    >
                      <span className="font-semibold text-[#fdf8ec] text-xs">{rank.label}</span>
                      <span className="text-[11px] font-mono-num text-[#b4a489]">{rank.range}</span>
                    </div>
                  ))}
                </div>
                <p className="text-[#cbbba0]">
                  A partire da <span className="font-semibold text-[#f5d078]">1800 ELO</span> si
                  sbloccano i{' '}
                  <span className="font-semibold text-[#f5d078]">titoli permanenti a vita</span>,
                  calcolati sul tuo <span className="font-semibold text-[#f5d078]">picco ELO</span>{' '}
                  massimo mai raggiunto: una volta conquistato, un titolo resta tuo per sempre anche
                  se il rating attuale dovesse scendere. Non esiste un tetto massimo all’ELO: puoi
                  continuare a salire oltre i 3000 mantenendo il grado supremo di Re dei Pirati. I
                  titoli sono indipendenti per ciascun gioco (in homepage viene mostrato il più alto
                  raggiunto); in lobby, al tavolo, in chat e in classifica la sigla del titolo del
                  gioco attivo sostituisce la spunta gialla:
                </p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {RULES_LIFETIME_TITLES.map((item) => (
                    <div
                      key={item.code}
                      className="flex items-center justify-between gap-2 rounded-lg bg-[#110c09] border border-[#d4a74a]/30 px-3 py-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <PirateTitleTag code={item.code} size="sm" />
                        <span className="font-semibold text-[#fdf8ec] text-xs truncate">
                          {item.label}
                        </span>
                      </div>
                      <span className="text-[11px] font-mono-num text-[#e7c97f] shrink-0">
                        {item.range}
                      </span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {isBriscola && activeChapter === 'badge' && (
            <>
              <section>
                <h3 className="font-display text-base font-semibold text-[#e7c97f] mb-1.5">
                  4.1 Come Funzionano
                </h3>
                <p className="text-[#cbbba0]">
                  Al termine della partita, nella classifica finale vengono assegnati dei{' '}
                  <span className="font-semibold text-[#f5d078]">badge speciali</span> che celebrano
                  imprese, rimonte e colpi di scena avvenuti al tavolo. I badge vengono salvati
                  nelle statistiche dell’account e, quando un’impresa riesce più volte nella stessa
                  partita, mostrano anche il relativo{' '}
                  <span className="font-semibold text-[#f5d078]">moltiplicatore</span>. I badge con
                  moltiplicatore vengono assegnati in classifica finale solo a chi ha realizzato
                  quell’impresa più volte nella partita (a pari merito in caso di parità).
                </p>
              </section>

              <hr className="border-white/10" />

              <section className="space-y-2.5">
                <h3 className="font-display text-base font-semibold text-[#e7c97f]">
                  4.2 Legenda Completa
                </h3>
                <div className="rounded-lg bg-[#110c09] border border-white/10 p-3.5 space-y-2">
                  <dl className="space-y-1.5 text-xs leading-relaxed">
                    {BRISCOLA_AWARD_DEFINITIONS.map((def) => (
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
