import * as THREE from 'three';
import type { AABB } from '../engine/collision';
import { PERSONALITIES, type Archetype, type PersonalityId } from '../sim/trafficConfig';
import type { Axis } from '../world/Signals';
import { buildVehicle, strobeBars, type VehicleVisual } from './vehicleModels';

export interface Lane {
  axis: Axis;
  dir: 1 | -1;
  /** Lane centre offset across the road. */
  cross: number;
}

/** Baseline sedan footprint (kept for code that wants a typical car size). */
export const CAR_HALF_LEN = 2.15;
export const CAR_HALF_WID = 1.0;

// Shared resources across all vehicles.
const TAIL_RED = new THREE.Color('#ff2b45');
const TAIL_AMBER = new THREE.Color('#ffb02e');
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
 * Any road vehicle: mesh + kinematic state. Lane vehicles ride a lane graph slot: `s` is the
 * distance travelled along the lane in its travel direction (0 = intersection centre) and
 * `lateral` an offset from the lane centre. `free` vehicles (emergency dispatch) are placed by
 * their owner instead.
 */
export class Car {
  readonly group = new THREE.Group();
  readonly visual: VehicleVisual;
  readonly pcfg: (typeof PERSONALITIES)[PersonalityId];
  private readonly beamMat: THREE.MeshBasicMaterial | null;
  private readonly baseColor: THREE.Color;
  readonly aabb: AABB = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };
  readonly pos = new THREE.Vector3();
  readonly forward = new THREE.Vector3();

  lane: Lane;
  /** Driven by the emergency fleet rather than a lane. */
  free = false;
  /** Off the road (quiet hours): out of the lane lists and hidden. */
  dormant = false;
  /** Hijacked: the crew is at the wheel. */
  driven = false;
  /** Abandoned after a hijack: coasts to a stop and sits as an obstacle for a while. */
  parked = false;
  parkTimer = 0;
  /** True while owned by the hijack system (driven or parked), as opposed to the emergency fleet. */
  loose = false;
  /** Velocity for free-driven vehicles (m/s). */
  readonly vel = new THREE.Vector3();
  bumpCd = 0;
  /** Night level 0..1: headlight pools fade in as it gets dark. */
  private night = 0.8;
  heading = 0;
  s: number;
  speed = 0;
  hp: number;
  wrecked = false;
  /** A two-wheeler that was knocked over (rider thrown) rather than blown up. */
  fallen = false;
  wreckTimer = 0;
  braking = false;
  flash = 0;

  // Lateral control.
  lateral = 0;
  latTarget = 0;
  latVel = 0;

  // Behaviour state.
  siren = false;
  panic = 0;
  scareBrake = 0;
  yieldT = 0;
  honkCd = 0;
  stopT = 0;
  stoppedPass = false;
  filtering = false;
  laneCd = 0;
  /** Hazard blinkers on (bus-stop dwell). */
  hazard = false;
  /** Speed cap from the throttled obstacle scan (Infinity = clear road). */
  aiLimit = Infinity;
  aiClock: number;
  readonly phase = Math.random() * Math.PI * 2;
  readonly speedJitter: number;

  constructor(
    lane: Lane, s: number, colorIndex: number, readonly arch: Archetype, readonly personality: PersonalityId,
  ) {
    this.lane = lane;
    this.s = s;
    this.hp = arch.hp;
    this.pcfg = PERSONALITIES[personality];
    this.aiClock = Math.random() * 0.04; // stagger the throttled AI across vehicles
    this.speedJitter = 0.92 + Math.random() * 0.16;

    this.visual = buildVehicle(arch, colorIndex);
    this.baseColor = this.visual.body.color.clone();
    this.visual.tail?.emissive.copy(TAIL_RED);
    this.group.add(this.visual.root);

    if (this.visual.headlights) {
      this.beamMat = new THREE.MeshBasicMaterial({
        map: headlightTexture(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, opacity: 0.1 + 0.45 * this.night,
      });
      const beam = new THREE.Mesh(beamGeo, this.beamMat);
      beam.position.set(0, 0.04, arch.halfLen + 3.4);
      this.group.add(beam);
    } else {
      this.beamMat = null;
    }

    this.heading = Math.atan2(lane.axis === 'x' ? lane.dir : 0, lane.axis === 'z' ? lane.dir : 0);
    this.syncTransform();
  }

  /** Re-derive world position, heading and hit box from the lane/lateral state (or `heading` when free). */
  syncTransform(): void {
    if (!this.free) {
      const { axis, dir, cross } = this.lane;
      const c = cross + this.lateral;
      if (axis === 'z') this.pos.set(c, 0, dir * this.s);
      else this.pos.set(dir * this.s, 0, c);
      this.heading = Math.atan2(axis === 'x' ? dir : 0, axis === 'z' ? dir : 0);
    }
    this.forward.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    // Steering yaw while moving sideways (lane change, pull-over, weave).
    let yaw = this.heading;
    if (!this.free && Math.abs(this.latVel) > 0.01) {
      const lat = this.lane.axis === 'z' ? [this.latVel, 0] : [0, this.latVel];
      const turn = -(this.forward.x * lat[1]! - this.forward.z * lat[0]!);
      yaw += Math.atan2(turn, Math.max(3, this.speed)) * 0.9;
    }
    this.group.rotation.y = yaw;
    this.group.position.set(this.pos.x, this.fallen ? -0.12 : 0, this.pos.z);
    const hx = Math.abs(this.forward.x) * this.arch.halfLen + Math.abs(this.forward.z) * this.arch.halfWid;
    const hz = Math.abs(this.forward.z) * this.arch.halfLen + Math.abs(this.forward.x) * this.arch.halfWid;
    this.aabb.minX = this.pos.x - hx;
    this.aabb.maxX = this.pos.x + hx;
    this.aabb.minZ = this.pos.z - hz;
    this.aabb.maxZ = this.pos.z + hz;
  }

  /** Update lights: brake glow, hazard blink, sirens, hit flash. */
  updateLights(dt: number, time: number, hazards: boolean): void {
    if (this.flash > 0) this.flash -= dt;
    this.visual.body.emissiveIntensity = this.flash > 0 ? 1.2 : 0;
    if (this.wrecked) return;
    const blink = (hazards || this.hazard) && Math.sin(time * 10) > 0;
    const tail = this.visual.tail;
    if (tail) {
      tail.emissive.copy(blink ? TAIL_AMBER : TAIL_RED);
      tail.emissiveIntensity = blink || this.braking ? 6 : 2;
    }
    // Sirens keep pulsing through gridlock: they're driven by `siren`, not by movement.
    if (this.visual.bars) strobeBars(this.visual.bars, time + this.phase, this.siren);
  }

  /** Headlight pools on the asphalt fade in at night. */
  setNight(k: number): void {
    this.night = k;
    if (this.beamMat && !this.wrecked) this.beamMat.opacity = 0.1 + 0.45 * k;
  }

  setStopArm(out: boolean): void {
    if (this.visual.stopArm) this.visual.stopArm.visible = out;
  }

  wreck(): void {
    this.wrecked = true;
    this.speed = 0;
    this.siren = false;
    this.visual.body.color.set('#16171a');
    this.visual.body.roughness = 0.9;
    this.visual.body.metalness = 0.2;
    for (const g of this.visual.glows) g.mat.emissiveIntensity = 0; // lights out
    if (this.visual.bars) strobeBars(this.visual.bars, 0, false);
    if (this.beamMat) this.beamMat.opacity = 0;
    if (this.visual.rider) this.visual.rider.visible = false;
    this.group.rotation.z = (Math.random() - 0.5) * 0.15;
    if (this.arch.twoWheel) this.group.rotation.z = (Math.random() < 0.5 ? 1 : -1) * 1.45;
  }

  /** Two-wheeler goes over: rider thrown, bike lies on its side (no explosion). */
  topple(): void {
    this.wrecked = true;
    this.fallen = true;
    this.speed = 0;
    this.latVel = 0;
    if (this.visual.rider) this.visual.rider.visible = false;
    this.group.rotation.z = (Math.random() < 0.5 ? 1 : -1) * 1.45;
  }

  restore(s: number): void {
    this.wrecked = false;
    this.fallen = false;
    this.driven = false;
    this.parked = false;
    this.loose = false;
    this.vel.set(0, 0, 0);
    this.hp = this.arch.hp;
    this.s = s;
    this.speed = Math.min(8, this.arch.cruise * 0.6);
    this.lateral = 0;
    this.latTarget = 0;
    this.latVel = 0;
    this.panic = 0;
    this.scareBrake = 0;
    this.yieldT = 0;
    this.stopT = 0;
    this.stoppedPass = false;
    this.filtering = false;
    this.visual.body.color.copy(this.baseColor);
    this.visual.body.roughness = 0.35;
    this.visual.body.metalness = 0.6;
    for (const g of this.visual.glows) g.mat.emissiveIntensity = g.intensity;
    if (this.beamMat) this.beamMat.opacity = 0.1 + 0.45 * this.night;
    if (this.visual.rider) this.visual.rider.visible = true;
    this.group.rotation.z = 0;
    this.group.position.y = 0;
    this.syncTransform();
  }
}
