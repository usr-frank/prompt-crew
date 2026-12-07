import type * as THREE from 'three';

/** Axis-aligned box on the ground plane (x/z), in world meters. */
export interface AABB {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function aabbFromCenter(x: number, z: number, halfW: number, halfD: number): AABB {
  return { minX: x - halfW, maxX: x + halfW, minZ: z - halfD, maxZ: z + halfD };
}

export function pointInAABB(x: number, z: number, b: AABB, pad = 0): boolean {
  return x >= b.minX - pad && x <= b.maxX + pad && z >= b.minZ - pad && z <= b.maxZ + pad;
}

export function circleIntersectsAABB(x: number, z: number, r: number, b: AABB): boolean {
  const cx = Math.max(b.minX, Math.min(x, b.maxX));
  const cz = Math.max(b.minZ, Math.min(z, b.maxZ));
  const dx = x - cx;
  const dz = z - cz;
  return dx * dx + dz * dz < r * r;
}

/**
 * Push a circle (pos.x/pos.z, radius r) out of a box. Returns the push normal's
 * axis-aligned components via `outNormal` (optional) and true if a collision occurred.
 */
export function resolveCircleAABB(pos: THREE.Vector3, r: number, b: AABB, outNormal?: THREE.Vector3): boolean {
  const cx = Math.max(b.minX, Math.min(pos.x, b.maxX));
  const cz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
  const dx = pos.x - cx;
  const dz = pos.z - cz;
  const d2 = dx * dx + dz * dz;
  if (d2 >= r * r) return false;

  let nx: number;
  let nz: number;
  if (d2 > 1e-8) {
    const d = Math.sqrt(d2);
    nx = dx / d;
    nz = dz / d;
    pos.x += nx * (r - d);
    pos.z += nz * (r - d);
  } else {
    // Center is inside the box: exit along the axis of least penetration.
    const left = pos.x - b.minX;
    const right = b.maxX - pos.x;
    const top = pos.z - b.minZ;
    const bottom = b.maxZ - pos.z;
    const m = Math.min(left, right, top, bottom);
    nx = m === left ? -1 : m === right ? 1 : 0;
    nz = nx !== 0 ? 0 : m === top ? -1 : 1;
    if (nx < 0) pos.x = b.minX - r;
    else if (nx > 0) pos.x = b.maxX + r;
    else if (nz < 0) pos.z = b.minZ - r;
    else pos.z = b.maxZ + r;
  }
  outNormal?.set(nx, 0, nz);
  return true;
}

/** Push circle A out of circle B (B is static). Returns true on overlap. */
export function resolveCircleCircle(pos: THREE.Vector3, r: number, bx: number, bz: number, br: number): boolean {
  const dx = pos.x - bx;
  const dz = pos.z - bz;
  const rr = r + br;
  const d2 = dx * dx + dz * dz;
  if (d2 >= rr * rr || d2 < 1e-10) return false;
  const d = Math.sqrt(d2);
  pos.x += (dx / d) * (rr - d);
  pos.z += (dz / d) * (rr - d);
  return true;
}

export const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);

/** Frame-rate independent exponential approach factor. */
export const damp = (lambda: number, dt: number): number => 1 - Math.exp(-lambda * dt);
