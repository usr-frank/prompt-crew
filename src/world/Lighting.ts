import * as THREE from 'three';

// Shadow map: 3072 px over an 80 m square (~2.6 cm/texel) with a light PCF blur gives crisp, stable
// shadows for the street kit; measured at the same GPU cost as the old 2048 px / 92 m setup.
const SHADOW_EXTENT = 40;
const SHADOW_MAP_SIZE = 3072;
const SHADOW_BLUR = 1.5;

/**
 * Lighting rig: one shadow-casting key light (sun by day, moon by night) that follows the focus
 * point, plus hemisphere fill. `TimeOfDay` drives the look. Street lamps/neon are owned by the City.
 */
export class Lighting {
  readonly key: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  /** Direction the key light comes from (updated by `setLook`). */
  private readonly keyDir = new THREE.Vector3(-0.75, 1, 0.35).normalize();

  constructor(scene: THREE.Scene) {
    this.hemi = new THREE.HemisphereLight(0x6f84c9, 0x1a1420, 0.9);
    scene.add(this.hemi);

    this.key = new THREE.DirectionalLight(0xffb27a, 2.1);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE);
    const cam = this.key.shadow.camera;
    cam.left = cam.bottom = -SHADOW_EXTENT;
    cam.right = cam.top = SHADOW_EXTENT;
    cam.near = 1;
    cam.far = 160;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.04;
    this.key.shadow.radius = SHADOW_BLUR;
    scene.add(this.key);
    scene.add(this.key.target);
  }

  /** Keep the shadow frustum centred on what the camera sees, snapped to texels to avoid shimmer. */
  follow(focus: THREE.Vector3): void {
    const texel = (SHADOW_EXTENT * 2) / this.key.shadow.mapSize.x;
    const fx = Math.round(focus.x / texel) * texel;
    const fz = Math.round(focus.z / texel) * texel;
    this.key.target.position.set(fx, 0, fz);
    this.key.position.set(fx + this.keyDir.x * 80, this.keyDir.y * 80, fz + this.keyDir.z * 80);
  }

  /** Apply a time-of-day look to the key light and hemisphere fill. */
  setLook(
    keyColor: THREE.Color, keyIntensity: number, hemiSky: THREE.Color, hemiGround: THREE.Color, hemiIntensity: number, dir: THREE.Vector3,
  ): void {
    this.key.color.copy(keyColor);
    this.key.intensity = keyIntensity;
    this.hemi.color.copy(hemiSky);
    this.hemi.groundColor.copy(hemiGround);
    this.hemi.intensity = hemiIntensity;
    this.keyDir.copy(dir);
  }
}
