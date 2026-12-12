// Tiny WebAudio synth: every sound is generated, no audio files.
// The context is created lazily on the first user gesture (browser policy)
// and stays silent in screenshot mode.

let ctx = null;
let muted = false;

export function setMuted(value) { muted = Boolean(value); }
export function isMuted() { return muted; }

function ensureContext() {
  if (ctx) {
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    return ctx;
  }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  ctx = new AC();
  return ctx;
}

function tone(freq, { at = 0, dur = 0.12, type = 'sine', gain = 0.08, slide = 0 } = {}) {
  if (muted) return;
  const ac = ensureContext();
  if (!ac) return;
  const t0 = ac.currentTime + at;
  const osc = ac.createOscillator();
  const amp = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slide) osc.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t0 + dur);
  amp.gain.setValueAtTime(0, t0);
  amp.gain.linearRampToValueAtTime(gain, t0 + 0.012);
  amp.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(amp).connect(ac.destination);
  osc.start(t0);
  osc.stop(t0 + dur + 0.02);
}

export const sfx = {
  step() { tone(180 + Math.random() * 40, { dur: 0.05, type: 'triangle', gain: 0.018 }); },
  bump() { tone(90, { dur: 0.09, type: 'square', gain: 0.03, slide: -30 }); },
  shard() { tone(880, { dur: 0.14, gain: 0.06 }); tone(1318, { at: 0.07, dur: 0.18, gain: 0.05 }); },
  oil() { tone(523, { dur: 0.12, type: 'triangle', gain: 0.06 }); tone(784, { at: 0.08, dur: 0.16, type: 'triangle', gain: 0.06 }); },
  key() { [659, 880, 1174].forEach((f, i) => tone(f, { at: i * 0.09, dur: 0.2, gain: 0.06 })); },
  unlock() { tone(392, { dur: 0.25, type: 'triangle', gain: 0.07 }); tone(587, { at: 0.12, dur: 0.35, gain: 0.07 }); },
  locked() { tone(220, { dur: 0.12, type: 'square', gain: 0.04 }); tone(196, { at: 0.1, dur: 0.16, type: 'square', gain: 0.04 }); },
  hurt() { tone(320, { dur: 0.3, type: 'sawtooth', gain: 0.05, slide: -220 }); },
  click() { tone(660, { dur: 0.06, type: 'triangle', gain: 0.04 }); },
  win() { [523, 659, 784, 1046, 1318].forEach((f, i) => tone(f, { at: i * 0.11, dur: 0.34, gain: 0.07 })); },
  lose() { [392, 330, 262, 196].forEach((f, i) => tone(f, { at: i * 0.16, dur: 0.3, type: 'triangle', gain: 0.06 })); },
};
