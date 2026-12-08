import * as THREE from 'three';
import type { Engine } from '../engine/Engine';
import type { GameContext } from '../game/context';
import { DENSITY_KEYS, TIME, TIME_KEYS, phaseLabel, type TimeKey } from '../sim/timeOfDayConfig';
import type { City } from './City';
import type { Lighting } from './Lighting';

const smooth = (t: number): number => t * t * (3 - 2 * t);

/** Pre-parsed keyframe colors (avoids parsing hex strings every update). */
interface ParsedKey extends TimeKey {
  c: { sky: THREE.Color; key: THREE.Color; hemiSky: THREE.Color; hemiGround: THREE.Color };
}
const KEYS: ParsedKey[] = TIME_KEYS.map((k) => ({
  ...k,
  c: { sky: new THREE.Color(k.sky), key: new THREE.Color(k.keyColor), hemiSky: new THREE.Color(k.hemiSky), hemiGround: new THREE.Color(k.hemiGround) },
}));

const sky = new THREE.Color();
const keyColor = new THREE.Color();
const hemiSky = new THREE.Color();
const hemiGround = new THREE.Color();
const sunDir = new THREE.Vector3();
const moonDir = new THREE.Vector3(0.6, 1.1, -0.3).normalize();
const keyDir = new THREE.Vector3();

/**
 * The 24-hour clock. It drives the sun/moon rig, sky and fog, exposure and bloom, the city's lit
 * windows / neon / street lamps, vehicle headlights, and how many people and cars are out.
 * Everything keys off one number (`hour`) and the keyframes in `sim/timeOfDayConfig.ts`.
 */
export class TimeOfDay {
  /** Hour of day, 0..24. */
  hour: number = TIME.startHour;
  /** 0 = broad daylight, 1 = full night. */
  night = 0;
  private applyIn = 0;

  constructor(
    private readonly scene: THREE.Scene,
    private readonly engine: Engine,
    private readonly lighting: Lighting,
    private readonly city: City,
  ) {}

  get label(): string {
    return phaseLabel(this.hour);
  }

  /** "18:42" */
  get clockText(): string {
    const h = Math.floor(this.hour) % 24;
    const m = Math.floor((this.hour - Math.floor(this.hour)) * 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  update(dt: number, ctx: GameContext): void {
    this.hour = (this.hour + (dt * 24) / TIME.dayLengthSeconds) % 24;
    if (ctx.input.wasPressed('KeyT')) {
      this.hour = (this.hour + TIME.skipHours) % 24;
      this.applyIn = 0;
    }
    this.applyIn -= dt;
    if (this.applyIn > 0) return;
    this.applyIn = TIME.applyInterval;
    this.apply(ctx);
  }

  /** Jump the clock (debug / scripted checks). */
  setHour(hour: number, ctx: GameContext): void {
    this.hour = ((hour % 24) + 24) % 24;
    this.apply(ctx);
  }

  private apply(ctx: GameContext): void {
    // Find the surrounding keyframes (the list wraps past midnight).
    const h = this.hour;
    let i = KEYS.length - 1;
    for (let k = 0; k < KEYS.length; k++) if (KEYS[k]!.hour <= h) i = k;
    const a = KEYS[i]!;
    const b = KEYS[(i + 1) % KEYS.length]!;
    const span = (b.hour - a.hour + 24) % 24 || 24;
    const t = smooth(Math.min(1, ((h - a.hour + 24) % 24) / span));
    const mix = (x: number, y: number): number => x + (y - x) * t;

    sky.copy(a.c.sky).lerp(b.c.sky, t);
    keyColor.copy(a.c.key).lerp(b.c.key, t);
    hemiSky.copy(a.c.hemiSky).lerp(b.c.hemiSky, t);
    hemiGround.copy(a.c.hemiGround).lerp(b.c.hemiGround, t);
    this.night = mix(a.night, b.night);

    // Sun sweeps east to west between 06:00 and 18:00, then the cool moon takes over.
    const arc = Math.min(1, Math.max(0, (h - 6) / 12)) * Math.PI;
    sunDir.set(Math.cos(arc) * 0.9, 0.9 + 0.4 * Math.sin(arc), 0.35).normalize();
    const moonMix = smooth(Math.min(1, Math.max(0, (this.night - 0.55) / 0.45)));
    keyDir.copy(sunDir).lerp(moonDir, moonMix).normalize();

    (this.scene.background as THREE.Color).copy(sky);
    (this.scene.fog as THREE.Fog).color.copy(sky);
    this.lighting.setLook(keyColor, mix(a.keyIntensity, b.keyIntensity), hemiSky, hemiGround, mix(a.hemiIntensity, b.hemiIntensity), keyDir);
    this.engine.setLook(mix(a.exposure, b.exposure), mix(a.bloom, b.bloom));
    this.city.setNight(this.night);
    ctx.traffic.setNight(this.night);

    // Busy streets by day, quiet at 3 a.m.
    let d = DENSITY_KEYS.length - 1;
    for (let k = 0; k < DENSITY_KEYS.length; k++) if (DENSITY_KEYS[k]!.hour <= h) d = k;
    const da = DENSITY_KEYS[d]!;
    const db = DENSITY_KEYS[Math.min(d + 1, DENSITY_KEYS.length - 1)]!;
    const dspan = db.hour - da.hour || 1;
    const dt2 = Math.min(1, Math.max(0, (h - da.hour) / dspan));
    ctx.peds.setDensity(da.ped + (db.ped - da.ped) * dt2);
    ctx.traffic.setDensity(da.traffic + (db.traffic - da.traffic) * dt2);
  }
}
