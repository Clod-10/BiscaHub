class SoundEngine {
  private ctx: AudioContext | null = null;
  private unlocked = false;
  public muted = false;

  private ambientNodes: AudioNode[] = [];
  private ambientStops: (() => void)[] = [];
  public ambientEnabled = false;

  constructor() {
    if (typeof window !== 'undefined') {
      try {
        this.ambientEnabled = window.localStorage.getItem('biscahub_ambient_v1') === '1';
      } catch {
        this.ambientEnabled = false;
      }
      const unlock = () => {
        this.unlocked = true;
        if (this.ctx && this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        if (this.ambientEnabled && !this.muted) {
          this.startAmbient();
        }
        window.removeEventListener('pointerdown', unlock, true);
        window.removeEventListener('keydown', unlock, true);
        window.removeEventListener('touchstart', unlock, true);
      };
      window.addEventListener('pointerdown', unlock, { capture: true, passive: true });
      window.addEventListener('keydown', unlock, { capture: true, passive: true });
      window.addEventListener('touchstart', unlock, { capture: true, passive: true });
    }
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
    if (this.muted || typeof window === 'undefined') return null;
    if (!this.hasGestureActivation()) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  startAmbient() {
    if (!this.ambientEnabled || this.muted || this.ambientNodes.length > 0) return;
    const ctx = this.ensureCtx();
    if (!ctx) return;

    // 8-second pink/brown noise buffer for natural non-repeating wave motion
    const length = ctx.sampleRate * 8;
    const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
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
    swellLfo.frequency.value = 0.095; // ~10.5s ocean swell period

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
    surfLfo.frequency.value = 0.135; // ~7.4s surf wash period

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

  setMuted(nextMuted: boolean) {
    this.muted = nextMuted;
    if (nextMuted) {
      this.stopAmbient();
    } else if (this.ambientEnabled) {
      this.startAmbient();
    }
  }

  toggleAmbient(): boolean {
    this.ambientEnabled = !this.ambientEnabled;
    try {
      window.localStorage.setItem('biscahub_ambient_v1', this.ambientEnabled ? '1' : '0');
    } catch {
      // Ignore storage errors
    }
    if (this.ambientEnabled && !this.muted) {
      this.unlocked = true;
      this.startAmbient();
    } else {
      this.stopAmbient();
    }
    return this.ambientEnabled;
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
    // Soft nautical two-tone bell ping (distinct from card snap and trick win)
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
}

export const soundFx = new SoundEngine();
