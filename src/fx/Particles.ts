import * as THREE from 'three';

export interface EmitOptions {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  life: number;
  size: number;
  color: THREE.Color;
  gravity?: number;
  drag?: number;
  bounce?: number;
  /** Scale multiplier at end of life relative to start (1 = constant). Peaks mid-life when > 1. */
  grow?: number;
  floor?: number;
}

/** glow: additive HDR sparks/fire · solid: lit debris chunks · smoke: translucent low-poly puffs */
export type ParticleKind = 'glow' | 'solid' | 'smoke';

const dummy = new THREE.Object3D();
const hidden = new THREE.Matrix4().makeScale(0, 0, 0);

/**
 * Pooled, instanced particles. One draw call per pool. `glow` pools render additively with
 * HDR colors so they bloom; `solid` pools are lit debris; `smoke` pools are translucent puffs.
 */
export class ParticlePool {
  readonly mesh: THREE.InstancedMesh;
  private readonly cap: number;
  private cursor = 0;
  private readonly pos: Float32Array;
  private readonly vel: Float32Array;
  private readonly rot: Float32Array;
  private readonly life: Float32Array;
  private readonly maxLife: Float32Array;
  private readonly size: Float32Array;
  private readonly gravity: Float32Array;
  private readonly drag: Float32Array;
  private readonly bounce: Float32Array;
  private readonly grow: Float32Array;
  private readonly floor: Float32Array;

  constructor(scene: THREE.Scene, capacity: number, kind: ParticleKind) {
    this.cap = capacity;
    let material: THREE.Material;
    let geometry: THREE.BufferGeometry = new THREE.BoxGeometry(1, 1, 1);
    if (kind === 'glow') {
      material = new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    } else if (kind === 'smoke') {
      material = new THREE.MeshStandardMaterial({ roughness: 1, transparent: true, opacity: 0.55, depthWrite: false, flatShading: true });
      geometry = new THREE.IcosahedronGeometry(0.6, 0);
    } else {
      material = new THREE.MeshStandardMaterial({ roughness: 0.7, metalness: 0.1 });
    }
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = kind === 'solid';
    const white = new THREE.Color(1, 1, 1);
    for (let i = 0; i < capacity; i++) {
      this.mesh.setMatrixAt(i, hidden);
      this.mesh.setColorAt(i, white);
    }
    scene.add(this.mesh);

    this.pos = new Float32Array(capacity * 3);
    this.vel = new Float32Array(capacity * 3);
    this.rot = new Float32Array(capacity * 3);
    this.life = new Float32Array(capacity);
    this.maxLife = new Float32Array(capacity);
    this.size = new Float32Array(capacity);
    this.gravity = new Float32Array(capacity);
    this.drag = new Float32Array(capacity);
    this.bounce = new Float32Array(capacity);
    this.grow = new Float32Array(capacity);
    this.floor = new Float32Array(capacity);
  }

  emit(o: EmitOptions): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.cap;
    const i3 = i * 3;
    this.pos[i3] = o.x;
    this.pos[i3 + 1] = o.y;
    this.pos[i3 + 2] = o.z;
    this.vel[i3] = o.vx;
    this.vel[i3 + 1] = o.vy;
    this.vel[i3 + 2] = o.vz;
    this.rot[i3] = Math.random() * 6.28;
    this.rot[i3 + 1] = Math.random() * 6.28;
    this.rot[i3 + 2] = (Math.random() - 0.5) * 12;
    this.life[i] = o.life;
    this.maxLife[i] = o.life;
    this.size[i] = o.size;
    this.gravity[i] = o.gravity ?? 0;
    this.drag[i] = o.drag ?? 0;
    this.bounce[i] = o.bounce ?? 0;
    this.grow[i] = o.grow ?? 0;
    this.floor[i] = o.floor ?? 0.05;
    this.mesh.setColorAt(i, o.color);
    this.mesh.instanceColor!.needsUpdate = true;
  }

  update(dt: number): void {
    for (let i = 0; i < this.cap; i++) {
      if (this.life[i]! <= 0) continue;
      const life = (this.life[i] = this.life[i]! - dt);
      if (life <= 0) {
        this.mesh.setMatrixAt(i, hidden);
        continue;
      }
      const i3 = i * 3;
      const k = Math.exp(-this.drag[i]! * dt);
      this.vel[i3] = this.vel[i3]! * k;
      this.vel[i3 + 1] = this.vel[i3 + 1]! * k - this.gravity[i]! * dt;
      this.vel[i3 + 2] = this.vel[i3 + 2]! * k;
      this.pos[i3] = this.pos[i3]! + this.vel[i3]! * dt;
      this.pos[i3 + 1] = this.pos[i3 + 1]! + this.vel[i3 + 1]! * dt;
      this.pos[i3 + 2] = this.pos[i3 + 2]! + this.vel[i3 + 2]! * dt;

      const half = this.size[i]! * 0.5;
      if (this.pos[i3 + 1]! < this.floor[i]! + half) {
        this.pos[i3 + 1] = this.floor[i]! + half;
        if (this.vel[i3 + 1]! < 0) {
          this.vel[i3 + 1] = -this.vel[i3 + 1]! * this.bounce[i]!;
          this.vel[i3] = this.vel[i3]! * 0.6;
          this.vel[i3 + 2] = this.vel[i3 + 2]! * 0.6;
          this.rot[i3 + 2] = this.rot[i3 + 2]! * 0.5;
        }
      }
      this.rot[i3] = this.rot[i3]! + this.rot[i3 + 2]! * dt;
      this.rot[i3 + 1] = this.rot[i3 + 1]! + this.rot[i3 + 2]! * dt * 0.7;

      const t = 1 - life / this.maxLife[i]!; // 0 → 1 over lifetime
      const g = this.grow[i]!;
      const scale = g > 0 ? this.size[i]! * (1 + g * Math.sin(t * Math.PI)) * (1 - t * 0.5) : this.size[i]! * (1 - t * t);
      dummy.position.set(this.pos[i3]!, this.pos[i3 + 1]!, this.pos[i3 + 2]!);
      dummy.rotation.set(this.rot[i3]!, this.rot[i3 + 1]!, 0);
      dummy.scale.setScalar(Math.max(0.0001, scale));
      dummy.updateMatrix();
      this.mesh.setMatrixAt(i, dummy.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
