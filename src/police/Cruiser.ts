import * as THREE from 'three';
import { createCarVisual, type CarVisual } from '../vehicles/carModel';

export const CRUISER_MAX_HP = 90;
/** Collision / hit radius (the car is 4.3 m long, 2 m wide). */
export const CRUISER_RADIUS = 1.5;

const BODY = new THREE.Color('#1a2848');
const WRECK_BODY = new THREE.Color('#16171a');
const RED = new THREE.Color('#ff1f3d');
const BLUE = new THREE.Color('#2f7bff');
const BAR_ON = 6;
const BAR_OFF = 0.25;
const STROBE_HZ = 4;

const barGeo = new THREE.BoxGeometry(0.62, 0.16, 0.34);

/**
 * One police cruiser (pooled): the shared car model repainted, with a strobing light bar and a
 * red/blue point light that washes the street. Driving and shooting live in `Police`.
 */
export class Cruiser {
  readonly group = new THREE.Group();
  readonly pos = this.group.position;
  readonly forward = new THREE.Vector3(0, 0, 1);

  active = false;
  wrecked = false;
  wreckTimer = 0;
  /** `retreat` once the heat is off: drive away and despawn. */
  mode: 'respond' | 'retreat' = 'respond';
  heading = 0;
  speed = 0;
  hp = CRUISER_MAX_HP;
  fireCd = 0;
  ramCd = 0;
  flash = 0;

  private readonly visual: CarVisual;
  private readonly redMat = new THREE.MeshBasicMaterial({ color: RED.clone() });
  private readonly blueMat = new THREE.MeshBasicMaterial({ color: BLUE.clone() });
  private readonly light: THREE.PointLight;
  private phase = Math.random() * 10;

  constructor(scene: THREE.Scene) {
    this.visual = createCarVisual();
    this.visual.body.color.copy(BODY);
    this.visual.body.metalness = 0.5;
    this.visual.body.emissive.set(0xffffff);
    this.visual.body.emissiveIntensity = 0;
    this.visual.tail.emissive.copy(RED);
    this.group.add(this.visual.root);

    const red = new THREE.Mesh(barGeo, this.redMat);
    const blue = new THREE.Mesh(barGeo, this.blueMat);
    red.position.set(0.34, 1.62, 0.1);
    blue.position.set(-0.34, 1.62, 0.1);
    this.group.add(red, blue);

    // Lives in the scene permanently (intensity 0 when idle) so shaders never recompile.
    this.light = new THREE.PointLight('#ff1f3d', 0, 20, 1.7);
    this.light.position.set(0, 3.2, 0);
    this.group.add(this.light);

    this.group.visible = false;
    scene.add(this.group);
  }

  spawn(x: number, z: number, heading: number): void {
    this.active = true;
    this.wrecked = false;
    this.mode = 'respond';
    this.hp = CRUISER_MAX_HP;
    this.speed = 9;
    this.fireCd = 1.8;
    this.ramCd = 0;
    this.flash = 0;
    this.heading = heading;
    this.pos.set(x, 0, z);
    this.group.rotation.set(0, heading, 0);
    this.forward.set(Math.sin(heading), 0, Math.cos(heading));
    this.visual.body.color.copy(BODY);
    this.visual.body.roughness = 0.35;
    for (const g of this.visual.glows) g.mat.emissiveIntensity = g.intensity;
    this.group.visible = true;
  }

  deactivate(): void {
    this.active = false;
    this.group.visible = false;
    this.light.intensity = 0;
  }

  wreck(): void {
    this.wrecked = true;
    this.speed = 0;
    this.visual.body.color.copy(WRECK_BODY);
    this.visual.body.roughness = 0.9;
    for (const g of this.visual.glows) g.mat.emissiveIntensity = 0;
    this.redMat.color.copy(RED).multiplyScalar(0);
    this.blueMat.color.copy(BLUE).multiplyScalar(0);
    this.light.intensity = 0;
    this.group.rotation.z = (Math.random() - 0.5) * 0.15;
  }

  /** Per-step visuals: hit flash and the strobing light bar. `calm` dims the bar when idle. */
  animate(dt: number, time: number): void {
    if (this.flash > 0) this.flash -= dt;
    this.visual.body.emissiveIntensity = this.flash > 0 ? 1.2 : 0;
    if (this.wrecked) return;
    // Alternate red/blue in quick double-flashes.
    const t = (time + this.phase) * STROBE_HZ;
    const redOn = Math.floor(t * 2) % 2 === 0;
    this.redMat.color.copy(RED).multiplyScalar(redOn ? BAR_ON : BAR_OFF);
    this.blueMat.color.copy(BLUE).multiplyScalar(redOn ? BAR_OFF : BAR_ON);
    this.light.color.copy(redOn ? RED : BLUE);
    this.light.intensity = 30;
  }
}
