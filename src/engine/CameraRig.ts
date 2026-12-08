import * as THREE from 'three';
import { damp } from './collision';

/** Camera offset from the focus point: high and pulled back for an angled top-down view. */
const OFFSET = new THREE.Vector3(0, 38, 24);
const FOLLOW_SHARPNESS = 6;
const LOOK_AHEAD = 4;
const MAX_SHAKE = 1.1;

/**
 * Angled top-down follow camera with aim look-ahead and trauma-based screen shake.
 */
export class CameraRig {
  private readonly focus = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private trauma = 0;
  private t = 0;

  constructor(private readonly camera: THREE.PerspectiveCamera) {}

  snapTo(target: THREE.Vector3): void {
    this.focus.copy(target);
    this.apply(0);
  }

  /** Add screen shake, 0..1. */
  shake(amount: number): void {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  update(dt: number, target: THREE.Vector3, aimDir: THREE.Vector3, lookAhead = LOOK_AHEAD): void {
    this.desired.copy(target).addScaledVector(aimDir, lookAhead);
    this.desired.y = 0;
    this.focus.lerp(this.desired, damp(FOLLOW_SHARPNESS, dt));
    this.trauma = Math.max(0, this.trauma - dt * 1.6);
    this.t += dt;
    this.apply(dt);
  }

  private apply(dt: number): void {
    const s = this.trauma * this.trauma * MAX_SHAKE;
    const t = this.t * 38;
    const sx = s * (Math.sin(t * 1.3) + Math.sin(t * 2.9 + 1.7)) * 0.5;
    const sz = s * (Math.sin(t * 1.7 + 4.1) + Math.sin(t * 3.3)) * 0.5;
    this.camera.position.set(this.focus.x + OFFSET.x + sx, OFFSET.y, this.focus.z + OFFSET.z + sz);
    this.camera.lookAt(this.focus.x + sx * 0.5, 0, this.focus.z + sz * 0.5);
    if (dt > 0) this.camera.rotateZ(s * 0.02 * Math.sin(t * 2.1));
  }
}
