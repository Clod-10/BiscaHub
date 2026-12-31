import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, RefreshCw, Trophy, X } from 'lucide-react';
import { PIRATE_AWARD_DEFINITIONS } from '../games/bisca/biscaEngine';
import { TRESSETTE_AWARD_DEFINITIONS } from '../games/tressette/tressetteEngine';
import { BRISCOLA_AWARD_DEFINITIONS } from '../games/briscola/briscolaEngine';
import {
  ALL_GAME_TYPES,
  DEFAULT_GAME_TYPE,
  GAME_CATALOG,
  isPlayableGameType,
  type GameType,
} from '../games/gameTypes';
import {
  RANKED_SOLO_MIN_BOTS,
  type LeaderboardEntry,
  type LeaderboardResponse,
} from '../services/accountProtocol';
import { AccountApiError, fetchLeaderboard } from '../services/accountService';
import {
  GoogleGIcon,
  PirateTitleTag,
  PlayerIdentityBadge,
} from './VerifiedAccountBadge';

export interface LeaderboardModalProps {
  isOpen: boolean;
  initialGameType?: GameType;
  currentUserId: string | null;
  isLoggedIn: boolean;
  onSignIn: () => void;
  onSelectPlayer: (userId: string) => void;
  onClose: () => void;
}

interface SortColumnDef {
  key: string;
  label: string;
  title?: string;
  defaultDir?: 'asc' | 'desc';
  render: (entry: LeaderboardEntry) => string;
}

const BADGE_SHORT_LABELS: Record<string, string> = {
  re_dei_pirati: 'Re Pirati',
  divinita: 'Divinità',
  attonnato: 'Attonn.',
  piccionato: 'Piccion.',
  serpiente: 'Serpiente',
  marraffa: 'Marraffa',
  armadio: 'Armadio',
  armadio_a_parete: 'ARMADIO',
  kamikaze: 'Kamikaze',
  vile: 'Vile',
  miracolato: 'Miracol.',
  ivano: 'Ivano',
  all_in: 'All-In',
  termopili: 'Termopili',
  sarto: 'Sarto',
  bastonato: 'Baston.',
  re_dei_boschi: 'Re Boschi',
  spazzino: 'Spazzino',
  intoccabile: 'Intocc.',
  lupo_solitario: 'Lupo Sol.',
  napoli: 'Napoli',
  asta_audace: 'Miliard.',
  socio_fantasma: '007',
  colpo_di_scena: 'Surprise!',
  difesa_di_ferro: 'Maldini',
  ruba_carico: 'Lupin',
  briscola_minima: 'GOAT',
  rimonta: 'Remuntada',
  re_d_asta: 'Re Asta',
};

function getColumnsForGame(gameType: GameType): SortColumnDef[] {
  const common: SortColumnDef[] = [
    { key: 'elo', label: 'ELO', title: 'Punteggio ELO', render: (e) => String(e.elo) },
    { key: 'gamesPlayed', label: 'Partite', title: 'Partite valide', render: (e) => String(e.gamesPlayed) },
    { key: 'wins', label: 'Vitt.', title: 'Vittorie', render: (e) => String(e.wins) },
    { key: 'winRate', label: '% Vitt.', title: 'Percentuale vittorie', render: (e) => `${e.winRate}%` },
  ];
  const streakCol: SortColumnDef = {
    key: 'bestWinStreak',
    label: 'Serie',
    title: 'Serie di vittorie migliore',
    render: (e) => String(e.bestWinStreak),
  };

  if (gameType === 'bisca') {
    const biscaCols: SortColumnDef[] = [
      streakCol,
      {
        key: 'exactBidRate',
        label: '% Esatte',
        title: '% dichiarazioni esatte',
        render: (e) => `${e.bisca?.exactBidRate ?? 0}%`,
      },
    ];
    const badgeCols: SortColumnDef[] = PIRATE_AWARD_DEFINITIONS.map((def) => ({
      key: `badge:${def.id}`,
      label: BADGE_SHORT_LABELS[def.id] ?? def.label,
      title: `${def.label}: ${def.description}`,
      render: (e) => String(e.bisca?.badges[def.id] ?? 0),
    }));
    return [...common, ...biscaCols, ...badgeCols];
  }

  if (gameType === 'tressette_perdere') {
    const tressetteBadgeCols: SortColumnDef[] = TRESSETTE_AWARD_DEFINITIONS.map((def) => ({
      key: `badge:${def.id}`,
      label: BADGE_SHORT_LABELS[def.id] ?? def.label,
      title: `${def.label}: ${def.description}`,
      render: (e) => String(e.tressette?.badges?.[def.id] ?? 0),
    }));
    return [
      ...common,
      {
        key: 'avgPointsPerHand',
        label: 'Pt/Mano',
        title: 'Punti medi per mano',
        defaultDir: 'asc',
        render: (e) => String(e.tressette?.avgPointsPerHand ?? 0),
      },
      {
        key: 'cappottiMade',
        label: 'Capp. +',
        title: 'Cappotti fatti',
        render: (e) => String(e.tressette?.cappottiMade ?? 0),
      },
      {
        key: 'cappottiSuffered',
        label: 'Capp. −',
        title: 'Cappotti subiti',
        defaultDir: 'asc',
        render: (e) => String(e.tressette?.cappottiSuffered ?? 0),
      },
      {
        key: 'timesLast',
        label: 'Sconfitte',
        title: 'Sconfitte',
        defaultDir: 'asc',
        render: (e) => String(e.tressette?.timesLast ?? 0),
      },
      ...tressetteBadgeCols,
    ];
  }

  const briscolaBadgeCols: SortColumnDef[] = BRISCOLA_AWARD_DEFINITIONS.map((def) => ({
    key: `badge:${def.id}`,
    label: BADGE_SHORT_LABELS[def.id] ?? def.label,
    title: `${def.label}: ${def.description}`,
    render: (e) => String(e.briscola?.badges?.[def.id] ?? 0),
  }));

  return [
    ...common,
    streakCol,
    {
      key: 'auctionsWon',
      label: 'Aste',
      title: 'Aste vinte',
      render: (e) => String(e.briscola?.auctionsWon ?? 0),
    },
    {
      key: 'auctionSuccessRate',
      label: '% Aste',
      title: '% aste riuscite',
      render: (e) => `${e.briscola?.auctionSuccessRate ?? 0}%`,
    },
    {
      key: 'avgAuctionBid',
      label: 'Asta med.',
      title: 'Asta media',
      render: (e) => String(e.briscola?.avgAuctionBid ?? 0),
    },
    {
      key: 'timesPartner',
      label: 'Socio',
      title: 'Volte socio',
      render: (e) => String(e.briscola?.timesPartner ?? 0),
    },
    {
      key: 'soloWins',
      label: '1vs4',
      title: 'Partite da solo vinte',
      render: (e) => String(e.briscola?.soloWins ?? 0),
    },
    {
      key: 'timesLast',
      label: 'Sconfitte',
      title: 'Sconfitte',
      defaultDir: 'asc',
      render: (e) => String(e.briscola?.timesLast ?? 0),
    },
    ...briscolaBadgeCols,
  ];
}

export const LeaderboardModal: React.FC<LeaderboardModalProps> = ({
  isOpen,
  initialGameType = DEFAULT_GAME_TYPE,
  currentUserId,
  isLoggedIn,
  onSignIn,
  onSelectPlayer,
  onClose,
}) => {
  const [gameType, setGameType] = useState<GameType>(initialGameType);
  const [sortBy, setSortBy] = useState<string>('elo');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = React.useRef(0);

  const handleClose = useCallback(() => {
    requestSeqRef.current += 1;
    setGameType(DEFAULT_GAME_TYPE);
    setSortBy('elo');
    setSortDir('desc');
    setData(null);
    setError(null);
    setLoading(false);
    onClose();
  }, [onClose]);

  useEffect(() => {
    if (!isOpen) {
      requestSeqRef.current += 1;
      setGameType(DEFAULT_GAME_TYPE);
      setSortBy('elo');
      setSortDir('desc');
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    setGameType(initialGameType);
    setSortBy('elo');
    setSortDir('desc');
  }, [isOpen, initialGameType]);

  const activeGameMeta = GAME_CATALOG[gameType];
  const isActiveGamePlayable = isPlayableGameType(gameType);

  const columns = useMemo(() => getColumnsForGame(gameType), [gameType]);

  const loadBoard = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    if (!isActiveGamePlayable) {
      setData(null);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetchLeaderboard({ gameType, sortBy, sortDir, limit: 100 });
      if (requestSeqRef.current !== seq) return;
      setData(res);
    } catch (err) {
      if (requestSeqRef.current !== seq) return;
      setError(
        err instanceof AccountApiError
          ? err.message
          : 'Impossibile caricare la classifica. Controlla la connessione.'
      );
    } finally {
      if (requestSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [isActiveGamePlayable, gameType, sortBy, sortDir]);

  useEffect(() => {
    if (!isOpen) return;
    void loadBoard();
  }, [isOpen, loadBoard]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') handleClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleClose]);

  if (!isOpen) return null;

  const handleSort = (col: SortColumnDef) => {
    if (sortBy === col.key) {
      setSortDir((prev) => (prev === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col.key);
      setSortDir(col.defaultDir ?? 'desc');
    }
  };

  return (
    <div
      className="fixed inset-0 z-[65] flex items-center justify-center bg-black/80 p-2 sm:p-4 animate-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="leaderboard-modal-title"
      data-testid="leaderboard-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[92dvh] flex flex-col rounded-xl bg-[#19120d] border border-[#d4a74a]/45 shadow-2xl text-[#f5ecd8] overflow-hidden animate-modal-panel">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-white/10 bg-[#140e0a] shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <Trophy className="w-5 h-5 text-[#f5d078] shrink-0" />
            <div className="min-w-0">
              <h2
                id="leaderboard-modal-title"
                className="font-display text-lg sm:text-2xl font-bold text-[#fdf8ec] truncate"
              >
                Classifica Globale
              </h2>
              <p className="text-[11px] leading-snug text-[#9e8d73] mt-0.5">
                <span className="block">Tocca un’intestazione per ordinare</span>
                <span className="block">Tocca un giocatore per aprire il profilo</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Chiudi classifica"
            className="p-2 rounded-lg text-[#cbbba0] hover:text-white hover:bg-white/10 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Game tabs + Self / Anonymous status strip */}
        <div className="px-4 sm:px-6 pt-3.5 pb-3 border-b border-white/10 space-y-3 bg-[#16100b] shrink-0">
          <div
            role="tablist"
            aria-label="Classifica per gioco"
            className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#100b08] border border-white/10"
          >
            {ALL_GAME_TYPES.map((gid) => {
              const game = GAME_CATALOG[gid];
              const playable = isPlayableGameType(gid);
              const active = gid === gameType;
              return (
                <button
                  key={gid}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => {
                    setGameType(gid);
                    setSortBy('elo');
                    setSortDir('desc');
                  }}
                  className={`min-w-0 py-2 px-1 sm:px-2 rounded-lg text-[11px] sm:text-xs font-semibold transition-colors cursor-pointer flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 ${
                    active
                      ? 'bg-[#d4a74a] text-[#140e09]'
                      : 'text-[#cbbba0] hover:text-white hover:bg-white/5'
                  }`}
                >
                  <span className="truncate max-w-full">{game.label}</span>
                  {!playable && (
                    <span
                      className={`text-[9px] uppercase tracking-wider px-1.5 py-0.2 rounded ${
                        active ? 'bg-[#140e09]/15 text-[#140e09]' : 'bg-white/5 text-[#8f7e64]'
                      }`}
                    >
                      Presto
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {!isLoggedIn && (
            <div className="rounded-lg bg-[#1d150e] border border-[#d4a74a]/35 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-[#e6dac3]">
                Stai consultando la classifica come ospite. Accedi con Google per registrare ELO e statistiche.
              </span>
              <button
                type="button"
                onClick={onSignIn}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] cursor-pointer shrink-0"
              >
                <GoogleGIcon className="w-3.5 h-3.5" />
                Accedi
              </button>
            </div>
          )}

          {isLoggedIn && data?.selfEntry && (
            <div className="rounded-lg bg-[#121a15] border border-[#34d399]/30 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-[#d1fae5] flex flex-wrap items-center gap-x-1.5 gap-y-1">
                {data.selfEntry.leaderboardEligible ? (
                  <>
                    <span>
                      {sortBy === 'elo' && sortDir === 'desc' ? 'La tua posizione:' : 'In questo ordinamento:'}{' '}
                      <strong className="font-mono-num text-[#f5d078]">#{data.selfEntry.rank}</strong>{' '}
                      · ELO{' '}
                      <strong className="font-mono-num text-[#f5d078]">{data.selfEntry.elo}</strong>
                    </span>
                    {data.selfEntry.titleCode && (
                      <PirateTitleTag code={data.selfEntry.titleCode} size="xs" />
                    )}
                  </>
                ) : (
                  <>
                    <span>
                      Hai giocato{' '}
                      <strong className="font-mono-num text-[#f5d078]">
                        {data.selfEntry.gamesPlayed}/{data.minGamesRequired}
                      </strong>{' '}
                      partite online valide per entrare in classifica (ELO attuale:{' '}
                      <strong className="font-mono-num text-[#f5d078]">{data.selfEntry.elo}</strong>).
                    </span>
                    {data.selfEntry.titleCode && (
                      <PirateTitleTag code={data.selfEntry.titleCode} size="xs" />
                    )}
                  </>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Main Table Area */}
        <div className="flex-1 overflow-auto">
          {!isActiveGamePlayable ? (
            <div className="p-8 text-center space-y-1.5">
              <div className="font-display text-lg font-bold text-[#e7c97f]">
                Classifica {activeGameMeta.label} in arrivo
              </div>
              <p className="text-xs text-[#a6957a]">
                Questa classifica si attiverà appena {activeGameMeta.label} sarà disponibile su BiscaHub.
              </p>
            </div>
          ) : loading && !data ? (
            <div
              className="p-4 sm:p-5 space-y-2.5"
              role="status"
              aria-label="Caricamento classifica..."
            >
              {Array.from({ length: 8 }).map((_, idx) => (
                <div
                  key={idx}
                  className="flex items-center justify-between gap-3 rounded-lg bg-[#140e0a] border border-white/6 px-3 py-2.5"
                >
                  <div className="flex items-center gap-2.5 min-w-0 flex-1">
                    <div className="skeleton-bar h-3.5 w-6 rounded" />
                    <div
                      className="skeleton-bar h-3.5 rounded"
                      style={{ width: `${108 + (idx % 4) * 26}px` }}
                    />
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
                    <div className="skeleton-bar h-3.5 w-11 rounded" />
                    <div className="skeleton-bar h-3.5 w-8 rounded hidden sm:block" />
                    <div className="skeleton-bar h-3.5 w-10 rounded hidden sm:block" />
                    <div className="skeleton-bar h-3.5 w-10 rounded hidden md:block" />
                  </div>
                </div>
              ))}
            </div>
          ) : error ? (
            <div className="p-6 text-center space-y-3">
              <p className="text-xs text-[#fca5a5]">{error}</p>
              <button
                type="button"
                onClick={() => void loadBoard()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#d4a74a] text-[#140e09] text-xs font-semibold hover:bg-[#e5b95f] cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Riprova
              </button>
            </div>
          ) : data && data.entries.length === 0 ? (
            <div className="p-8 sm:p-10 text-center space-y-2 max-w-md mx-auto">
              <Trophy className="w-8 h-8 text-[#d4a74a]/65 mx-auto" />
              <div className="font-display text-base font-bold text-[#fdf8ec]">
                Classifica ancora vuota
              </div>
              <p className="text-xs text-[#a6957a] leading-relaxed">
                Per entrare in classifica servono almeno <strong>{data.minGamesRequired} partite online valide</strong> (con almeno 2 giocatori loggati, oppure da solo contro almeno {RANKED_SOLO_MIN_BOTS} bot; i bot presenti devono essere sempre di livello Avanzato o Maestro).
              </p>
            </div>
          ) : data ? (
            <div className="relative">
              <table className="w-full border-collapse text-left text-xs">
                <thead className="sticky top-0 z-20 bg-[#140e0a] border-b border-[#d4a74a]/30 text-[11px]">
                  <tr>
                    <th className="sticky left-0 z-30 bg-[#140e0a] px-3 py-2.5 font-semibold text-[#cbbba0] whitespace-nowrap border-r border-white/10">
                      # · Giocatore
                    </th>
                    {columns.map((col) => {
                      const active = sortBy === col.key;
                      return (
                        <th key={col.key} className="px-2.5 py-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            title={col.title ?? col.label}
                            onClick={() => handleSort(col)}
                            className={`inline-flex items-center gap-1 font-semibold transition-colors cursor-pointer ${
                              active ? 'text-[#f5d078]' : 'text-[#cbbba0] hover:text-white'
                            }`}
                          >
                            <span>{col.label}</span>
                            {active ? (
                              sortDir === 'asc' ? (
                                <ArrowUp className="w-3 h-3 shrink-0" />
                              ) : (
                                <ArrowDown className="w-3 h-3 shrink-0" />
                              )
                            ) : (
                              <ArrowUpDown className="w-2.5 h-2.5 opacity-45 shrink-0" />
                            )}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody className={`divide-y divide-white/8 ${loading ? 'opacity-60' : ''}`}>
                  {data.entries.map((entry) => {
                    const isMe = Boolean(currentUserId && entry.userId === currentUserId);
                    const isCreator = entry.isCreator === true;
                    const rowBg = isCreator
                      ? 'bg-[#251b0e] hover:bg-[#312312] shadow-[inset_0_1px_0_rgba(245,208,120,0.32),inset_0_-1px_0_rgba(245,208,120,0.32)]'
                      : isMe
                        ? 'bg-[#261c10] hover:bg-[#312313]'
                        : 'bg-[#19120d] hover:bg-[#221810]';
                    const stickyBg = isCreator
                      ? 'bg-[#251b0e] border-r-[#d4a74a]/35'
                      : isMe
                        ? 'bg-[#261c10] border-r-white/10'
                        : 'bg-[#19120d] border-r-white/10';
                    return (
                      <tr
                        key={entry.userId}
                        data-creator={isCreator ? 'true' : undefined}
                        onClick={() => onSelectPlayer(entry.userId)}
                        className={`${rowBg} transition-colors cursor-pointer`}
                      >
                        <td
                          className={`sticky left-0 z-10 ${stickyBg} px-3 py-2.5 whitespace-nowrap border-r`}
                        >
                          <div className="flex items-center gap-1.5 max-w-[185px] sm:max-w-[235px]">
                            <span
                              className={`font-mono-num font-bold w-6 shrink-0 ${
                                entry.rank === 1
                                  ? 'text-[#fde047]'
                                  : entry.rank === 2
                                    ? 'text-[#e2e8f0]'
                                    : entry.rank === 3
                                      ? 'text-[#fdba74]'
                                      : 'text-[#a6957a]'
                              }`}
                            >
                              #{entry.rank}
                            </span>
                            <span
                              className={`font-semibold truncate ${
                                isCreator
                                  ? 'text-[#f5d078]'
                                  : isMe
                                    ? 'text-[#f5d078]'
                                    : 'text-[#fdf8ec]'
                              }`}
                            >
                              {entry.nickname}
                            </span>
                            <PlayerIdentityBadge
                              isCreator={isCreator}
                              titleCode={entry.titleCode}
                              verified
                              size="xs"
                            />
                          </div>
                        </td>
                        {columns.map((col) => (
                          <td
                            key={col.key}
                            className={`px-2.5 py-2.5 font-mono-num whitespace-nowrap ${
                              col.key === 'elo'
                                ? 'font-bold text-[#f5d078]'
                                : sortBy === col.key
                                  ? 'text-[#fdf8ec] font-semibold'
                                  : 'text-[#d6cbb8]'
                            }`}
                          >
                            {col.render(entry)}
                          </td>
                        ))}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
};

export default LeaderboardModal;
