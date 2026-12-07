import * as THREE from 'three';
import { aabbFromCenter, type AABB } from '../engine/collision';
import { ROAD_HALF, SIDEWALK_Y } from './layout';

export type Axis = 'x' | 'z';
export type SignalState = 'green' | 'amber' | 'red';

const GREEN_TIME = 9;
const AMBER_TIME = 2;
const ALL_RED_TIME = 1.2;
const CYCLE = (GREEN_TIME + AMBER_TIME + ALL_RED_TIME) * 2;

const COLORS: Record<SignalState, THREE.Color> = {
  green: new THREE.Color('#2dff9a').multiplyScalar(4),
  amber: new THREE.Color('#ffb02e').multiplyScalar(4),
  red: new THREE.Color('#ff2b45').multiplyScalar(4),
};
const OFF = new THREE.Color('#1a1d24');

interface SignalHead {
  axis: Axis;
  lamp: THREE.MeshBasicMaterial;
  glow: THREE.PointLight;
}

/**
 * Four-way traffic signal controller with physical signal poles at each corner.
 * Supports a "gridlock" override that forces every approach to a strobing red.
 */
export class Signals {
  readonly colliders: AABB[] = [];
  private readonly heads: SignalHead[] = [];
  private t = 0;
  private gridlock = false;
  private strobe = 0;

  constructor(scene: THREE.Scene) {
    const poleMat = new THREE.MeshStandardMaterial({ color: '#2b2f38', roughness: 0.45, metalness: 0.7 });
    const headMat = new THREE.MeshStandardMaterial({ color: '#111318', roughness: 0.4 });
    const corner = ROAD_HALF + 1.6;

    for (const axis of ['z', 'x'] as const) {
      for (const dir of [1, -1]) {
        // Pole sits on the right-hand corner before the intersection for traffic moving along `dir`.
        const along = -dir * corner;
        const crossSign = axis === 'z' ? -dir : dir;
        const cross = crossSign * corner;
        const px = axis === 'z' ? cross : along;
        const pz = axis === 'z' ? along : cross;

        const g = new THREE.Group();
        g.position.set(px, SIDEWALK_Y, pz);
        const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.16, 5.8, 8), poleMat);
        pole.position.y = 2.9;
        pole.castShadow = true;
        g.add(pole);

        // Mast arm reaching over the approach lanes.
        const armLen = corner - 2;
        const arm = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, armLen), poleMat);
        arm.castShadow = true;
        const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.5, 1.3), headMat);
        head.castShadow = true;
        const lampMat = new THREE.MeshBasicMaterial({ color: COLORS.red.clone() });
        const lamp = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 16), lampMat);

        // Orient the arm group so local +z points from the pole toward the road centre line.
        const armGroup = new THREE.Group();
        armGroup.position.y = 5.6;
        const toward = axis === 'z' ? new THREE.Vector3(-Math.sign(px), 0, 0) : new THREE.Vector3(0, 0, -Math.sign(pz));
        armGroup.rotation.y = Math.atan2(toward.x, toward.z);
        arm.position.z = armLen / 2;
        head.position.set(0, -0.1, armLen - 0.4);
        lamp.position.set(0, 0.2, armLen - 0.4);
        armGroup.add(arm, head, lamp);
        g.add(armGroup);
        scene.add(g);

        const glow = new THREE.PointLight(COLORS.red, 6, 7, 2);
        glow.position.set(px + toward.x * (armLen - 0.4), SIDEWALK_Y + 4.6, pz + toward.z * (armLen - 0.4));
        scene.add(glow);

        this.heads.push({ axis, lamp: lampMat, glow });
        this.colliders.push(aabbFromCenter(px, pz, 0.25, 0.25));
      }
    }
  }

  get isGridlocked(): boolean {
    return this.gridlock;
  }

  setGridlock(on: boolean): void {
    this.gridlock = on;
  }

  /** Signal state for traffic travelling along `axis`. */
  state(axis: Axis): SignalState {
    if (this.gridlock) return 'red';
    const phase = this.t % CYCLE;
    const half = CYCLE / 2;
    const local = axis === 'z' ? phase : (phase + half) % CYCLE;
    if (local < GREEN_TIME) return 'green';
    if (local < GREEN_TIME + AMBER_TIME) return 'amber';
    return 'red';
  }

  /** Seconds until traffic along `axis` next gets a non-red light: 0 if it isn't red, Infinity under gridlock. */
  redRemaining(axis: Axis): number {
    if (this.gridlock) return Infinity;
    const phase = this.t % CYCLE;
    const local = axis === 'z' ? phase : (phase + CYCLE / 2) % CYCLE;
    return local < GREEN_TIME + AMBER_TIME ? 0 : CYCLE - local;
  }

  update(dt: number): void {
    if (!this.gridlock) this.t += dt;
    this.strobe += dt;
    const on = !this.gridlock || Math.sin(this.strobe * 18) > -0.2;
    for (const h of this.heads) {
      const s = this.state(h.axis);
      h.lamp.color.copy(on ? COLORS[s] : OFF);
      h.glow.color.copy(COLORS[s]).multiplyScalar(0.25);
      h.glow.intensity = on ? (this.gridlock ? 14 : 6) : 0;
    }
  }
}
