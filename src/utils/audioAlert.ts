/**
 * Web Audio API Synthesizer & Auto-Breakout Alert Manager
 * Provides reliable, instantaneous audio chimes that play automatically when breakouts occur.
 */

class SoundAlertManager {
  private ctx: AudioContext | null = null;
  public soundEnabled: boolean = true;
  public vibrationEnabled: boolean = true;
  public notificationsEnabled: boolean = false;
  private audioUnlocked: boolean = false;
  private unlockListenersAttached: boolean = false;

  constructor() {
    // Check local storage for preferences
    if (typeof window !== 'undefined') {
      try {
        const storedSound = localStorage.getItem('nse_alert_sound');
        if (storedSound !== null) this.soundEnabled = storedSound === 'true';

        const storedVib = localStorage.getItem('nse_alert_vibration');
        if (storedVib !== null) this.vibrationEnabled = storedVib === 'true';

        const storedNotif = localStorage.getItem('nse_alert_notifications');
        if (storedNotif !== null) this.notificationsEnabled = storedNotif === 'true';
      } catch {
        // Ignore storage restrictions in private or embedded mobile WebViews
      }

      this.attachUnlockListeners();
    }
  }

  // Attach global unlock listeners so first interaction immediately arms the audio context
  private attachUnlockListeners() {
    if (typeof window === 'undefined' || this.unlockListenersAttached) return;
    this.unlockListenersAttached = true;

    const unlockHandler = () => {
      this.unlockAudio();
    };

    window.addEventListener('click', unlockHandler, { passive: true });
    window.addEventListener('touchstart', unlockHandler, { passive: true });
    window.addEventListener('keydown', unlockHandler, { passive: true });
  }

  public unlockAudio(): boolean {
    try {
      const ctx = this.getContext();
      if (ctx) {
        if (ctx.state === 'suspended') {
          ctx.resume().then(() => {
            this.audioUnlocked = true;
          }).catch(() => {});
        } else if (ctx.state === 'running') {
          this.audioUnlocked = true;
        }
      }
    } catch (e) {
      // Ignore
    }
    return this.audioUnlocked;
  }

  public isAudioArmed(): boolean {
    if (!this.ctx) return false;
    return this.ctx.state === 'running' || this.audioUnlocked;
  }

  private getContext(): AudioContext | null {
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (AudioCtx) {
        this.ctx = new AudioCtx();
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  // Play BUY CALL Breakout Sound: High-frequency bright ascending triad (880Hz -> 1174Hz -> 1760Hz)
  public playBuyCallSound(force: boolean = false) {
    if (!this.soundEnabled && !force) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      // High-frequency bright ascending triad
      const notes = [880, 1174.66, 1760]; // A5, D6, A6

      notes.forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + index * 0.1);

        gain.gain.setValueAtTime(0, now + index * 0.1);
        gain.gain.linearRampToValueAtTime(0.35, now + index * 0.1 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.1 + 0.38);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + index * 0.1);
        osc.stop(now + index * 0.1 + 0.42);
      });
    } catch (e) {
      console.warn('Audio play error:', e);
    }
  }

  // Play BUY PUT Breakdown Sound: Descending urgent low-frequency warning tone (440Hz -> 330Hz -> 220Hz)
  public playBuyPutSound(force: boolean = false) {
    if (!this.soundEnabled && !force) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;
      // Urgent descending warning tones
      const notes = [440, 329.63, 220]; // A4, E4, A3

      notes.forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sawtooth';
        osc.frequency.setValueAtTime(freq, now + index * 0.12);

        gain.gain.setValueAtTime(0, now + index * 0.12);
        gain.gain.linearRampToValueAtTime(0.3, now + index * 0.12 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.12 + 0.4);

        osc.connect(gain);
        gain.connect(ctx.destination);

        osc.start(now + index * 0.12);
        osc.stop(now + index * 0.12 + 0.45);
      });
    } catch (e) {
      console.warn('Audio play error:', e);
    }
  }

  // Play TARGET HIT High-Volume Sound: Loud, celebratory triumphant multi-chord fanfare with resonant bell chimes
  public playTargetHitHighVolumeSound(symbol?: string, pnlAmount?: number, force: boolean = false) {
    if (!this.soundEnabled && !force) return;
    try {
      const ctx = this.getContext();
      if (!ctx) return;

      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      const now = ctx.currentTime;

      // Dynamics compressor to maximize perceptual loudness without digital distortion
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, now);
      compressor.knee.setValueAtTime(10, now);
      compressor.ratio.setValueAtTime(12, now);
      compressor.attack.setValueAtTime(0.003, now);
      compressor.release.setValueAtTime(0.25, now);

      // Master booster gain set to maximum volume punch (0.95)
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.95, now);
      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);

      // Triumphant ascending arpeggio notes (C6, E6, G6, C7, E7)
      const fanfareNotes = [1046.50, 1318.51, 1567.98, 2093.00, 2637.02];

      fanfareNotes.forEach((freq, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = index === fanfareNotes.length - 1 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, now + index * 0.08);

        gain.gain.setValueAtTime(0, now + index * 0.08);
        gain.gain.linearRampToValueAtTime(0.65, now + index * 0.08 + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.001, now + index * 0.08 + (index >= 3 ? 0.9 : 0.45));

        osc.connect(gain);
        gain.connect(compressor);

        osc.start(now + index * 0.08);
        osc.stop(now + index * 0.08 + 0.95);
      });

      // Resonant bass body chord for physical punch (C5, E5, G5)
      const bassNotes = [523.25, 659.25, 783.99];
      bassNotes.forEach((freq) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, now + 0.24);

        gain.gain.setValueAtTime(0, now + 0.24);
        gain.gain.linearRampToValueAtTime(0.4, now + 0.26);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24 + 1.1);

        osc.connect(gain);
        gain.connect(compressor);

        osc.start(now + 0.24);
        osc.stop(now + 0.24 + 1.15);
      });

      // Secondary triumphant echo chime at +0.55s
      [1567.98, 2093.00].forEach((freq, idx) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();

        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, now + 0.55 + idx * 0.07);

        gain.gain.setValueAtTime(0, now + 0.55 + idx * 0.07);
        gain.gain.linearRampToValueAtTime(0.5, now + 0.55 + idx * 0.07 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55 + idx * 0.07 + 0.7);

        osc.connect(gain);
        gain.connect(compressor);

        osc.start(now + 0.55 + idx * 0.07);
        osc.stop(now + 0.55 + idx * 0.07 + 0.75);
      });

      // High-volume device vibration
      this.triggerVibration([300, 100, 300, 100, 500]);

      // Spoken voice announcement if SpeechSynthesis is available
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try {
          window.speechSynthesis.cancel();
          const text = symbol
            ? `Target Hit on ${symbol}! Profit booked!`
            : 'Target Hit! Profit booked!';
          const utterance = new SpeechSynthesisUtterance(text);
          utterance.volume = 1.0;
          utterance.rate = 1.1;
          utterance.pitch = 1.15;
          window.speechSynthesis.speak(utterance);
        } catch (e) {
          // Ignore speech errors
        }
      }

      // Browser push notification
      if (symbol) {
        const pnlText = pnlAmount !== undefined ? ` (+₹${pnlAmount.toFixed(2)})` : '';
        this.triggerBrowserNotification(
          `🎯 TARGET HIT: ${symbol} Profit Booked!`,
          `High-momentum intraday target successfully achieved${pnlText} on Angel One!`
        );
      }
    } catch (e) {
      console.warn('Target hit audio play error:', e);
    }
  }

  // Tactile Vibration for mobile devices
  public triggerVibration(pattern: number[] = [140, 80, 200]) {
    if (!this.vibrationEnabled || typeof window === 'undefined') return;
    if ('vibrate' in navigator) {
      try {
        navigator.vibrate(pattern);
      } catch (err) {
        // Ignore on unsupported devices
      }
    }
  }

  // Browser Notification
  public triggerBrowserNotification(title: string, body: string) {
    if (!this.notificationsEnabled || typeof window === 'undefined') return;
    if ('Notification' in window && Notification.permission === 'granted') {
      try {
        new Notification(title, {
          body,
          icon: '/assets/aistudio/watermarked_img_6900054152650388836_04e82bb0.png',
        });
      } catch (err) {
        console.warn('Notification dispatch error:', err);
      }
    }
  }

  public setSoundEnabled(val: boolean) {
    this.soundEnabled = val;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('nse_alert_sound', String(val));
      } catch {
        // Ignore storage errors
      }
    }
  }

  public setVibrationEnabled(val: boolean) {
    this.vibrationEnabled = val;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('nse_alert_vibration', String(val));
      } catch {
        // Ignore storage errors
      }
    }
  }

  public setNotificationsEnabled(val: boolean) {
    this.notificationsEnabled = val;
    if (typeof window !== 'undefined') {
      try {
        localStorage.setItem('nse_alert_notifications', String(val));
      } catch {
        // Ignore storage errors
      }
    }
  }
}

export const alertSoundManager = new SoundAlertManager();
