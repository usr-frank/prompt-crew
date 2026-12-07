import * as THREE from 'three';
import type { AABB } from '../engine/collision';
import type { Axis } from '../world/Signals';

export interface Lane {
  axis: Axis;
  dir: 1 | -1;
  /** Lane centre offset across the road. */
  cross: number;
}

export const CAR_HALF_LEN = 2.15;
export const CAR_HALF_WID = 1.0;
export const CAR_MAX_HP = 100;

const BODY_COLORS = ['#e8ecf2', '#1f2430', '#c7313c', '#2f6bff', '#f2c23a', '#3dbb8a', '#8a5cff', '#ff7a2f', '#8c96a8'];

// Shared resources across all cars.
const glassMat = new THREE.MeshStandardMaterial({ color: '#0e1218', roughness: 0.15, metalness: 0.8 });
const tireMat = new THREE.MeshStandardMaterial({ color: '#121316', roughness: 0.9 });
const headMat = new THREE.MeshBasicMaterial({ color: new THREE.Color('#fff4dc').multiplyScalar(4) });
const bodyGeo = new THREE.BoxGeometry(CAR_HALF_WID * 2, 0.7, CAR_HALF_LEN * 2);
const cabinGeo = new THREE.BoxGeometry(1.72, 0.62, 2.2);
const wheelGeo = new THREE.CylinderGeometry(0.36, 0.36, 0.3, 14).rotateZ(Math.PI / 2);
const lampGeo = new THREE.BoxGeometry(0.42, 0.16, 0.06);
const beamGeo = new THREE.PlaneGeometry(3.2, 7).rotateX(-Math.PI / 2);
let beamTex: THREE.Texture | null = null;

/** Soft radial gradient used for the fake headlight pool on the asphalt. */
function headlightTexture(): THREE.Texture {
  if (beamTex) return beamTex;
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(32, 128, 4, 32, 96, 90);
  g.addColorStop(0, 'rgba(255,240,210,0.9)');
  g.addColorStop(0.5, 'rgba(255,230,190,0.25)');
  g.addColorStop(1, 'rgba(255,230,190,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 128);
  beamTex = new THREE.CanvasTexture(c);
  beamTex.colorSpace = THREE.SRGBColorSpace;
  return beamTex;
}

/**
 * A traffic car: mesh + kinematic lane state. `s` is the distance travelled along the lane,
 * measured in the lane's travel direction, with 0 at the intersection centre.
 */
export class Car {
  readonly group = new THREE.Group();
  readonly bodyMat: THREE.MeshStandardMaterial;
  private readonly tailMat = new THREE.MeshBasicMaterial({ color: '#ff2b45' });
  private readonly beamMat: THREE.MeshBasicMaterial;
  private readonly baseColor: THREE.Color;
  readonly aabb: AABB = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  readonly pos = new THREE.Vector3();
  readonly forward = new THREE.Vector3();

  s: number;
  speed = 0;
  hp = CAR_MAX_HP;
  wrecked = false;
  wreckTimer = 0;
  braking = false;
  flash = 0;

  constructor(readonly lane: Lane, s: number, colorIndex: number) {
    this.s = s;
    this.baseColor = new THREE.Color(BODY_COLORS[colorIndex % BODY_COLORS.length]!);
    this.bodyMat = new THREE.MeshStandardMaterial({
      color: this.baseColor.clone(), roughness: 0.32, metalness: 0.55, emissive: 0xffffff, emissiveIntensity: 0,
    });

    const body = new THREE.Mesh(bodyGeo, this.bodyMat);
    body.position.y = 0.62;
    const cabin = new THREE.Mesh(cabinGeo, glassMat);
    cabin.position.set(0, 1.27, -0.25);
    this.group.add(body, cabin);
    for (const [x, z] of [[-1, 1.35], [1, 1.35], [-1, -1.35], [1, -1.35]] as const) {
      const w = new THREE.Mesh(wheelGeo, tireMat);
      w.position.set(x * 0.92, 0.36, z);
      this.group.add(w);
    }
    for (const x of [-0.62, 0.62]) {
      const h = new THREE.Mesh(lampGeo, headMat);
      h.position.set(x, 0.72, CAR_HALF_LEN + 0.01);
      const t = new THREE.Mesh(lampGeo, this.tailMat);
      t.position.set(x, 0.75, -CAR_HALF_LEN - 0.01);
      this.group.add(h, t);
    }
    this.beamMat = new THREE.MeshBasicMaterial({
      map: headlightTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.55,
    });
    const beam = new THREE.Mesh(beamGeo, this.beamMat);
    beam.position.set(0, 0.04, CAR_HALF_LEN + 3.4);
    this.group.add(beam);

    this.group.traverse((o) => {
      if ((o as THREE.Mesh).isMesh && o !== beam) {
        o.castShadow = true;
        o.receiveShadow = true;
      }
    });

    const { axis, dir } = lane;
    this.forward.set(axis === 'x' ? dir : 0, 0, axis === 'z' ? dir : 0);
    this.group.rotation.y = Math.atan2(this.forward.x, this.forward.z);
    this.syncTransform();
  }

  syncTransform(): void {
    const { axis, dir, cross } = this.lane;
    if (axis === 'z') this.pos.set(cross, 0, dir * this.s);
    else this.pos.set(dir * this.s, 0, cross);
    this.group.position.copy(this.pos);
    const hx = axis === 'x' ? CAR_HALF_LEN : CAR_HALF_WID;
    const hz = axis === 'z' ? CAR_HALF_LEN : CAR_HALF_WID;
    this.aabb.minX = this.pos.x - hx;
    this.aabb.maxX = this.pos.x + hx;
    this.aabb.minZ = this.pos.z - hz;
    this.aabb.maxZ = this.pos.z + hz;
  }

  /** Update lights: brake glow, hazard blink (gridlock), hit flash. */
  updateLights(dt: number, time: number, hazards: boolean): void {
    if (this.flash > 0) this.flash -= dt;
    this.bodyMat.emissiveIntensity = this.flash > 0 ? 1.2 : 0;
    if (this.wrecked) return;
    const blink = hazards && Math.sin(time * 10) > 0;
    if (blink) this.tailMat.color.set('#ffb02e').multiplyScalar(5);
    else this.tailMat.color.set('#ff2b45').multiplyScalar(this.braking ? 5 : 1.4);
  }

  wreck(): void {
    this.wrecked = true;
    this.speed = 0;
    this.bodyMat.color.set('#16171a');
    this.bodyMat.roughness = 0.9;
    this.bodyMat.metalness = 0.2;
    this.tailMat.color.set('#000000');
    this.beamMat.opacity = 0;
    this.group.rotation.z = (Math.random() - 0.5) * 0.15;
  }

  restore(s: number): void {
    this.wrecked = false;
    this.hp = CAR_MAX_HP;
    this.s = s;
    this.speed = 8;
    this.bodyMat.color.copy(this.baseColor);
    this.bodyMat.roughness = 0.32;
    this.bodyMat.metalness = 0.55;
    this.beamMat.opacity = 0.55;
    this.group.rotation.z = 0;
    this.syncTransform();
  }
}
