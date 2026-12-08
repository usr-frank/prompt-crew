import * as THREE from 'three';
import type { GameContext } from '../game/context';
import { AUDIO, type SoundId } from '../sim/audioConfig';
import { DRIVE } from '../sim/trafficConfig';
import { makeBrown, makeNoise, playRecipe } from './synth';

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

interface SirenVoice {
  a: OscillatorNode;
  b: OscillatorNode;
  gain: GainNode;
  pan: StereoPannerNode;
}

interface Bed {
  gain: GainNode;
}

type SirenKind = 'wail' | 'hilo' | 'slow';

/**
 * All game audio, synthesized live with Web Audio (no sample files). One-shots are fired from
 * gameplay hooks (`play`); continuous layers (city ambience, traffic and crowd beds, sirens, the
 * engine of the vehicle you're driving) are driven each frame from the game state. Everything is
 * positional relative to the crew: distance sets loudness, left/right offset sets pan.
 * The browser only allows audio after a user gesture, so the context is created on the first key
 * press or click. `M` mutes (remembered between sessions).
 */
export class GameAudio {
  muted = false;

  private ac: AudioContext | null = null;
  private master!: GainNode;
  private analyser!: AnalyserNode;
  private readonly bus = {} as Record<keyof typeof AUDIO.bus, GainNode>;
  private noise!: AudioBuffer;
  private readonly listener = new THREE.Vector3();
  private readonly lastPlay = new Map<SoundId, number>();
  private active: { end: number; vol: number }[] = [];

  // Continuous layers.
  private beds: Record<'rumble' | 'traffic' | 'crowd' | 'wind' | 'hum', Bed> | null = null;
  private sirens: SirenVoice[] = [];
  private engine: { a: OscillatorNode; b: OscillatorNode; lp: BiquadFilterNode; gain: GainNode } | null = null;
  private prevHeat = 0;
  private prevBusted = 0;
  private level = new Float32Array(1024);
  private layerClock = 0;

  constructor() {
    try {
      this.muted = localStorage.getItem(AUDIO.storageKey) === '1';
    } catch {
      /* storage may be unavailable */
    }
    const unlock = (): void => {
      this.init();
      if (this.ac) {
        window.removeEventListener('pointerdown', unlock);
        window.removeEventListener('keydown', unlock);
      }
    };
    window.addEventListener('pointerdown', unlock);
    window.addEventListener('keydown', unlock);
  }

  get ready(): boolean {
    return this.ac !== null && this.ac.state === 'running';
  }

  // -------------------------------------------------------------------------------------------
  // Setup

  private init(): void {
    if (this.ac) return;
    const ac = new AudioContext({ latencyHint: 'interactive' });
    this.ac = ac;

    // Master -> compressor (keeps a firefight from clipping) -> speakers, with a meter tap.
    this.master = ac.createGain();
    this.master.gain.value = this.muted ? 0 : AUDIO.master;
    const comp = ac.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 12;
    comp.ratio.value = 6;
    comp.attack.value = 0.004;
    comp.release.value = 0.2;
    this.analyser = ac.createAnalyser();
    this.analyser.fftSize = 1024;
    this.master.connect(comp);
    comp.connect(ac.destination);
    comp.connect(this.analyser);
    for (const k of Object.keys(AUDIO.bus) as (keyof typeof AUDIO.bus)[]) {
      const g = ac.createGain();
      g.gain.value = AUDIO.bus[k];
      g.connect(this.master);
      this.bus[k] = g;
    }
    this.noise = makeNoise(ac, 2);

    this.buildBeds(ac);
    for (let i = 0; i < AUDIO.sirenVoices; i++) this.sirens.push(this.buildSiren(ac));
    this.buildEngine(ac);
    void ac.resume();
  }

  private loopSource(ac: AudioContext, buf: AudioBuffer): AudioBufferSourceNode {
    const s = ac.createBufferSource();
    s.buffer = buf;
    s.loop = true;
    s.start(0, Math.random() * buf.duration);
    return s;
  }

  private buildBeds(ac: AudioContext): void {
    const make = (src: AudioNode, type: BiquadFilterType, f: number, q: number): Bed => {
      const filter = ac.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = f;
      filter.Q.value = q;
      const gain = ac.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.bus.ambience);
      return { gain };
    };
    const brown = this.loopSource(ac, makeBrown(ac, 4));
    const white = (): AudioBufferSourceNode => this.loopSource(ac, this.noise);
    const hum = ac.createOscillator();
    hum.type = 'sine';
    hum.frequency.value = 120; // the electrical buzz of a lit-up city
    hum.start();
    this.beds = {
      rumble: make(brown, 'lowpass', 200, 0.7),
      traffic: make(white(), 'bandpass', 240, 0.6),
      crowd: make(white(), 'bandpass', 1100, 0.6),
      wind: make(white(), 'bandpass', 2800, 0.4),
      hum: make(hum, 'lowpass', 400, 0.5),
    };
  }

  private buildSiren(ac: AudioContext): SirenVoice {
    const a = ac.createOscillator();
    const b = ac.createOscillator();
    a.type = 'triangle';
    b.type = 'sawtooth';
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 2600;
    const bg = ac.createGain();
    bg.gain.value = 0.25;
    const gain = ac.createGain();
    gain.gain.value = 0;
    const pan = ac.createStereoPanner();
    a.connect(lp);
    b.connect(bg).connect(lp);
    lp.connect(gain).connect(pan).connect(this.bus.sirens);
    a.start();
    b.start();
    return { a, b, gain, pan };
  }

  private buildEngine(ac: AudioContext): void {
    const a = ac.createOscillator();
    const b = ac.createOscillator();
    a.type = 'sawtooth';
    b.type = 'square';
    a.frequency.value = b.frequency.value = 40;
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 500;
    lp.Q.value = 1.5;
    const gain = ac.createGain();
    gain.gain.value = 0;
    const bg = ac.createGain();
    bg.gain.value = 0.5;
    a.connect(lp);
    b.connect(bg).connect(lp);
    lp.connect(gain).connect(this.bus.vehicles);
    a.start();
    b.start();
    this.engine = { a, b, lp, gain };
  }

  // -------------------------------------------------------------------------------------------
  // One-shots

  /** Loudness (0..1) and pan (-1..1) of a sound at `pos` as heard from the crew. */
  private spatial(pos: THREE.Vector3 | null): { vol: number; pan: number } {
    if (!pos) return { vol: 1, pan: 0 };
    const dx = pos.x - this.listener.x;
    const dz = pos.z - this.listener.z;
    const d = Math.hypot(dx, dz);
    if (d >= AUDIO.max) return { vol: 0, pan: 0 };
    const vol = AUDIO.ref / (AUDIO.ref + AUDIO.rolloff * Math.max(0, d - AUDIO.ref));
    const fade = clamp((AUDIO.max - d) / 15, 0, 1); // fade the last 15 m to silence, no pop
    return { vol: vol * fade, pan: clamp(dx / AUDIO.panRange, -1, 1) * 0.85 };
  }

  /** Fire a sound. `scale` sizes it (explosion size, impact speed...); `gain` is a plain level trim. */
  play(id: SoundId, pos: THREE.Vector3 | null = null, scale = 1, gain = 1): void {
    const ac = this.ac;
    if (!ac || ac.state !== 'running' || this.muted) return;
    const now = ac.currentTime;
    const last = this.lastPlay.get(id) ?? -1;
    if (now - last < AUDIO.cooldown[id]) return;
    const { vol, pan } = this.spatial(pos);
    const level = vol * gain;
    if (level < 0.02) return;

    // Cap simultaneous one-shots: drop the new one if it is quieter than everything playing.
    this.active = this.active.filter((s) => s.end > now);
    if (this.active.length >= AUDIO.maxOneShots && level <= Math.min(...this.active.map((s) => s.vol))) return;
    this.lastPlay.set(id, now);
    this.active.push({ end: now + (id === 'explosion' || id === 'bust' ? 2.2 : 1.3), vol: level });

    const panner = ac.createStereoPanner();
    panner.pan.value = pan;
    panner.connect(this.bus.sfx);
    playRecipe(id, { ac, out: panner, noise: this.noise, t: now, vol: level, scale });
  }

  toggleMute(): void {
    this.muted = !this.muted;
    try {
      localStorage.setItem(AUDIO.storageKey, this.muted ? '1' : '0');
    } catch {
      /* ignore */
    }
    if (this.ac) this.master.gain.setTargetAtTime(this.muted ? 0 : AUDIO.master, this.ac.currentTime, 0.05);
  }

  // -------------------------------------------------------------------------------------------
  // Per-frame layers

  update(dt: number, ctx: GameContext): void {
    if (ctx.input.wasPressed('KeyM')) this.toggleMute();
    this.listener.copy(ctx.player.pos);
    // Continuous layers only need ~20 Hz; the mute key is checked every step.
    this.layerClock -= dt;
    if (this.layerClock > 0) return;
    this.layerClock = 0.05;
    const ac = this.ac;
    if (!ac || ac.state !== 'running' || !this.beds) return;
    const now = ac.currentTime;
    const set = (g: GainNode, v: number, tc = 0.35): void => {
      g.gain.setTargetAtTime(v, now, tc);
    };

    // Heat stinger / busted sting from state changes.
    const level = ctx.heat.level;
    if (level > this.prevHeat) this.play('heatUp', null, 1, 0.5 + level * 0.1);
    this.prevHeat = level;
    const busted = ctx.police.bustedTimer > 0 ? 1 : 0;
    if (busted && !this.prevBusted) this.play('bust', null, 1, 0.9);
    this.prevBusted = busted;

    // --- Ambience: rumble always, crowd by nearby people, traffic by nearby moving vehicles,
    //     wind and electrical hum at night. -----------------------------------------------------
    const p = ctx.player.pos;
    let crowd = 0;
    for (const ped of ctx.peds.list) {
      if (!ped.active) continue;
      crowd += 1 / (1 + Math.hypot(ped.pos.x - p.x, ped.pos.z - p.z) / 12);
    }
    let traffic = 0;
    for (const car of ctx.traffic.cars) {
      if (car.wrecked || car.driven) continue;
      const d = Math.hypot(car.pos.x - p.x, car.pos.z - p.z);
      if (d > 60) continue;
      traffic += (clamp(Math.abs(car.speed) / 12, 0, 1.2) * (car.arch.mass > 2 ? 1.6 : 1)) / (1 + d / 12);
    }
    const night = ctx.clock.night;
    set(this.beds.rumble.gain, 0.2 + 0.05 * (1 - night));
    set(this.beds.crowd.gain, clamp(crowd / 9, 0, 1) * 0.09 * (1 - night * 0.55));
    set(this.beds.traffic.gain, clamp(traffic / 6, 0, 1) * 0.16);
    set(this.beds.wind.gain, night * 0.02 + 0.004);
    set(this.beds.hum.gain, night * 0.02);

    this.updateSirens(ctx, now);
    this.updateEngine(ctx, now);
  }

  private sirenKind(id: string | undefined): SirenKind {
    if (id === 'ambulance') return 'hilo';
    if (id === 'firetruck') return 'slow';
    return 'wail';
  }

  private updateSirens(ctx: GameContext, now: number): void {
    const sources = ctx.traffic.sirenSources();
    // Nearest few sirens get a voice.
    const ranked: { d: number; dx: number; kind: SirenKind }[] = [];
    for (const s of sources) {
      const dx = s.x - this.listener.x;
      const d = Math.hypot(dx, s.z - this.listener.z);
      if (d < AUDIO.sirenRange) ranked.push({ d, dx, kind: this.sirenKind(s.car?.arch.id) });
    }
    ranked.sort((a, b) => a.d - b.d);
    const t = ctx.time;
    this.sirens.forEach((v, i) => {
      const s = ranked[i];
      if (!s) {
        v.gain.gain.setTargetAtTime(0, now, 0.15);
        return;
      }
      let f: number;
      if (s.kind === 'hilo') f = Math.floor(t * 1.5 + i) % 2 === 0 ? 960 : 770;
      else if (s.kind === 'slow') f = 520 + 480 * (0.5 + 0.5 * Math.sin(t * Math.PI * 0.4 + i));
      else f = 760 + 520 * (0.5 + 0.5 * Math.sin(t * Math.PI * 0.7 + i));
      v.a.frequency.setTargetAtTime(f, now, 0.03);
      v.b.frequency.setTargetAtTime(f * 2, now, 0.03);
      const vol = AUDIO.ref / (AUDIO.ref + 0.9 * Math.max(0, s.d - AUDIO.ref));
      v.gain.gain.setTargetAtTime(clamp(vol, 0, 1) * 0.55 * clamp((AUDIO.sirenRange - s.d) / 25, 0, 1), now, 0.1);
      v.pan.pan.setTargetAtTime(clamp(s.dx / AUDIO.panRange, -1, 1) * 0.85, now, 0.1);
    });
  }

  /** The engine of the vehicle the crew is driving: pitch follows speed through simulated gears. */
  private updateEngine(ctx: GameContext, now: number): void {
    const e = this.engine;
    if (!e) return;
    const car = ctx.driving.car;
    if (!car) {
      e.gain.gain.setTargetAtTime(0, now, 0.12);
      return;
    }
    const spec = DRIVE[car.arch.id];
    const throttle = ctx.input.isDown('KeyW', 'ArrowUp') ? 1 : 0;
    const gears = car.arch.twoWheel ? 4 : car.arch.mass > 2 ? 6 : 5;
    const span = spec.top / gears;
    const speed = Math.abs(car.speed);
    const gear = Math.min(gears - 1, Math.floor(speed / span));
    const within = clamp((speed - gear * span) / span, 0, 1);
    const rpm = 0.18 + 0.82 * within * (0.7 + 0.3 * throttle);
    const [lo, hi] = car.arch.id === 'bicycle' ? [0, 0] : car.arch.twoWheel ? [70, 230] : car.arch.mass > 2 ? [26, 85] : [34, 118];
    if (hi === 0) {
      e.gain.gain.setTargetAtTime(0, now, 0.1); // pedalling is silent
      return;
    }
    const f = lo + (hi - lo) * rpm;
    e.a.frequency.setTargetAtTime(f, now, 0.04);
    e.b.frequency.setTargetAtTime(f * 0.5, now, 0.04);
    e.lp.frequency.setTargetAtTime(280 + 1900 * rpm * (0.4 + 0.6 * throttle), now, 0.05);
    e.gain.gain.setTargetAtTime(0.08 + 0.13 * (0.35 + 0.65 * throttle) * (0.5 + 0.5 * rpm), now, 0.06);
  }

  // -------------------------------------------------------------------------------------------
  // Debug

  /** Dev/debug: is audio alive, and how loud is the mix right now (RMS 0..1)? */
  stats(): { state: string; muted: boolean; oneShots: number; sirensAudible: number; rms: number } {
    if (!this.ac) return { state: 'locked', muted: this.muted, oneShots: 0, sirensAudible: 0, rms: 0 };
    this.analyser.getFloatTimeDomainData(this.level);
    let sum = 0;
    for (const v of this.level) sum += v * v;
    const now = this.ac.currentTime;
    return {
      state: this.ac.state,
      muted: this.muted,
      oneShots: this.active.filter((s) => s.end > now).length,
      sirensAudible: this.sirens.filter((s) => s.gain.gain.value > 0.01).length,
      rms: Math.sqrt(sum / this.level.length),
    };
  }
}
