import type { SoundId } from '../sim/audioConfig';

/** What a one-shot recipe gets: the context, where to connect, and when to start. */
export interface Voice {
  ac: AudioContext;
  out: AudioNode;
  noise: AudioBuffer;
  t: number;
  /** Loudness 0..1 (distance already applied) and a size/intensity multiplier from the caller. */
  vol: number;
  scale: number;
}

const FLOOR = 0.0001;

/** White-noise buffer (looped for beds, sliced for bursts). */
export function makeNoise(ac: AudioContext, seconds = 2): AudioBuffer {
  const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * seconds), ac.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Brown (random-walk) noise: deep rumble for beds. */
export function makeBrown(ac: AudioContext, seconds = 4): AudioBuffer {
  const buf = ac.createBuffer(1, Math.floor(ac.sampleRate * seconds), ac.sampleRate);
  const d = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < d.length; i++) {
    last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
    d[i] = last * 3.5;
  }
  return buf;
}

/** A tone with an exponential pitch glide and an attack/decay envelope. */
function tone(v: Voice, type: OscillatorType, f0: number, f1: number, dur: number, peak: number, attack = 0.004): void {
  const o = v.ac.createOscillator();
  const g = v.ac.createGain();
  o.type = type;
  o.frequency.setValueAtTime(f0, v.t);
  o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), v.t + dur);
  g.gain.setValueAtTime(FLOOR, v.t);
  g.gain.linearRampToValueAtTime(peak * v.vol, v.t + attack);
  g.gain.exponentialRampToValueAtTime(FLOOR, v.t + dur);
  o.connect(g).connect(v.out);
  o.start(v.t);
  o.stop(v.t + dur + 0.05);
}

/** Filtered noise burst with a filter sweep. */
function burst(
  v: Voice, type: BiquadFilterType, f0: number, f1: number, dur: number, peak: number, q = 1, attack = 0.002,
): void {
  const s = v.ac.createBufferSource();
  s.buffer = v.noise;
  s.loop = true;
  const f = v.ac.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(f0, v.t);
  f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), v.t + dur);
  const g = v.ac.createGain();
  g.gain.setValueAtTime(FLOOR, v.t);
  g.gain.linearRampToValueAtTime(peak * v.vol, v.t + attack);
  g.gain.exponentialRampToValueAtTime(FLOOR, v.t + dur);
  s.connect(f).connect(g).connect(v.out);
  s.start(v.t, Math.random());
  s.stop(v.t + dur + 0.05);
}

const RECIPES: Record<SoundId, (v: Voice) => void> = {
  // Clean energy pistol: a quick pitch-dropping zap, a bright tick and a soft sub thump.
  shot: (v) => {
    tone(v, 'sine', 1500, 170, 0.1, 0.34);
    tone(v, 'triangle', 700, 120, 0.08, 0.18);
    burst(v, 'highpass', 3500, 3500, 0.035, 0.2);
    tone(v, 'sine', 95, 55, 0.09, 0.22);
  },
  // Overcharged: heavier, layered, with a rising shimmer.
  overShot: (v) => {
    tone(v, 'sawtooth', 1000, 80, 0.16, 0.3);
    tone(v, 'sine', 1900, 240, 0.14, 0.26);
    burst(v, 'bandpass', 2600, 900, 0.1, 0.3, 0.8);
    tone(v, 'sine', 80, 40, 0.16, 0.3);
  },
  // Police sidearm: duller crack, lower body.
  copShot: (v) => {
    burst(v, 'bandpass', 1800, 500, 0.11, 0.32, 0.9);
    tone(v, 'square', 260, 90, 0.07, 0.12);
    tone(v, 'sine', 120, 50, 0.1, 0.22);
  },
  // Big blast: noise sweep down, deep thump, rumbling tail. `scale` sets the length.
  explosion: (v) => {
    const k = 0.7 + 0.5 * v.scale;
    burst(v, 'lowpass', 2400, 90, 0.9 * k, 0.9, 0.7, 0.004);
    burst(v, 'bandpass', 600, 120, 1.3 * k, 0.4, 0.5, 0.02);
    tone(v, 'sine', 75, 24, 0.7 * k, 0.9, 0.003);
    tone(v, 'sine', 140, 40, 0.35, 0.4);
  },
  // Metal-on-concrete impact; `scale` is how hard.
  crash: (v) => {
    const s = Math.min(1.4, 0.4 + v.scale * 0.08);
    burst(v, 'lowpass', 1400, 160, 0.3, 0.8 * s, 0.8);
    burst(v, 'bandpass', 3000, 900, 0.12, 0.4 * s, 1.4);
    tone(v, 'sine', 130, 45, 0.22, 0.7 * s);
  },
  // Bolt hits a vehicle: bright metallic ping + short crunch.
  hit: (v) => {
    tone(v, 'triangle', 1900, 900, 0.07, 0.38);
    burst(v, 'bandpass', 2600, 1200, 0.06, 0.5, 2);
  },
  ricochet: (v) => {
    tone(v, 'sine', 3200, 800, 0.12, 0.16);
    burst(v, 'highpass', 4500, 4500, 0.04, 0.14);
  },
  // Two-tone car horn.
  horn: (v) => {
    for (const f of [415, 512]) {
      const o = v.ac.createOscillator();
      const lp = v.ac.createBiquadFilter();
      const g = v.ac.createGain();
      o.type = 'sawtooth';
      o.frequency.value = f;
      lp.type = 'lowpass';
      lp.frequency.value = 1400;
      g.gain.setValueAtTime(FLOOR, v.t);
      g.gain.linearRampToValueAtTime(0.22 * v.vol, v.t + 0.02);
      g.gain.setValueAtTime(0.22 * v.vol, v.t + 0.22);
      g.gain.exponentialRampToValueAtTime(FLOOR, v.t + 0.34);
      o.connect(lp).connect(g).connect(v.out);
      o.start(v.t);
      o.stop(v.t + 0.4);
    }
  },
  dash: (v) => {
    burst(v, 'bandpass', 500, 2600, 0.22, 0.65, 1.2, 0.03);
    tone(v, 'sine', 300, 700, 0.18, 0.16);
  },
  // Car door + heavy thud.
  hijack: (v) => {
    burst(v, 'lowpass', 900, 150, 0.14, 0.7, 0.8);
    tone(v, 'sine', 110, 55, 0.18, 0.6);
    burst(v, 'highpass', 2500, 2500, 0.05, 0.25);
  },
  pedHit: (v) => {
    tone(v, 'sine', 160, 70, 0.1, 0.5);
    burst(v, 'lowpass', 700, 200, 0.08, 0.35);
  },
  thud: (v) => {
    tone(v, 'sine', 120, 60, 0.12, 0.4);
  },
  // Heat level rises: a tense low swell (a minor-ish stack) opening up.
  heatUp: (v) => {
    for (const [f, p] of [[98, 0.3], [147, 0.22], [185, 0.16]] as const) {
      const o = v.ac.createOscillator();
      const lp = v.ac.createBiquadFilter();
      const g = v.ac.createGain();
      o.type = 'sawtooth';
      o.frequency.value = f;
      lp.type = 'lowpass';
      lp.frequency.setValueAtTime(180, v.t);
      lp.frequency.exponentialRampToValueAtTime(1400, v.t + 0.55);
      g.gain.setValueAtTime(FLOOR, v.t);
      g.gain.linearRampToValueAtTime(p * v.vol, v.t + 0.35);
      g.gain.exponentialRampToValueAtTime(FLOOR, v.t + 1.1);
      o.connect(lp).connect(g).connect(v.out);
      o.start(v.t);
      o.stop(v.t + 1.2);
    }
  },
  // Busted: a falling groan.
  bust: (v) => {
    tone(v, 'sawtooth', 440, 55, 1.2, 0.35, 0.01);
    tone(v, 'sine', 220, 40, 1.3, 0.4, 0.01);
    burst(v, 'lowpass', 1200, 80, 1.0, 0.4, 0.7);
  },
  // Gridlock pulse: a sub sweep up with an electrical zap.
  gridlock: (v) => {
    tone(v, 'sine', 55, 420, 0.9, 0.5, 0.02);
    tone(v, 'sawtooth', 110, 880, 0.7, 0.14, 0.02);
    burst(v, 'bandpass', 800, 4000, 0.6, 0.3, 1.5, 0.05);
  },
  overcharge: (v) => {
    tone(v, 'sawtooth', 180, 1700, 0.5, 0.26, 0.02);
    tone(v, 'sine', 360, 2600, 0.5, 0.2, 0.02);
    burst(v, 'highpass', 2000, 6000, 0.4, 0.22, 1, 0.05);
  },
  droneSpawn: (v) => {
    tone(v, 'sawtooth', 90, 180, 0.6, 0.22, 0.05);
    tone(v, 'square', 360, 720, 0.5, 0.08, 0.05);
    burst(v, 'bandpass', 1500, 600, 0.5, 0.2, 2, 0.05);
  },
  // Drone shockwave slam.
  pulse: (v) => {
    tone(v, 'sine', 160, 38, 0.4, 0.7);
    burst(v, 'lowpass', 900, 120, 0.35, 0.5, 0.8);
    tone(v, 'triangle', 900, 300, 0.12, 0.14);
  },
};

export function playRecipe(id: SoundId, v: Voice): void {
  RECIPES[id](v);
}
