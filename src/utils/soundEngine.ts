export type SoundEffectType =
  | 'click'
  | 'popupOpen'
  | 'popupClose'
  | 'keySuccess'
  | 'keyError'
  | 'warning'
  | 'analysisStart'
  | 'candleTick'
  | 'scanComplete'
  | 'signalGenerated'
  | 'signalCall'
  | 'signalPut'
  | 'copy';

const STORAGE_ENABLED_KEY = 'ra_sound_enabled';
const STORAGE_VOLUME_KEY = 'ra_sound_volume';

const COOLDOWN_MS: Record<SoundEffectType, number> = {
  click: 55,
  popupOpen: 140,
  popupClose: 140,
  keySuccess: 260,
  keyError: 260,
  warning: 240,
  analysisStart: 320,
  candleTick: 160,
  scanComplete: 260,
  signalGenerated: 450,
  signalCall: 500,
  signalPut: 500,
  copy: 180,
};

function loadInitialEnabled(): boolean {
  if (typeof window === 'undefined') return true;
  try {
    const raw = localStorage.getItem(STORAGE_ENABLED_KEY);
    if (raw === 'false' || raw === '0') return false;
  } catch {
    // Ignore storage restriction
  }
  return true;
}

function loadInitialVolume(): number {
  if (typeof window === 'undefined') return 0.75;
  try {
    const raw = localStorage.getItem(STORAGE_VOLUME_KEY);
    if (raw !== null) {
      const n = Number(raw);
      if (Number.isFinite(n)) return Math.max(0, Math.min(1, n));
    }
  } catch {
    // Ignore storage restriction
  }
  return 0.75;
}

class TradingSoundEngine {
  private ctx: AudioContext | null = null;
  private enabled = loadInitialEnabled();
  private volume = loadInitialVolume();
  private unlocked = false;
  private lastPlayedAt = new Map<SoundEffectType, number>();
  private playedSignalIds = new Set<string>();

  setEnabled(value: boolean): void {
    this.enabled = value;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_ENABLED_KEY, value ? 'true' : 'false');
      } catch {
        // ignore
      }
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  setVolume(value: number): void {
    const clamped = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.75;
    this.volume = clamped;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem(STORAGE_VOLUME_KEY, clamped.toFixed(2));
      } catch {
        // ignore
      }
    }
  }

  getVolume(): number {
    return this.volume;
  }

  private ensureContext(): AudioContext | null {
    if (!this.enabled || this.volume <= 0.001 || typeof window === 'undefined') return null;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return null;

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return null;

    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.unlocked = true;
    return this.ctx;
  }

  unlock(): void {
    if (!this.enabled || this.volume <= 0.001 || typeof window === 'undefined') return;
    if (this.unlocked && this.ctx && this.ctx.state === 'running') return;
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
    if (!AudioCtx) return;
    if (!this.ctx) {
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.unlocked = true;
  }

  playSignalResult(direction: 'CALL' | 'PUT' | 'NO TRADE', signalKey?: string): void {
    if (!this.enabled || this.volume <= 0.001) return;
    if (signalKey) {
      if (this.playedSignalIds.has(signalKey)) return;
      this.playedSignalIds.add(signalKey);
      if (this.playedSignalIds.size > 80) {
        const first = this.playedSignalIds.values().next().value;
        if (first) this.playedSignalIds.delete(first);
      }
    }

    if (direction === 'CALL') {
      this.play('signalCall');
    } else if (direction === 'PUT') {
      this.play('signalPut');
    } else {
      this.play('warning');
    }
  }

  play(type: SoundEffectType): void {
    if (!this.enabled || this.volume <= 0.001) return;
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;

    const nowMs = Date.now();
    const minCooldown = COOLDOWN_MS[type] ?? 80;
    const prevMs = this.lastPlayedAt.get(type) ?? 0;
    if (nowMs - prevMs < minCooldown) return;
    this.lastPlayedAt.set(type, nowMs);

    const ctx = this.ensureContext();
    if (!ctx || !this.unlocked) return;

    const now = ctx.currentTime;
    const v = this.volume;

    try {
      switch (type) {
        case 'click': {
          this.tone(ctx, 560, 340, 0.04, 'sine', 0.045 * v, now);
          break;
        }
        case 'popupOpen': {
          this.tone(ctx, 300, 560, 0.09, 'sine', 0.045 * v, now);
          break;
        }
        case 'popupClose': {
          this.tone(ctx, 480, 240, 0.08, 'sine', 0.04 * v, now);
          break;
        }
        case 'copy': {
          this.tone(ctx, 660, 660, 0.06, 'sine', 0.055 * v, now);
          this.tone(ctx, 987.77, 987.77, 0.11, 'sine', 0.065 * v, now + 0.055);
          break;
        }
        case 'keySuccess': {
          this.tone(ctx, 523.25, 523.25, 0.09, 'triangle', 0.06 * v, now);
          this.tone(ctx, 659.25, 659.25, 0.11, 'triangle', 0.06 * v, now + 0.065);
          this.tone(ctx, 783.99, 783.99, 0.16, 'sine', 0.07 * v, now + 0.13);
          break;
        }
        case 'keyError': {
          this.tone(ctx, 210, 165, 0.12, 'sawtooth', 0.045 * v, now);
          this.tone(ctx, 170, 130, 0.14, 'sawtooth', 0.045 * v, now + 0.11);
          break;
        }
        case 'warning': {
          this.tone(ctx, 420, 390, 0.08, 'triangle', 0.05 * v, now);
          this.tone(ctx, 370, 330, 0.1, 'triangle', 0.05 * v, now + 0.09);
          break;
        }
        case 'analysisStart': {
          this.tone(ctx, 310, 640, 0.18, 'sine', 0.055 * v, now);
          this.tone(ctx, 490, 760, 0.14, 'triangle', 0.035 * v, now + 0.07);
          break;
        }
        case 'candleTick': {
          this.tone(ctx, 920, 1140, 0.035, 'sine', 0.03 * v, now);
          break;
        }
        case 'scanComplete': {
          this.tone(ctx, 587.33, 587.33, 0.08, 'sine', 0.05 * v, now);
          this.tone(ctx, 880, 880, 0.12, 'sine', 0.055 * v, now + 0.07);
          break;
        }
        case 'signalGenerated': {
          this.tone(ctx, 440, 440, 0.08, 'triangle', 0.055 * v, now);
          this.tone(ctx, 659.25, 659.25, 0.09, 'triangle', 0.06 * v, now + 0.065);
          this.tone(ctx, 880, 987.77, 0.2, 'sine', 0.065 * v, now + 0.14);
          break;
        }
        case 'signalCall': {
          // Crisp bullish ascending arpeggio
          this.tone(ctx, 523.25, 523.25, 0.09, 'triangle', 0.06 * v, now);
          this.tone(ctx, 659.25, 659.25, 0.1, 'sine', 0.065 * v, now + 0.07);
          this.tone(ctx, 783.99, 1046.5, 0.24, 'sine', 0.075 * v, now + 0.14);
          break;
        }
        case 'signalPut': {
          // Decisive bearish harmonic descent
          this.tone(ctx, 659.25, 587.33, 0.09, 'triangle', 0.06 * v, now);
          this.tone(ctx, 493.88, 440, 0.11, 'triangle', 0.065 * v, now + 0.075);
          this.tone(ctx, 349.23, 293.66, 0.24, 'sine', 0.075 * v, now + 0.15);
          break;
        }
      }
    } catch {
      // Ignore audio errors on restricted devices
    }
  }

  private tone(
    ctx: AudioContext,
    startFreq: number,
    endFreq: number,
    duration: number,
    wave: OscillatorType,
    volume: number,
    startTime: number,
  ): void {
    const safeVol = Math.max(0.0002, Math.min(0.25, volume));
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = wave;
    osc.frequency.setValueAtTime(startFreq, startTime);
    if (endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), startTime + duration);
    }
    gain.gain.setValueAtTime(0.0001, startTime);
    gain.gain.linearRampToValueAtTime(safeVol, startTime + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, startTime + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.onended = () => {
      try {
        osc.disconnect();
        gain.disconnect();
      } catch {
        // already disconnected
      }
    };
    osc.start(startTime);
    osc.stop(startTime + duration + 0.02);
  }
}

export const soundEngine = new TradingSoundEngine();
