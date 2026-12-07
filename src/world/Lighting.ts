import * as THREE from 'three';

const SHADOW_EXTENT = 46;
/** Direction the dusk key light comes from (low, warm, raking across the blocks). */
const KEY_DIR = new THREE.Vector3(-0.75, 1, 0.35).normalize();

/**
 * Dusk lighting rig: one shadow-casting warm key light that follows the focus point,
 * plus cool hemisphere fill. Street lamps/neon are owned by the City.
 */
export class Lighting {
  readonly key: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;

  constructor(scene: THREE.Scene) {
    this.hemi = new THREE.HemisphereLight(0x6f84c9, 0x1a1420, 0.9);
    scene.add(this.hemi);

    this.key = new THREE.DirectionalLight(0xffb27a, 2.1);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    const cam = this.key.shadow.camera;
    cam.left = cam.bottom = -SHADOW_EXTENT;
    cam.right = cam.top = SHADOW_EXTENT;
    cam.near = 1;
    cam.far = 160;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.04;
    this.key.shadow.radius = 3;
    scene.add(this.key);
    scene.add(this.key.target);
  }

  /** Keep the shadow frustum centred on what the camera sees, snapped to texels to avoid shimmer. */
  follow(focus: THREE.Vector3): void {
    const texel = (SHADOW_EXTENT * 2) / this.key.shadow.mapSize.x;
    const fx = Math.round(focus.x / texel) * texel;
    const fz = Math.round(focus.z / texel) * texel;
    this.key.target.position.set(fx, 0, fz);
    this.key.position.set(fx + KEY_DIR.x * 80, KEY_DIR.y * 80, fz + KEY_DIR.z * 80);
  }
}
