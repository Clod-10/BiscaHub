import type { TableThemeId } from './tableThemes';

const HOMEPAGE_THEME_URL = '/assets/audio/hes_a_pirate_instrumental.mp3';
const SFX_BEER_CLINK_URL = '/assets/audio/beer_clink.mp3';
const SFX_BEER_CLINK_VOLUME = 0.45;
const SFX_CARD_RIFFLE_URL = '/assets/audio/card_riffle_shuffle.mp3';
const SFX_CARD_DEAL_URL = '/assets/audio/card_deal_slide.mp3';
const FOLEY_SFX_URLS = [SFX_BEER_CLINK_URL, SFX_CARD_RIFFLE_URL, SFX_CARD_DEAL_URL] as const;

const POKEMON_CRY_URLS: Partial<Record<TableThemeId, string>> = {
  emerald: '/assets/pokemon/cries/rayquaza.mp3',
  abyss: '/assets/pokemon/cries/kyogre.mp3',
  mahogany: '/assets/pokemon/cries/groudon.mp3',
  togepi: '/assets/pokemon/cries/togepi.mp3',
  jigglypuff: '/assets/pokemon/cries/jigglypuff.mp3',
  upisdown: '/assets/audio/up_is_down_sparrow.mp3?v=20261204',
};

const THEME_SOUND_VOLUMES: Partial<Record<TableThemeId, number>> = {
  upisdown: 1.15,
};
const DEFAULT_THEME_SOUND_VOLUME = 0.42;

const HOMEPAGE_THEME_VOLUME_DESKTOP = 0.032;
const HOMEPAGE_THEME_VOLUME_MOBILE = 0.13;

function isMobileAudioDevice(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return false;
  const isCoarsePointer =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;
  const uaMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent ?? ''
  );
  return isCoarsePointer || uaMobile || window.innerWidth < 640;
}

function getHomepageThemeVolume(): number {
  return isMobileAudioDevice() ? HOMEPAGE_THEME_VOLUME_MOBILE : HOMEPAGE_THEME_VOLUME_DESKTOP;
}

const AUDIO_MUTED_KEY = 'biscahub_audio_muted_v1';
const AUDIO_AMBIENT_KEY = 'biscahub_ambient_waves_v1';

function readBoolPref(key: string, fallback: boolean): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return fallback;
    const raw = window.localStorage.getItem(key);
    if (raw === '1') return true;
    if (raw === '0') return false;
  } catch {
    // Ignore storage restrictions
  }
  return fallback;
}

function writeBoolPref(key: string, value: boolean): void {
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(key, value ? '1' : '0');
    }
  } catch {
    // Ignore storage restrictions
  }
}

class SoundEngine {
  private ctx: AudioContext | null = null;
  private unlocked = false;
  public muted = readBoolPref(AUDIO_MUTED_KEY, false);

  private ambientNodes: AudioNode[] = [];
  private ambientStops: (() => void)[] = [];
  private ambientNoiseBuffer: AudioBuffer | null = null;
  // Waves default disabled; persisted once toggled by the user.
  public ambientEnabled = readBoolPref(AUDIO_AMBIENT_KEY, false);

  // Real "He's a Pirate" homepage theme state (toggled silently via Spacebar on PC)
  public homepageActive = false;
  public homepageMusicEnabled = true;
  private themeAudio: HTMLAudioElement | null = null;
  private themeSource: AudioBufferSourceNode | null = null;
  private themeGain: GainNode | null = null;
  private themeBuffer: AudioBuffer | null = null;
  private themeRawPromise: Promise<ArrayBuffer | null> | null = null;
  private themeOffsetSec = 0;
  private themeStartedAtCtxTime: number | null = null;
  private themeRequestToken = 0;
  private themeActivePlayback = false;

  // Real official Pokémon cry state
  private activeCryAudio: HTMLAudioElement | null = null;
  private activeCrySource: AudioBufferSourceNode | null = null;
  private cryDelayTimer: ReturnType<typeof setTimeout> | null = null;
  private cryCache: Map<string, HTMLAudioElement> = new Map();
  private cryRawCache: Map<string, ArrayBuffer> = new Map();
  private cryBufferCache: Map<string, AudioBuffer> = new Map();
  private cryPreloadStarted = false;
  private cryRequestToken = 0;

  // Real CC0 Foley SFX caches (beer clink, card riffle shuffle, card deal slide)
  private sfxRawCache: Map<string, ArrayBuffer> = new Map();
  private sfxBufferCache: Map<string, AudioBuffer> = new Map();
  private sfxFetchPromises: Map<string, Promise<ArrayBuffer | null>> = new Map();
  private sfxPreloadStarted = false;

  constructor() {
    if (typeof window !== 'undefined') {
      const unlock = (event?: Event) => {
        const isSpaceKey =
          typeof KeyboardEvent !== 'undefined' &&
          event instanceof KeyboardEvent &&
          (event.code === 'Space' || event.key === ' ');
        this.unlocked = true;
        if (!this.isAppHidden()) {
          if (!this.ctx && !this.muted) {
            this.ensureCtx();
          }
          this.preloadFoleySamples();
          this.resumeContextIfNeeded();
          if (this.ambientEnabled && !this.muted) {
            this.startAmbient();
          }
          if (!isSpaceKey && this.homepageActive && this.homepageMusicEnabled && !this.muted) {
            this.startHomepageTheme();
          }
        }
        // Only detach unlock listeners once an AudioContext has actually been created
        if (this.ctx) {
          window.removeEventListener('pointerdown', unlock, true);
          window.removeEventListener('keydown', unlock, true);
          window.removeEventListener('touchstart', unlock, true);
        }
      };
      window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
      window.addEventListener('keydown', unlock, { capture: true, passive: true });
      window.addEventListener('touchstart', unlock, { capture: true, passive: true });

      const onVisibilityChange = () => {
        if (this.isAppHidden()) {
          this.pauseAllForBackground();
        } else {
          this.resumeAfterForeground();
        }
      };
      if (typeof document !== 'undefined') {
        document.addEventListener('visibilitychange', onVisibilityChange);
      }
      window.addEventListener('pagehide', () => this.pauseAllForBackground());
      window.addEventListener('pageshow', () => {
        if (!this.isAppHidden()) {
          this.resumeAfterForeground();
        }
      });

      const schedulePreload = () => {
        this.preloadHomepageThemeRaw();
      };
      const ric = (window as unknown as {
        requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      }).requestIdleCallback;
      if (typeof ric === 'function') {
        ric(schedulePreload, { timeout: 600 });
      } else {
        window.setTimeout(schedulePreload, 450);
      }
    }
  }

  private isAppHidden(): boolean {
    if (typeof document === 'undefined') return false;
    return document.hidden || document.visibilityState !== 'visible';
  }

  private pauseAllForBackground() {
    this.pauseHomepageTheme();
    this.stopAmbient();
    this.stopPokemonCry();
    if (this.ctx && this.ctx.state === 'running') {
      this.ctx.suspend().catch(() => {});
    }
  }

  private resumeContextIfNeeded() {
    if (!this.ctx) return;
    // Handle both standard 'suspended' and iOS Safari 'interrupted' AudioContext states
    const st = this.ctx.state as string;
    if (st === 'suspended' || st === 'interrupted') {
      this.ctx.resume().catch(() => {});
    }
  }

  private resumeAfterForeground() {
    if (this.muted || this.isAppHidden()) return;
    this.resumeContextIfNeeded();
    if (this.ambientEnabled) {
      this.startAmbient();
    }
    if (this.homepageActive && this.homepageMusicEnabled) {
      this.startHomepageTheme();
    }
  }

  private preloadHomepageThemeRaw(): Promise<ArrayBuffer | null> {
    if (this.themeRawPromise) return this.themeRawPromise;
    if (typeof fetch === 'undefined') {
      return Promise.resolve(null);
    }
    const pending = fetch(HOMEPAGE_THEME_URL)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .catch(() => null)
      .then((buf) => {
        if (!buf && this.themeRawPromise === pending) {
          // Allow future retries after transient offline failure
          this.themeRawPromise = null;
        }
        return buf;
      });
    this.themeRawPromise = pending;
    return pending;
  }

  private hasGestureActivation(): boolean {
    if (this.unlocked) return true;
    if (typeof navigator !== 'undefined') {
      const ua = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation;
      if (ua?.hasBeenActive) {
        this.unlocked = true;
        return true;
      }
    }
    return false;
  }

  private ensureCtx(): AudioContext | null {
    if (this.muted || typeof window === 'undefined' || this.isAppHidden()) return null;
    if (!this.hasGestureActivation()) return null;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    this.resumeContextIfNeeded();
    this.preloadFoleySamples();
    return this.ctx;
  }

  private fetchSfxRaw(url: string): Promise<ArrayBuffer | null> {
    const cached = this.sfxRawCache.get(url);
    if (cached) return Promise.resolve(cached);
    const inFlight = this.sfxFetchPromises.get(url);
    if (inFlight) return inFlight;
    if (typeof fetch === 'undefined') return Promise.resolve(null);

    const promise = fetch(url)
      .then((res) => (res.ok ? res.arrayBuffer() : null))
      .then((buf) => {
        if (!buf) {
          this.sfxFetchPromises.delete(url);
          return null;
        }
        this.sfxRawCache.set(url, buf);
        if (this.ctx && !this.sfxBufferCache.has(url)) {
          this.ctx
            .decodeAudioData(buf.slice(0))
            .then((decoded) => {
              this.sfxBufferCache.set(url, decoded);
            })
            .catch(() => {});
        }
        return buf;
      })
      .catch(() => {
        this.sfxFetchPromises.delete(url);
        return null;
      });
    this.sfxFetchPromises.set(url, promise);
    return promise;
  }

  private preloadFoleySamples() {
    if (this.sfxPreloadStarted || typeof fetch === 'undefined') return;
    this.sfxPreloadStarted = true;
    for (const url of FOLEY_SFX_URLS) {
      void this.fetchSfxRaw(url);
    }
  }

  private async ensureSfxBuffer(ctx: AudioContext, url: string): Promise<AudioBuffer | null> {
    const cached = this.sfxBufferCache.get(url);
    if (cached) return cached;
    const raw = await this.fetchSfxRaw(url);
    if (!raw) return null;
    try {
      const decoded = await ctx.decodeAudioData(raw.slice(0));
      this.sfxBufferCache.set(url, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  private playDecodedSfxBuffer(
    ctx: AudioContext,
    buffer: AudioBuffer,
    opts: { offsetSec?: number; volume?: number; playbackRate?: number } = {}
  ) {
    const startAt = ctx.currentTime + Math.max(0, opts.offsetSec ?? 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = opts.playbackRate ?? 1;
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(Math.max(0, Math.min(1, opts.volume ?? 0.6)), startAt);
    source.connect(gain).connect(ctx.destination);
    source.start(startAt);
  }

  private playHtmlAudioOneShot(url: string, volume: number, playbackRate: number = 1) {
    if (typeof Audio === 'undefined' || this.muted || this.isAppHidden()) return;
    try {
      const audio = new Audio(url);
      audio.volume = Math.max(0, Math.min(1, volume));
      audio.playbackRate = playbackRate;
      const playPromise = audio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    } catch {
      // Ignore Audio playback errors
    }
  }

  setHomepageActive(active: boolean) {
    this.homepageActive = active;
    if (active && this.homepageMusicEnabled && !this.muted && !this.isAppHidden()) {
      this.startHomepageTheme();
    } else if (!active) {
      this.stopHomepageTheme();
    }
  }

  toggleHomepageMusic(): boolean {
    this.unlocked = true;
    const isCurrentlyPlaying =
      this.themeActivePlayback ||
      Boolean(this.themeSource) ||
      Boolean(this.themeAudio && !this.themeAudio.paused);

    if (this.homepageMusicEnabled && isCurrentlyPlaying) {
      this.homepageMusicEnabled = false;
      this.pauseHomepageTheme();
      return false;
    }

    this.homepageMusicEnabled = true;
    if (this.homepageActive && !this.muted && !this.isAppHidden()) {
      this.startHomepageTheme();
    }
    return true;
  }

  private startDecodedThemeBuffer(ctx: AudioContext, buffer: AudioBuffer) {
    if (
      !this.homepageActive ||
      !this.homepageMusicEnabled ||
      this.muted ||
      this.isAppHidden()
    ) {
      return;
    }
    if (this.themeSource) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(getHomepageThemeVolume(), ctx.currentTime);
    source.connect(gain).connect(ctx.destination);

    const safeOffset =
      buffer.duration > 0 ? ((this.themeOffsetSec % buffer.duration) + buffer.duration) % buffer.duration : 0;
    this.themeSource = source;
    this.themeGain = gain;
    this.themeStartedAtCtxTime = ctx.currentTime - safeOffset;
    source.start(0, safeOffset);
  }

  private startFallbackThemeAudioElement() {
    if (
      typeof Audio === 'undefined' ||
      !this.homepageActive ||
      !this.homepageMusicEnabled ||
      this.muted ||
      this.isAppHidden()
    ) {
      return;
    }
    const targetVol = getHomepageThemeVolume();
    if (!this.themeAudio) {
      const audio = new Audio(HOMEPAGE_THEME_URL);
      audio.loop = true;
      audio.preload = 'auto';
      audio.volume = targetVol;
      this.themeAudio = audio;
    }
    this.themeAudio.volume = targetVol;
    if (this.themeAudio.paused) {
      const playPromise = this.themeAudio.play();
      if (playPromise && typeof playPromise.catch === 'function') {
        playPromise.catch(() => {});
      }
    }
  }

  startHomepageTheme() {
    if (
      typeof window === 'undefined' ||
      !this.homepageActive ||
      !this.homepageMusicEnabled ||
      this.muted ||
      this.isAppHidden() ||
      !this.hasGestureActivation()
    ) {
      return;
    }

    if (this.themeSource) return;

    this.themeActivePlayback = true;
    const ctx = this.ensureCtx();
    if (ctx) {
      if (this.themeBuffer) {
        this.startDecodedThemeBuffer(ctx, this.themeBuffer);
        return;
      }
      const reqToken = ++this.themeRequestToken;
      void this.preloadHomepageThemeRaw().then((raw) => {
        if (
          reqToken !== this.themeRequestToken ||
          !this.homepageActive ||
          !this.homepageMusicEnabled ||
          this.muted ||
          this.isAppHidden()
        ) {
          return;
        }
        if (!raw) {
          this.startFallbackThemeAudioElement();
          return;
        }
        ctx
          .decodeAudioData(raw.slice(0))
          .then((decoded) => {
            this.themeBuffer = decoded;
            if (reqToken === this.themeRequestToken) {
              this.startDecodedThemeBuffer(ctx, decoded);
            }
          })
          .catch(() => {
            if (reqToken === this.themeRequestToken) {
              this.startFallbackThemeAudioElement();
            }
          });
      });
      return;
    }

    this.startFallbackThemeAudioElement();
  }

  private pauseHomepageTheme() {
    this.themeActivePlayback = false;
    this.themeRequestToken += 1;
    if (this.themeSource) {
      if (this.ctx && this.themeStartedAtCtxTime !== null && this.themeBuffer && this.themeBuffer.duration > 0) {
        this.themeOffsetSec = (this.ctx.currentTime - this.themeStartedAtCtxTime) % this.themeBuffer.duration;
      }
      try {
        this.themeSource.stop();
        this.themeSource.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      this.themeSource = null;
    }
    if (this.themeGain) {
      try {
        this.themeGain.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      this.themeGain = null;
    }
    this.themeStartedAtCtxTime = null;
    if (this.themeAudio) {
      try {
        this.themeAudio.pause();
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  stopHomepageTheme() {
    this.pauseHomepageTheme();
    this.themeOffsetSec = 0;
    if (this.themeAudio) {
      try {
        this.themeAudio.currentTime = 0;
      } catch {
        // Ignore cleanup errors
      }
    }
  }

  startAmbient() {
    if (!this.ambientEnabled || this.muted || this.ambientNodes.length > 0) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;

    // 8-second pink/brown noise buffer cached once per AudioContext to avoid main-thread spikes on toggle
    let buffer = this.ambientNoiseBuffer;
    if (!buffer || buffer.sampleRate !== ctx.sampleRate) {
      const length = ctx.sampleRate * 8;
      buffer = ctx.createBuffer(1, length, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      let b0 = 0;
      let b1 = 0;
      let b2 = 0;
      let b3 = 0;
      let b4 = 0;
      let b5 = 0;
      let b6 = 0;
      for (let i = 0; i < length; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        const pink = b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362;
        b6 = white * 0.115926;
        data[i] = Math.max(-1, Math.min(1, pink * 0.11));
      }
      this.ambientNoiseBuffer = buffer;
    }

    const masterGain = ctx.createGain();
    masterGain.gain.setValueAtTime(0.001, ctx.currentTime);
    masterGain.gain.linearRampToValueAtTime(0.22, ctx.currentTime + 1.4);
    masterGain.connect(ctx.destination);

    // Layer 1: Deep ocean swell rolling under the hull
    const swellSrc = ctx.createBufferSource();
    swellSrc.buffer = buffer;
    swellSrc.loop = true;

    const swellFilter = ctx.createBiquadFilter();
    swellFilter.type = 'lowpass';
    swellFilter.frequency.value = 230;
    swellFilter.Q.value = 0.8;

    const swellGain = ctx.createGain();
    swellGain.gain.value = 0.65;

    const swellLfo = ctx.createOscillator();
    swellLfo.type = 'sine';
    swellLfo.frequency.value = 0.095;

    const swellFilterMod = ctx.createGain();
    swellFilterMod.gain.value = 140;
    const swellAmpMod = ctx.createGain();
    swellAmpMod.gain.value = 0.32;

    swellLfo.connect(swellFilterMod).connect(swellFilter.frequency);
    swellLfo.connect(swellAmpMod).connect(swellGain.gain);
    swellSrc.connect(swellFilter).connect(swellGain).connect(masterGain);

    // Layer 2: Soft foamy surf cresting and receding out of phase
    const surfSrc = ctx.createBufferSource();
    surfSrc.buffer = buffer;
    surfSrc.loop = true;
    surfSrc.playbackRate.value = 0.92;

    const surfFilter = ctx.createBiquadFilter();
    surfFilter.type = 'bandpass';
    surfFilter.frequency.value = 720;
    surfFilter.Q.value = 0.65;

    const surfGain = ctx.createGain();
    surfGain.gain.value = 0.28;

    const surfLfo = ctx.createOscillator();
    surfLfo.type = 'sine';
    surfLfo.frequency.value = 0.135;

    const surfFilterMod = ctx.createGain();
    surfFilterMod.gain.value = 340;
    const surfAmpMod = ctx.createGain();
    surfAmpMod.gain.value = 0.24;

    surfLfo.connect(surfFilterMod).connect(surfFilter.frequency);
    surfLfo.connect(surfAmpMod).connect(surfGain.gain);
    surfSrc.connect(surfFilter).connect(surfGain).connect(masterGain);

    swellSrc.start();
    swellLfo.start();
    surfSrc.start(0, 2.3);
    surfLfo.start();

    this.ambientNodes = [
      masterGain,
      swellSrc,
      swellFilter,
      swellGain,
      swellLfo,
      swellFilterMod,
      swellAmpMod,
      surfSrc,
      surfFilter,
      surfGain,
      surfLfo,
      surfFilterMod,
      surfAmpMod,
    ];
    this.ambientStops = [
      () => swellSrc.stop(),
      () => swellLfo.stop(),
      () => surfSrc.stop(),
      () => surfLfo.stop(),
    ];
  }

  stopAmbient() {
    for (const stopFn of this.ambientStops) {
      try {
        stopFn();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.ambientStops = [];
    for (const node of this.ambientNodes) {
      try {
        node.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    }
    this.ambientNodes = [];
  }

  stopPokemonCry() {
    this.cryRequestToken += 1;
    if (this.cryDelayTimer !== null) {
      clearTimeout(this.cryDelayTimer);
      this.cryDelayTimer = null;
    }
    if (this.activeCrySource) {
      try {
        this.activeCrySource.stop();
        this.activeCrySource.disconnect();
      } catch {
        // Ignore cleanup errors
      }
      this.activeCrySource = null;
    }
    if (this.activeCryAudio) {
      try {
        this.activeCryAudio.pause();
        this.activeCryAudio.currentTime = 0;
      } catch {
        // Ignore cleanup errors
      }
      this.activeCryAudio = null;
    }
  }

  setMuted(nextMuted: boolean) {
    this.muted = nextMuted;
    writeBoolPref(AUDIO_MUTED_KEY, nextMuted);
    if (nextMuted) {
      this.stopAmbient();
      this.stopHomepageTheme();
      this.stopPokemonCry();
    } else if (!this.isAppHidden()) {
      if (this.ambientEnabled) {
        this.startAmbient();
      }
      if (this.homepageActive && this.homepageMusicEnabled) {
        this.startHomepageTheme();
      }
    }
  }

  toggleAmbient(): boolean {
    this.ambientEnabled = !this.ambientEnabled;
    writeBoolPref(AUDIO_AMBIENT_KEY, this.ambientEnabled);
    if (this.ambientEnabled && !this.muted && !this.isAppHidden()) {
      this.unlocked = true;
      this.startAmbient();
    } else {
      this.stopAmbient();
    }
    return this.ambientEnabled;
  }

  preloadPokemonCries() {
    if (this.cryPreloadStarted || typeof window === 'undefined' || typeof fetch === 'undefined') {
      return;
    }
    this.cryPreloadStarted = true;
    const urls = Object.values(POKEMON_CRY_URLS).filter((u): u is string => Boolean(u));
    const ctx = this.ensureCtx();

    for (const url of urls) {
      if (typeof Audio !== 'undefined' && !this.cryCache.has(url)) {
        const el = new Audio(url);
        el.preload = 'auto';
        el.volume = 0.42;
        this.cryCache.set(url, el);
      }
      fetch(url)
        .then((res) => (res.ok ? res.arrayBuffer() : null))
        .then((buf) => {
          if (!buf) return;
          this.cryRawCache.set(url, buf);
          if (ctx && !this.cryBufferCache.has(url)) {
            return ctx
              .decodeAudioData(buf.slice(0))
              .then((decoded) => {
                this.cryBufferCache.set(url, decoded);
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
    }
  }

  private playDecodedCryBuffer(ctx: AudioContext, buffer: AudioBuffer, volume: number) {
    if (this.muted || this.isAppHidden()) return;
    this.stopPokemonCry();
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = volume;
    source.connect(gain).connect(ctx.destination);
    source.onended = () => {
      if (this.activeCrySource === source) {
        this.activeCrySource = null;
      }
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // Ignore cleanup errors
      }
    };
    this.activeCrySource = source;
    source.start(0);
  }

  playPokemonCry(themeId: TableThemeId) {
    const cryUrl = POKEMON_CRY_URLS[themeId];
    if (!cryUrl || this.muted || typeof window === 'undefined' || this.isAppHidden()) {
      return;
    }
    const targetVolume = THEME_SOUND_VOLUMES[themeId] ?? DEFAULT_THEME_SOUND_VOLUME;
    this.unlocked = true;
    this.stopPokemonCry();
    const myToken = ++this.cryRequestToken;

    const ctx = this.ensureCtx();
    const delayMs = themeId === 'upisdown' ? 500 : 0;

    const triggerPlayback = () => {
      if (myToken !== this.cryRequestToken || this.muted || this.isAppHidden()) {
        return;
      }
      const cachedBuffer = this.cryBufferCache.get(cryUrl);
      if (ctx && cachedBuffer) {
        this.playDecodedCryBuffer(ctx, cachedBuffer, targetVolume);
        return;
      }

      const rawBuf = this.cryRawCache.get(cryUrl);
      if (ctx && rawBuf) {
        ctx
          .decodeAudioData(rawBuf.slice(0))
          .then((decoded) => {
            this.cryBufferCache.set(cryUrl, decoded);
            if (myToken === this.cryRequestToken && !this.muted && !this.isAppHidden()) {
              this.playDecodedCryBuffer(ctx, decoded, targetVolume);
            }
          })
          .catch(() => {
            if (myToken === this.cryRequestToken && !this.muted && !this.isAppHidden()) {
              this.playCryAudioElement(cryUrl, targetVolume);
            }
          });
        return;
      }

      this.playCryAudioElement(cryUrl, targetVolume);
    };

    if (delayMs > 0) {
      this.cryDelayTimer = setTimeout(() => {
        this.cryDelayTimer = null;
        triggerPlayback();
      }, delayMs);
    } else {
      triggerPlayback();
    }
  }

  private playCryAudioElement(cryUrl: string, volume: number) {
    if (typeof Audio === 'undefined' || this.muted || this.isAppHidden()) return;
    let cry = this.cryCache.get(cryUrl);
    if (!cry) {
      cry = new Audio(cryUrl);
      cry.preload = 'auto';
      this.cryCache.set(cryUrl, cry);
    }
    cry.volume = Math.max(0, Math.min(1, volume));

    try {
      cry.currentTime = 0;
    } catch {
      // Ignore seek before metadata ready
    }
    this.activeCryAudio = cry;
    const playPromise = cry.play();
    if (playPromise && typeof playPromise.catch === 'function') {
      playPromise.catch(() => {});
    }
  }

  playShipBell(subtle: boolean = false) {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const strikes = subtle ? [0] : [0, 0.24];
    const partials = [
      { freq: 880, amp: 0.14, decay: 0.95 },
      { freq: 1760, amp: 0.08, decay: 0.65 },
      { freq: 2490, amp: 0.055, decay: 0.45 },
      { freq: 3420, amp: 0.03, decay: 0.3 },
    ];
    const masterScale = subtle ? 0.5 : 1.0;

    for (const offset of strikes) {
      const t0 = now + offset;
      for (const p of partials) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(p.freq, t0);
        gain.gain.setValueAtTime(0.0001, t0);
        gain.gain.linearRampToValueAtTime(p.amp * masterScale, t0 + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, t0 + p.decay);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t0);
        osc.stop(t0 + p.decay + 0.02);
      }
    }
  }

  playCardSelect() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(380, now);
    osc.frequency.exponentialRampToValueAtTime(520, now + 0.035);
    gain.gain.setValueAtTime(0.045, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.04);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.045);
  }

  playTurnAlert() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [659.25, 987.77].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.045);
      gain.gain.setValueAtTime(0.001, now + idx * 0.045);
      gain.gain.linearRampToValueAtTime(idx === 0 ? 0.065 : 0.045, now + idx * 0.045 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.045 + 0.22);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.045);
      osc.stop(now + idx * 0.045 + 0.24);
    });
  }

  playTimerTick() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(880, now);
    osc.frequency.exponentialRampToValueAtTime(660, now + 0.025);
    gain.gain.setValueAtTime(0.028, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.035);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.04);
  }

  playCardSnap() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(240, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.06);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.075);
  }

  playBriscolaTrumpCut() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Punchy low thud when trump cuts a carico
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(195, now);
    thud.frequency.exponentialRampToValueAtTime(62, now + 0.14);
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.24, now + 0.006);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    thud.connect(thudGain).connect(ctx.destination);
    thud.start(now);
    thud.stop(now + 0.17);

    // Crisp card-slap transient
    const noise = ctx.createBufferSource();
    noise.buffer = this.createShortNoiseBuffer(ctx, 0.08);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(950, now);
    filter.Q.setValueAtTime(1.5, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.linearRampToValueAtTime(0.18, now + 0.004);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    noise.connect(filter).connect(nGain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.085);

    // Subtle golden accent glint
    const glint = ctx.createOscillator();
    const glintGain = ctx.createGain();
    glint.type = 'sine';
    glint.frequency.setValueAtTime(523.25, now + 0.01);
    glint.frequency.exponentialRampToValueAtTime(659.25, now + 0.11);
    glintGain.gain.setValueAtTime(0.001, now + 0.01);
    glintGain.gain.linearRampToValueAtTime(0.055, now + 0.02);
    glintGain.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    glint.connect(glintGain).connect(ctx.destination);
    glint.start(now + 0.01);
    glint.stop(now + 0.17);
  }

  playBriscolaHandWin() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [392, 493.88, 587.33, 783.99];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.06;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.072, t0 + 0.014);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.26);

      if (idx === notes.length - 1) {
        const harm = ctx.createOscillator();
        const hGain = ctx.createGain();
        harm.type = 'sine';
        harm.frequency.setValueAtTime(freq * 1.5, t0);
        hGain.gain.setValueAtTime(0.001, t0);
        hGain.gain.linearRampToValueAtTime(0.028, t0 + 0.018);
        hGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.28);
        harm.connect(hGain).connect(ctx.destination);
        harm.start(t0);
        harm.stop(t0 + 0.3);
      }
    });
  }

  playBriscolaHandLoss() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [329.63, 293.66, 246.94];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.085;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.068, t0 + 0.016);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.24);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.26);
    });
  }

  playTrickWin() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.055);
      gain.gain.setValueAtTime(0.08, now + idx * 0.055);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.055 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.055);
      osc.stop(now + idx * 0.055 + 0.2);
    });
  }

  playLifeLost() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.22);
    gain.gain.setValueAtTime(0.08, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  playEmote() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [440, 587.33].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.06);
      gain.gain.setValueAtTime(0.055, now + idx * 0.06);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.06 + 0.11);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.06);
      osc.stop(now + idx * 0.06 + 0.12);
    });
  }

  playLeggeIvan() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [392, 493.88, 587.33, 783.99].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.07);
      gain.gain.setValueAtTime(0.07, now + idx * 0.07);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.07 + 0.35);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.07);
      osc.stop(now + idx * 0.07 + 0.38);
    });
  }

  playBlindBonusLife() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [440, 554.37, 659.25, 880].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + idx * 0.065);
      gain.gain.setValueAtTime(0.075, now + idx * 0.065);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.065 + 0.34);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.065);
      osc.stop(now + idx * 0.065 + 0.36);
    });
  }

  playCrewFlipStep(stepIndex: number) {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [523.25, 587.33, 659.25, 783.99];
    const freq = notes[((stepIndex % notes.length) + notes.length) % notes.length];

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq * 0.92, now);
    osc.frequency.exponentialRampToValueAtTime(freq, now + 0.05);
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  playCrewRevealFanfare() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [293.66, 369.99, 440, 587.33, 739.99, 880];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = idx < 3 ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(idx < 3 ? 0.062 : 0.048, t0 + 0.016);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.44);
    });
  }

  playCrewCreatorRise() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // 1. Soft rising air whoosh
    const dur = 0.28;
    const sampleCount = Math.floor(ctx.sampleRate * dur);
    const buffer = ctx.createBuffer(1, sampleCount, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < sampleCount; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(1.6, now);
    filter.frequency.setValueAtTime(320, now);
    filter.frequency.exponentialRampToValueAtTime(1800, now + dur);
    const noiseGain = ctx.createGain();
    noiseGain.gain.setValueAtTime(0.001, now);
    noiseGain.gain.linearRampToValueAtTime(0.07, now + 0.08);
    noiseGain.gain.exponentialRampToValueAtTime(0.001, now + dur);
    noise.connect(filter).connect(noiseGain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + dur + 0.02);

    // 2. Warm low impact hit
    const bass = ctx.createOscillator();
    const bassGain = ctx.createGain();
    bass.type = 'sine';
    bass.frequency.setValueAtTime(146.83, now);
    bass.frequency.exponentialRampToValueAtTime(73.42, now + 0.18);
    bassGain.gain.setValueAtTime(0.001, now);
    bassGain.gain.linearRampToValueAtTime(0.11, now + 0.015);
    bassGain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    bass.connect(bassGain).connect(ctx.destination);
    bass.start(now);
    bass.stop(now + 0.22);

    // 3. Golden sparkle chime cascade
    [880, 1108.73, 1318.51, 1760].forEach((freq, idx) => {
      const t0 = now + 0.04 + idx * 0.035;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.048, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.36);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.38);
    });
  }

  playCrewExitCascade() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [783.99, 659.25, 523.25, 392].forEach((freq, idx) => {
      const t0 = now + idx * 0.045;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t0);
      gain.gain.setValueAtTime(0.001, t0);
      gain.gain.linearRampToValueAtTime(0.05, t0 + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.18);
      osc.connect(gain).connect(ctx.destination);
      osc.start(t0);
      osc.stop(t0 + 0.2);
    });
  }

  private createShortNoiseBuffer(ctx: AudioContext, durationSec: number): AudioBuffer {
    const length = Math.max(1, Math.floor(ctx.sampleRate * durationSec));
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      data[i] = Math.random() * 2 - 1;
    }
    return buffer;
  }

  playWoodKnock() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const noiseBuf = this.createShortNoiseBuffer(ctx, 0.055);
    [0, 0.13].forEach((offset, idx) => {
      const t0 = now + offset;
      const volScale = idx === 0 ? 1.0 : 0.88;

      // Hollow wooden body resonance (lifted into mobile-audible range)
      const body = ctx.createOscillator();
      const bodyGain = ctx.createGain();
      body.type = 'triangle';
      body.frequency.setValueAtTime(idx === 0 ? 205 : 190, t0);
      body.frequency.exponentialRampToValueAtTime(108, t0 + 0.065);
      bodyGain.gain.setValueAtTime(0.001, t0);
      bodyGain.gain.linearRampToValueAtTime(0.32 * volScale, t0 + 0.004);
      bodyGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.072);
      body.connect(bodyGain).connect(ctx.destination);
      body.start(t0);
      body.stop(t0 + 0.08);

      // Filtered wood tap transient
      const noise = ctx.createBufferSource();
      noise.buffer = noiseBuf;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.setValueAtTime(620, t0);
      filter.Q.setValueAtTime(2.0, t0);
      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.001, t0);
      nGain.gain.linearRampToValueAtTime(0.32 * volScale, t0 + 0.003);
      nGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.048);
      noise.connect(filter).connect(nGain).connect(ctx.destination);
      noise.start(t0);
      noise.stop(t0 + 0.052);

      // High knuckle click
      const click = ctx.createOscillator();
      const clickGain = ctx.createGain();
      click.type = 'sine';
      click.frequency.setValueAtTime(1220, t0);
      click.frequency.exponentialRampToValueAtTime(450, t0 + 0.018);
      clickGain.gain.setValueAtTime(0.12 * volScale, t0);
      clickGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.022);
      click.connect(clickGain).connect(ctx.destination);
      click.start(t0);
      click.stop(t0 + 0.025);
    });
  }

  playBeerClink() {
    if (this.muted || this.isAppHidden() || !this.hasGestureActivation()) return;
    const rate = 0.97 + Math.random() * 0.06;
    const ctx = this.ensureCtx();
    const cached = this.sfxBufferCache.get(SFX_BEER_CLINK_URL);
    if (ctx && cached) {
      this.playDecodedSfxBuffer(ctx, cached, { volume: SFX_BEER_CLINK_VOLUME, playbackRate: rate });
      return;
    }
    this.playHtmlAudioOneShot(SFX_BEER_CLINK_URL, SFX_BEER_CLINK_VOLUME, rate);
    if (ctx) {
      void this.ensureSfxBuffer(ctx, SFX_BEER_CLINK_URL);
    }
  }

  playSteccoImpact() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;

    // Heavy wooden club thud
    const thud = ctx.createOscillator();
    const thudGain = ctx.createGain();
    thud.type = 'triangle';
    thud.frequency.setValueAtTime(215, now);
    thud.frequency.exponentialRampToValueAtTime(68, now + 0.16);
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(0.38, now + 0.005);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.17);
    thud.connect(thudGain).connect(ctx.destination);
    thud.start(now);
    thud.stop(now + 0.18);

    // Mid-body woody knock (clearly audible on phone speakers)
    const body = ctx.createOscillator();
    const bodyGain = ctx.createGain();
    body.type = 'triangle';
    body.frequency.setValueAtTime(340, now);
    body.frequency.exponentialRampToValueAtTime(155, now + 0.085);
    bodyGain.gain.setValueAtTime(0.001, now);
    bodyGain.gain.linearRampToValueAtTime(0.22, now + 0.004);
    bodyGain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    body.connect(bodyGain).connect(ctx.destination);
    body.start(now);
    body.stop(now + 0.095);

    // Dry woody crack noise
    const noise = ctx.createBufferSource();
    noise.buffer = this.createShortNoiseBuffer(ctx, 0.11);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(820, now);
    filter.Q.setValueAtTime(1.4, now);
    const nGain = ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.linearRampToValueAtTime(0.38, now + 0.004);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + 0.105);
    noise.connect(filter).connect(nGain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + 0.11);

    // Crisp rim snap
    const snap = ctx.createOscillator();
    const snapGain = ctx.createGain();
    snap.type = 'sine';
    snap.frequency.setValueAtTime(1480, now);
    snap.frequency.exponentialRampToValueAtTime(420, now + 0.028);
    snapGain.gain.setValueAtTime(0.14, now);
    snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.032);
    snap.connect(snapGain).connect(ctx.destination);
    snap.start(now);
    snap.stop(now + 0.036);
  }

  playSciacquoneWave() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const dur = 0.85;
    const noise = ctx.createBufferSource();
    noise.buffer = this.createShortNoiseBuffer(ctx, dur);

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.setValueAtTime(0.9, now);
    filter.frequency.setValueAtTime(280, now);
    filter.frequency.exponentialRampToValueAtTime(1080, now + 0.34);
    filter.frequency.exponentialRampToValueAtTime(320, now + dur);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.16, now + 0.28);
    gain.gain.exponentialRampToValueAtTime(0.001, now + dur);

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start(now);
    noise.stop(now + dur + 0.03);
  }

  playCappottoFanfare() {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const notes = [392, 493.88, 587.33, 783.99, 987.77];
    notes.forEach((freq, idx) => {
      const t0 = now + idx * 0.075;
      const main = ctx.createOscillator();
      const mainGain = ctx.createGain();
      main.type = 'triangle';
      main.frequency.setValueAtTime(freq, t0);
      mainGain.gain.setValueAtTime(0.001, t0);
      mainGain.gain.linearRampToValueAtTime(0.078, t0 + 0.015);
      mainGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.42);
      main.connect(mainGain).connect(ctx.destination);
      main.start(t0);
      main.stop(t0 + 0.44);

      if (idx === notes.length - 1 || idx === 2) {
        const oct = ctx.createOscillator();
        const octGain = ctx.createGain();
        oct.type = 'sine';
        oct.frequency.setValueAtTime(freq * 1.5, t0);
        octGain.gain.setValueAtTime(0.001, t0);
        octGain.gain.linearRampToValueAtTime(0.032, t0 + 0.02);
        octGain.gain.exponentialRampToValueAtTime(0.001, t0 + 0.44);
        oct.connect(octGain).connect(ctx.destination);
        oct.start(t0);
        oct.stop(t0 + 0.46);
      }
    });
  }

  playCardShuffle(cardCount: number = 6, stepMs: number = 100) {
    if (this.muted || this.isAppHidden() || !this.hasGestureActivation()) return;
    const ctx = this.ensureCtx();
    const ticks = Math.min(10, Math.max(1, Math.round(cardCount)));
    const stepSec = Math.max(0.05, Math.min(0.18, stepMs / 1000));

    // 1. Real riffle shuffle + bridge cascade
    const riffleBuf = this.sfxBufferCache.get(SFX_CARD_RIFFLE_URL);
    if (ctx && riffleBuf) {
      this.playDecodedSfxBuffer(ctx, riffleBuf, {
        offsetSec: 0,
        volume: 0.48,
        playbackRate: 1.12,
      });
    } else {
      this.playHtmlAudioOneShot(SFX_CARD_RIFFLE_URL, 0.48, 1.12);
      if (ctx) {
        void this.ensureSfxBuffer(ctx, SFX_CARD_RIFFLE_URL);
      }
    }

    // 2. Real card-deal slide ticks synchronized with sequential dealing animation
    if (!ctx) return;
    const scheduleDealTicks = (dealBuf: AudioBuffer, elapsedSec: number) => {
      for (let i = 0; i < ticks; i++) {
        const remainingOffset = 0.2 + i * stepSec - elapsedSec;
        if (remainingOffset < -0.02) continue;
        this.playDecodedSfxBuffer(ctx, dealBuf, {
          offsetSec: Math.max(0, remainingOffset),
          volume: 0.34,
          playbackRate: 0.94 + ((i * 7) % 5) * 0.028,
        });
      }
    };

    const cachedDealBuf = this.sfxBufferCache.get(SFX_CARD_DEAL_URL);
    if (cachedDealBuf) {
      scheduleDealTicks(cachedDealBuf, 0);
    } else {
      const requestedAt = performance.now();
      void this.ensureSfxBuffer(ctx, SFX_CARD_DEAL_URL).then((decoded) => {
        if (!decoded || this.muted || this.isAppHidden()) return;
        const elapsedSec = (performance.now() - requestedAt) / 1000;
        scheduleDealTicks(decoded, elapsedSec);
      });
    }
  }
}

export const soundFx = new SoundEngine();
