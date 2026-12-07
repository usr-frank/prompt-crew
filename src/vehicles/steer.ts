import * as THREE from 'three';
import { resolveCircleAABB, type AABB } from '../engine/collision';

/** Anything that drives on the ground plane with a heading (cruisers, emergency units). */
export interface Mover {
  readonly pos: THREE.Vector3;
  readonly forward: THREE.Vector3;
  speed: number;
  heading: number;
}

const normal = new THREE.Vector3();
const out = new THREE.Vector3();

/**
 * Collide a mover's circle with a static box and slide along it instead of stopping dead.
 * A head-on hit swings toward whichever side the waypoint (wx, wz) lies on, so poles get
 * driven around rather than pinning the vehicle.
 */
export function slideOffBox(m: Mover, radius: number, box: AABB, wx: number, wz: number): void {
  if (!resolveCircleAABB(m.pos, radius, box, normal)) return;
  const into = m.forward.dot(normal);
  if (into >= 0) return;
  let tx = -normal.z;
  let tz = normal.x;
  if (tx * (wx - m.pos.x) + tz * (wz - m.pos.z) < 0) {
    tx = -tx;
    tz = -tz;
  }
  const k = -into;
  out.set(m.forward.x + normal.x * k + tx * k, 0, m.forward.z + normal.z * k + tz * k);
  m.speed *= 0.93;
  if (out.lengthSq() > 1e-4) m.heading = Math.atan2(out.x, out.z);
}
