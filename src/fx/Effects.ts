import * as THREE from 'three';
import { rand } from '../engine/random';
import { ParticlePool } from './Particles';
import { Rings } from './Rings';

const FLASH_POOL = 4;
const tmpColor = new THREE.Color();

interface Flash {
  light: THREE.PointLight;
  peak: number;
  life: number;
  max: number;
}

interface Emitter {
  pos: THREE.Vector3;
  life: number;
  kind: 'water' | 'smoke' | 'fire';
}

const SMOKE = new THREE.Color('#2b2d33');
const FIRE = new THREE.Color('#ff7a1f').multiplyScalar(5);
const WATER = new THREE.Color('#8fd8ff').multiplyScalar(1.6);

/**
 * Facade over all runtime visual effects: particles, ground rings, light flashes and
 * short-lived emitters (hydrant geysers, burning wrecks).
 */
export class Effects {
  readonly glow: ParticlePool;
  readonly solid: ParticlePool;
  readonly smoke: ParticlePool;
  readonly rings: Rings;
  private readonly flashes: Flash[] = [];
  private readonly emitters: Emitter[] = [];

  constructor(scene: THREE.Scene) {
    this.glow = new ParticlePool(scene, 900, 'glow');
    this.solid = new ParticlePool(scene, 400, 'solid');
    this.smoke = new ParticlePool(scene, 400, 'smoke');
    this.rings = new Rings(scene);
    // Lights stay in the scene permanently (intensity 0) so the shader light count never changes.
    for (let i = 0; i < FLASH_POOL; i++) {
      const light = new THREE.PointLight(0xffffff, 0, 18, 1.6);
      scene.add(light);
      this.flashes.push({ light, peak: 0, life: 0, max: 1 });
    }
  }

  flash(pos: THREE.Vector3, color: THREE.ColorRepresentation, intensity: number, duration: number, y = 2): void {
    const f = this.flashes.reduce((a, b) => (b.life < a.life ? b : a));
    f.light.position.set(pos.x, y, pos.z);
    f.light.color.set(color);
    f.peak = intensity;
    f.life = f.max = duration;
  }

  sparks(pos: THREE.Vector3, dir: THREE.Vector3 | null, color: THREE.Color, count: number, speed = 10): void {
    for (let i = 0; i < count; i++) {
      let vx = rand(-1, 1);
      let vz = rand(-1, 1);
      if (dir) {
        vx = dir.x + vx * 0.6;
        vz = dir.z + vz * 0.6;
      }
      const s = speed * rand(0.4, 1);
      this.glow.emit({
        x: pos.x, y: pos.y, z: pos.z,
        vx: vx * s, vy: rand(1, 6), vz: vz * s,
        life: rand(0.15, 0.4), size: rand(0.08, 0.18), color,
        gravity: 18, drag: 3, bounce: 0.4,
      });
    }
  }

  debris(pos: THREE.Vector3, color: THREE.Color, count: number, force = 7, size = 0.35): void {
    for (let i = 0; i < count; i++) {
      tmpColor.copy(color).multiplyScalar(rand(0.6, 1.1));
      this.solid.emit({
        x: pos.x + rand(-0.3, 0.3), y: pos.y + rand(0, 0.6), z: pos.z + rand(-0.3, 0.3),
        vx: rand(-1, 1) * force, vy: rand(3, 9), vz: rand(-1, 1) * force,
        life: rand(1.4, 2.6), size: size * rand(0.4, 1.2), color: tmpColor,
        gravity: 22, drag: 0.8, bounce: 0.35,
      });
    }
  }

  smokePuff(pos: THREE.Vector3, size = 1): void {
    tmpColor.copy(SMOKE).multiplyScalar(rand(0.7, 1.3));
    this.smoke.emit({
      x: pos.x + rand(-0.4, 0.4), y: pos.y, z: pos.z + rand(-0.4, 0.4),
      vx: rand(-0.6, 0.6), vy: rand(1.5, 3), vz: rand(-0.6, 0.6),
      life: rand(1.2, 2), size: size * rand(0.5, 0.9), color: tmpColor,
      gravity: -0.5, drag: 1.2, grow: 0.8, floor: -10,
    });
  }

  /** Audio hook: set by the game so every explosion also makes noise. */
  onExplosion: ((pos: THREE.Vector3, scale: number) => void) | null = null;

  explosion(pos: THREE.Vector3, scale = 1): void {
    this.onExplosion?.(pos, scale);
    this.flash(pos, '#ff8a3d', 80 * scale, 0.5);
    this.rings.spawn(pos, tmpColor.set('#ff9b3d').multiplyScalar(3), 9 * scale, 0.55);
    for (let i = 0; i < 46 * scale; i++) {
      const a = rand(0, Math.PI * 2);
      const s = rand(3, 14) * scale;
      tmpColor.copy(FIRE).multiplyScalar(rand(0.4, 1));
      this.glow.emit({
        x: pos.x, y: pos.y + rand(0, 1), z: pos.z,
        vx: Math.cos(a) * s, vy: rand(2, 12), vz: Math.sin(a) * s,
        life: rand(0.3, 0.8), size: rand(0.25, 0.7) * scale, color: tmpColor,
        gravity: 6, drag: 3.5,
      });
    }
    for (let i = 0; i < 12 * scale; i++) this.smokePuff(pos, 1.3 * scale);
  }

  /** Long-lived emitter: hydrant geyser, smoking or burning wreck. */
  emitter(pos: THREE.Vector3, kind: Emitter['kind'], life: number): void {
    this.emitters.push({ pos: pos.clone(), kind, life });
  }

  update(dt: number): void {
    this.glow.update(dt);
    this.solid.update(dt);
    this.smoke.update(dt);
    this.rings.update(dt);

    for (const f of this.flashes) {
      if (f.life <= 0) {
        f.light.intensity = 0;
        continue;
      }
      f.life -= dt;
      const t = Math.max(0, f.life / f.max);
      f.light.intensity = f.peak * t * t;
    }

    for (let i = this.emitters.length - 1; i >= 0; i--) {
      const e = this.emitters[i]!;
      e.life -= dt;
      if (e.life <= 0) {
        this.emitters.splice(i, 1);
        continue;
      }
      if (e.kind === 'water') {
        for (let k = 0; k < 3; k++) {
          tmpColor.copy(WATER).multiplyScalar(rand(0.6, 1));
          this.glow.emit({
            x: e.pos.x, y: e.pos.y + 0.6, z: e.pos.z,
            vx: rand(-1.4, 1.4), vy: rand(9, 14) * Math.min(1, e.life / 2), vz: rand(-1.4, 1.4),
            life: rand(0.7, 1.1), size: rand(0.1, 0.22), color: tmpColor,
            gravity: 20, drag: 0.4, bounce: 0.1, floor: 0.2,
          });
        }
      } else if (Math.random() < dt * (e.kind === 'fire' ? 12 : 6)) {
        this.smokePuff(e.pos, e.kind === 'fire' ? 0.9 : 0.6);
        if (e.kind === 'fire') {
          tmpColor.copy(FIRE).multiplyScalar(rand(0.3, 0.8));
          this.glow.emit({
            x: e.pos.x + rand(-0.6, 0.6), y: e.pos.y, z: e.pos.z + rand(-0.6, 0.6),
            vx: 0, vy: rand(2, 4), vz: 0, life: rand(0.3, 0.6), size: rand(0.3, 0.6), color: tmpColor,
            drag: 1, floor: -10,
          });
        }
      }
    }
  }
}
