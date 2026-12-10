import React from 'react';
import {
  AtSign,
  Bell,
  BellOff,
  BookOpen,
  History,
  LogOut,
  MessageSquare,
  Palette,
  Vibrate,
  Volume2,
  VolumeX,
  Waves,
  X,
} from 'lucide-react';
import { shouldShowRoomLiveChat } from '../../utils/liveChat';
import { TABLE_THEMES, type TableThemeId } from '../../utils/tableThemes';
import { CARD_BACK_OPTIONS, type CardBackId } from '../../utils/cardBacks';
import { useNotificationControl } from '../../hooks/useNotificationControl';

export interface GameTableHeaderProps {
  isOnline: boolean;
  chatOpen: boolean;
  chatUnreadCount: number;
  chatUnreadMentioned: boolean;
  onToggleChat?: () => void;
  onOpenHistory?: () => void;
  onOpenRules: () => void;
  themeMenuOpen: boolean;
  onToggleThemeMenu: () => void;
  tableThemeId: TableThemeId;
  onSelectTheme: (id: TableThemeId) => void;
  cardBackId: CardBackId;
  onSelectCardBack: (id: CardBackId) => void;
  audioMenuOpen: boolean;
  onToggleAudioMenu: () => void;
  muted: boolean;
  onToggleMute: () => void;
  vibrationEnabled: boolean;
  onToggleVibration: () => void;
  ambientEnabled: boolean;
  onToggleAmbient: () => void;
  onRequestLeave: () => void;
  roomError?: string | null;
  onDismissRoomError?: () => void;
}

export const GameTableHeader: React.FC<GameTableHeaderProps> = ({
  isOnline,
  chatOpen,
  chatUnreadCount,
  chatUnreadMentioned,
  onToggleChat,
  onOpenHistory,
  onOpenRules,
  themeMenuOpen,
  onToggleThemeMenu,
  tableThemeId,
  onSelectTheme,
  cardBackId,
  onSelectCardBack,
  audioMenuOpen,
  onToggleAudioMenu,
  muted,
  onToggleMute,
  vibrationEnabled,
  onToggleVibration,
  ambientEnabled,
  onToggleAmbient,
  onRequestLeave,
  roomError = null,
  onDismissRoomError,
}) => {
  const notif = useNotificationControl();

  return (
    <>
      {/* Compact Game HUD Header */}
      <header className="flex items-center justify-between gap-2 sm:gap-4 px-2.5 min-[390px]:px-3 sm:px-5 py-2 sm:py-2.5 border-b border-white/10 bg-[#140e0a]">
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <img
            src="/favicon.png"
            alt="BiscaHub"
            className="w-5 h-5 sm:w-6 sm:h-6 rounded-full shrink-0"
          />
          <span className="font-display text-sm sm:text-base font-bold text-[#fdf8ec] whitespace-nowrap">
            BiscaHub
          </span>
        </div>

        <div className="game-header-actions-container flex-1 min-w-0 sm:flex-none">
          <div className="game-header-actions-row flex items-center justify-end w-full sm:w-auto relative">
            {shouldShowRoomLiveChat(isOnline) && onToggleChat && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onToggleChat();
                }}
                data-testid="gametable-live-chat-toggle"
                aria-pressed={chatOpen}
                aria-label={
                  chatOpen
                    ? 'Chiudi Circus LiveChat'
                    : chatUnreadCount > 0
                      ? chatUnreadMentioned
                        ? `Apri Circus LiveChat (${chatUnreadCount} nuovi messaggi, hai menzioni o risposte)`
                        : `Apri Circus LiveChat (${chatUnreadCount} nuovi messaggi)`
                      : 'Apri Circus LiveChat'
                }
                title={
                  chatOpen
                    ? 'Chiudi Circus LiveChat'
                    : chatUnreadCount > 0
                      ? chatUnreadMentioned
                        ? `${chatUnreadCount} nuovi messaggi (menzione o risposta)`
                        : `${chatUnreadCount} nuovi messaggi in LiveChat`
                      : 'Apri Circus LiveChat'
                }
                className={`game-header-action-slot game-header-action-btn relative inline-flex items-center sm:gap-1.5 rounded-lg border text-xs cursor-pointer whitespace-nowrap transition-all ${
                  chatOpen
                    ? 'border-[#d4a74a] bg-[#241912] text-[#f5d078]'
                    : chatUnreadCount > 0
                      ? 'border-[#f5c451] bg-gradient-to-r from-[#452a0c] via-[#5c3911] to-[#452a0c] text-[#fef08a] shadow-[0_0_16px_rgba(245,196,81,0.45)] animate-chat-unread'
                      : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
                }`}
              >
                <MessageSquare className="game-header-action-icon" />
                <span className="hidden sm:inline">Chat</span>
                {!chatOpen && chatUnreadCount > 0 && (
                  <span className="absolute -top-2 -right-1.5 inline-flex items-center gap-0.5 pointer-events-none">
                    {chatUnreadMentioned && (
                      <span
                        data-testid="gametable-live-chat-mention"
                        aria-label="Menzione o risposta a un tuo messaggio"
                        className="inline-flex items-center justify-center w-[14px] h-[14px] sm:w-[15px] sm:h-[15px] rounded-full bg-[#fbbf24] text-[#140e09] shadow ring-1 ring-[#fef3c7]/60"
                      >
                        <AtSign
                          className="w-[10px] h-[10px] sm:w-[10.5px] sm:h-[10.5px] block"
                          strokeWidth={2.75}
                          aria-hidden="true"
                        />
                      </span>
                    )}
                    <span
                      data-testid="gametable-live-chat-unread"
                      className="min-w-[14px] h-[14px] sm:min-w-[15px] sm:h-[15px] px-1 rounded-full bg-[#fbbf24] text-[#140e09] text-[9px] font-bold font-mono-num flex items-center justify-center shadow ring-1 ring-[#fef3c7]/60"
                    >
                      {chatUnreadCount}
                    </span>
                  </span>
                )}
              </button>
            )}
            {onOpenHistory && (
              <button
                type="button"
                onClick={onOpenHistory}
                aria-label="Apri diario"
                className="game-header-action-slot game-header-action-btn inline-flex items-center sm:gap-1.5 rounded-lg border border-white/12 text-xs text-[#d6cbb8] hover:text-white hover:bg-white/5 cursor-pointer whitespace-nowrap"
              >
                <History className="game-header-action-icon" />
                <span className="hidden sm:inline">Diario</span>
              </button>
            )}
            <button
              type="button"
              onClick={onOpenRules}
              aria-label="Apri regole"
              className="game-header-action-slot game-header-action-btn inline-flex items-center sm:gap-1.5 rounded-lg border border-white/12 text-xs text-[#d6cbb8] hover:text-white hover:bg-white/5 cursor-pointer whitespace-nowrap"
            >
              <BookOpen className="game-header-action-icon" />
              <span className="hidden sm:inline">Regole</span>
            </button>
            <div className="game-header-action-slot relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={onToggleThemeMenu}
                aria-label="Personalizza tavolo e dorso carte"
                title="Cambia sfondo del tavolo o dorso delle carte"
                className={`game-header-action-btn game-header-action-btn-icon-only w-full sm:w-auto inline-flex items-center rounded-lg border text-xs cursor-pointer transition-colors ${
                  themeMenuOpen
                    ? 'border-[#d4a74a] bg-[#241912] text-[#f5d078]'
                    : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
                }`}
              >
                <Palette className="game-header-action-icon" />
              </button>
              {themeMenuOpen && (
                <div
                  data-testid="customization-popover"
                  className="fixed inset-x-2 top-12 mx-auto w-[min(340px,calc(100vw-1rem))] sm:inset-x-auto sm:mx-0 sm:absolute sm:right-0 sm:top-full sm:mt-1.5 sm:w-[328px] z-50 rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-2.5 shadow-2xl grid grid-cols-2 gap-2"
                >
                  {/* Left Column: Table Background */}
                  <div className="min-w-0 pr-2 border-r border-white/10 space-y-1">
                    <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                      Sfondo Tavolo
                    </div>
                    {TABLE_THEMES.map((theme) => (
                      <button
                        key={theme.id}
                        type="button"
                        onClick={() => onSelectTheme(theme.id)}
                        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                          tableThemeId === theme.id
                            ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                            : 'text-[#e6dac3] hover:bg-white/5'
                        }`}
                      >
                        <span
                          className="w-3 h-3 rounded-full border border-white/25 shrink-0"
                          style={{ backgroundColor: theme.swatchColor }}
                        />
                        <span className="truncate">{theme.label}</span>
                      </button>
                    ))}
                  </div>

                  {/* Right Column: Card Back */}
                  <div className="min-w-0 space-y-1">
                    <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                      Dorso Carte
                    </div>
                    {CARD_BACK_OPTIONS.map((back) => (
                      <button
                        key={back.id}
                        type="button"
                        onClick={() => onSelectCardBack(back.id)}
                        className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                          cardBackId === back.id
                            ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                            : 'text-[#e6dac3] hover:bg-white/5'
                        }`}
                      >
                        <span
                          className="w-2.5 h-3.5 rounded-[2px] border border-white/30 shrink-0"
                          style={{ backgroundColor: back.swatchColor }}
                        />
                        <span className="truncate">{back.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
            {isOnline && notif.supported && (
              <button
                type="button"
                data-testid="game-notifications-toggle"
                onClick={() => void notif.toggleNotifications()}
                aria-pressed={notif.isActive}
                aria-label={
                  notif.permission === 'denied'
                    ? 'Notifiche bloccate dal browser'
                    : notif.isActive
                      ? 'Disattiva avvisi turno'
                      : 'Attiva avvisi turno'
                }
                title={
                  notif.permission === 'denied'
                    ? 'Notifiche bloccate dalle impostazioni del browser'
                    : notif.isActive
                      ? 'Avvisi turno attivi (quando cambi scheda o app)'
                      : 'Attiva avvisi turno in background'
                }
                className={`game-header-action-slot game-header-action-btn game-header-action-btn-icon-only inline-flex items-center rounded-lg border cursor-pointer transition-colors ${
                  notif.isActive
                    ? 'border-[#d4a74a]/60 bg-[#231910] text-[#f5d078]'
                    : notif.permission === 'denied'
                      ? 'border-white/10 text-[#7e725f]'
                      : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
                }`}
              >
                {notif.isActive ? (
                  <Bell className="game-header-action-icon" />
                ) : (
                  <BellOff className="game-header-action-icon" />
                )}
              </button>
            )}
            <div className="game-header-action-slot relative" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                onClick={onToggleAudioMenu}
                data-testid="audio-controls-toggle"
                aria-expanded={audioMenuOpen}
                aria-haspopup="menu"
                aria-label="Opzioni audio, vibrazione e onde"
                title="Suoni, vibrazione e onde"
                className={`game-header-action-btn game-header-action-btn-icon-only w-full sm:w-auto inline-flex items-center rounded-lg border cursor-pointer transition-colors ${
                  audioMenuOpen
                    ? 'border-[#d4a74a] bg-[#241912] text-[#f5d078]'
                    : !muted
                      ? 'border-[#d4a74a]/60 bg-[#231910] text-[#f5d078]'
                      : 'border-white/12 text-[#d6cbb8] hover:text-white hover:bg-white/5'
                }`}
              >
                {muted ? (
                  <VolumeX className="game-header-action-icon" />
                ) : (
                  <Volume2 className="game-header-action-icon" />
                )}
              </button>
              {audioMenuOpen && (
                <div
                  data-testid="audio-controls-popover"
                  role="menu"
                  aria-label="Controlli audio e vibrazione"
                  className="absolute right-0 top-full mt-1.5 w-[178px] z-50 rounded-xl bg-[#19120d] border border-[#d4a74a]/45 p-2 shadow-2xl space-y-1"
                >
                  <div className="px-2 py-0.5 text-[10px] uppercase tracking-wider text-[#9e8d73] font-semibold">
                    Audio e Feedback
                  </div>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={!muted}
                    onClick={onToggleMute}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                      !muted
                        ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                        : 'text-[#e6dac3] hover:bg-white/5'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      {muted ? (
                        <VolumeX className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <Volume2 className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">Suoni</span>
                    </span>
                    <span className="text-[10px] font-mono-num uppercase opacity-80">
                      {muted ? 'Off' : 'On'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={vibrationEnabled}
                    onClick={onToggleVibration}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                      vibrationEnabled
                        ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                        : 'text-[#e6dac3] hover:bg-white/5'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Vibrate className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Vibrazione</span>
                    </span>
                    <span className="text-[10px] font-mono-num uppercase opacity-80">
                      {vibrationEnabled ? 'On' : 'Off'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={ambientEnabled && !muted}
                    onClick={onToggleAmbient}
                    className={`w-full flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg text-xs text-left cursor-pointer transition-colors whitespace-nowrap ${
                      ambientEnabled && !muted
                        ? 'bg-[#2a1f16] text-[#f5d078] font-semibold'
                        : 'text-[#e6dac3] hover:bg-white/5'
                    }`}
                  >
                    <span className="inline-flex items-center gap-2 min-w-0">
                      <Waves className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Onde</span>
                    </span>
                    <span className="text-[10px] font-mono-num uppercase opacity-80">
                      {ambientEnabled && !muted ? 'On' : 'Off'}
                    </span>
                  </button>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRequestLeave();
              }}
              aria-label="Esci dalla partita"
              className="game-header-action-slot game-header-action-btn inline-flex items-center sm:gap-1.5 rounded-lg border border-white/12 text-xs text-[#d6cbb8] hover:text-white hover:bg-white/5 cursor-pointer whitespace-nowrap"
            >
              <LogOut className="game-header-action-icon" />
              <span className="hidden sm:inline">Esci</span>
            </button>
          </div>
        </div>
      </header>

      {roomError && (
        <div
          role="alert"
          data-testid="gametable-sync-error"
          className="mx-2 sm:mx-6 mt-2 max-w-7xl self-center w-[calc(100%-1rem)] sm:w-[calc(100%-3rem)] rounded-lg bg-[#2a1212] border border-[#f87171]/45 px-3 py-2 text-xs text-[#fca5a5] flex items-center justify-between gap-2 shadow-lg"
        >
          <span>{roomError}</span>
          {onDismissRoomError && (
            <button
              type="button"
              onClick={onDismissRoomError}
              aria-label="Chiudi avviso"
              className="p-1 rounded hover:bg-white/10 text-[#fca5a5] hover:text-white cursor-pointer shrink-0"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </>
  );
};
