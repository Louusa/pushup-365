/**
 * Voice & audio feedback coach (French Web Speech API + Web Audio chimes).
 */

class VoiceCoach {
  constructor() {
    this.enabled = true;
    this.audioCtx = null;
    this.frVoice = null;
    this.lastInvalidSpokenAt = 0;

    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      const loadVoices = () => {
        const voices = window.speechSynthesis.getVoices();
        this.frVoice =
          voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("fr-fr")) ||
          voices.find((v) => v.lang && v.lang.toLowerCase().startsWith("fr")) ||
          null;
      };
      loadVoices();
      window.speechSynthesis.onvoiceschanged = loadVoices;
    }
  }

  unlock() {
    if (!this.audioCtx && typeof window !== "undefined") {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (Ctx) {
        this.audioCtx = new Ctx();
      }
    }
    if (this.audioCtx && this.audioCtx.state === "suspended") {
      this.audioCtx.resume().catch(() => {});
    }
  }

  setEnabled(enabled) {
    this.enabled = Boolean(enabled);
    if (!this.enabled && typeof window !== "undefined" && "speechSynthesis" in window) {
      window.speechSynthesis.cancel();
    }
  }

  _beep(freq, durationMs, type = "sine", gainVal = 0.14, delayMs = 0) {
    if (!this.enabled) return;
    this.unlock();
    if (!this.audioCtx) return;

    const start = this.audioCtx.currentTime + delayMs / 1000;
    const osc = this.audioCtx.createOscillator();
    const gain = this.audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, start);

    gain.gain.setValueAtTime(0.001, start);
    gain.gain.exponentialRampToValueAtTime(gainVal, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, start + durationMs / 1000);

    osc.connect(gain);
    gain.connect(this.audioCtx.destination);
    osc.start(start);
    osc.stop(start + durationMs / 1000 + 0.02);
  }

  speak(text, { interrupt = true, rate = 1.12, pitch = 1.0 } = {}) {
    if (!this.enabled) return;
    if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
    try {
      if (interrupt) {
        window.speechSynthesis.cancel();
      }
      const utter = new SpeechSynthesisUtterance(text);
      utter.lang = "fr-FR";
      if (this.frVoice) utter.voice = this.frVoice;
      utter.rate = rate;
      utter.pitch = pitch;
      utter.volume = 1.0;
      window.speechSynthesis.speak(utter);
    } catch {
      // Ignore speech errors in restricted environments
    }
  }

  announceDepthReached() {
    this._beep(520, 70, "sine", 0.08);
  }

  announceValidRep(sessionCount, dailyTotalAfter, dailyTarget) {
    this._beep(740, 110, "triangle", 0.15);
    if (dailyTarget > 0 && dailyTotalAfter === dailyTarget) {
      this._beep(987, 130, "triangle", 0.16, 110);
      this._beep(1318, 220, "triangle", 0.18, 230);
      this.speak(`${sessionCount} ! Objectif du jour validé, bravo !`, {
        interrupt: true,
        rate: 1.08,
      });
    } else {
      this.speak(`${sessionCount}`, { interrupt: true, rate: 1.2 });
    }
  }

  announceInvalidRep(minAngle) {
    this._beep(210, 180, "sawtooth", 0.12);
    this._beep(165, 220, "sawtooth", 0.12, 160);
    const now = Date.now();
    if (now - this.lastInvalidSpokenAt > 1800) {
      this.lastInvalidSpokenAt = now;
      const deg = Math.round(minAngle);
      this.speak(
        `Pas assez bas, ${deg} degrés. Descends à 90 degrés, à refaire !`,
        { interrupt: true, rate: 1.08 }
      );
    }
  }

  announceStart(remainingToday) {
    if (remainingToday > 0) {
      this.speak(
        `Caméra prête. Il reste ${remainingToday} pompe${remainingToday > 1 ? "s" : ""} à faire aujourd'hui.`,
        { interrupt: true, rate: 1.05 }
      );
    } else {
      this.speak(
        "Objectif du jour déjà atteint. Tu ne peux pas faire plus de pompes aujourd'hui.",
        { interrupt: true, rate: 1.05 }
      );
    }
  }
}

export const voiceCoach = new VoiceCoach();
