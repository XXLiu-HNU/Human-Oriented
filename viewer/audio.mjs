// Lightweight zero-dependency Web Audio synthesizer for immersive XR feedback.
// Safe to import in Node.js tests (all methods no-op when AudioContext is absent).

export function createSoundFX() {
  let ctx = null;
  let lastProbeAt = 0;

  function ensureContext() {
    if (ctx) return ctx;
    const Ctor = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
    } catch {
      return null;
    }
    return ctx;
  }

  function unlock() {
    const audio = ensureContext();
    if (audio && audio.state === 'suspended') {
      audio.resume().catch(() => {});
    }
  }

  function tone(freqStart, freqEnd, duration, delay = 0, peak = 0.14, type = 'sine') {
    const audio = ensureContext();
    if (!audio) return;
    if (audio.state === 'suspended') audio.resume().catch(() => {});
    const now = audio.currentTime + delay;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== freqStart) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
    }
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(peak, now + Math.min(0.015, duration * 0.25));
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(audio.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function play(kind) {
    if (kind === 'click') {
      tone(760, 1060, 0.055, 0, 0.13, 'triangle');
    } else if (kind === 'grab') {
      tone(340, 460, 0.045, 0, 0.075, 'sine');
    } else if (kind === 'release') {
      tone(440, 310, 0.05, 0, 0.065, 'sine');
    } else if (kind === 'palmStart') {
      tone(440, 587, 0.09, 0, 0.085, 'sine');
    } else if (kind === 'summon') {
      tone(523.25, 523.25, 0.18, 0, 0.15, 'sine');
      tone(783.99, 783.99, 0.22, 0.065, 0.15, 'triangle');
      tone(1046.5, 1046.5, 0.28, 0.125, 0.12, 'sine');
    } else if (kind === 'stow') {
      // Sci-fi downward holographic collapse chime
      tone(880.0, 523.25, 0.14, 0, 0.14, 'triangle');
      tone(587.33, 261.63, 0.20, 0.055, 0.13, 'sine');
    } else if (kind === 'unstow') {
      // Luminous upward holographic bloom chord
      tone(392.0, 587.33, 0.16, 0, 0.14, 'sine');
      tone(587.33, 880.0, 0.20, 0.055, 0.15, 'triangle');
      tone(880.0, 1174.66, 0.28, 0.11, 0.13, 'sine');
    } else if (kind === 'step') {
      tone(659.25, 659.25, 0.13, 0, 0.14, 'sine');
      tone(880.0, 880.0, 0.21, 0.085, 0.16, 'triangle');
    } else if (kind === 'complete') {
      tone(523.25, 523.25, 0.16, 0, 0.14, 'sine');
      tone(659.25, 659.25, 0.16, 0.08, 0.14, 'sine');
      tone(783.99, 783.99, 0.18, 0.16, 0.15, 'triangle');
      tone(1046.5, 1046.5, 0.34, 0.24, 0.17, 'sine');
    } else if (kind === 'probe') {
      const now = performance.now?.() ?? Date.now();
      if (now - lastProbeAt < 650) return;
      lastProbeAt = now;
      tone(1174.66, 1318.51, 0.05, 0, 0.065, 'sine');
    }
  }

  return {unlock, play};
}
