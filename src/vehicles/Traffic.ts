import * as THREE from 'three';
import { circleIntersectsAABB, clamp, resolveCircleAABB, type AABB } from '../engine/collision';
import { Rng } from '../engine/random';
import { radialDamage } from '../combat/damage';
import type { GameContext } from '../game/context';
import {
  ARCHETYPES, DRIVING, PERSONALITIES, TRAFFIC,
  type Archetype, type ArchetypeId, type LaneKind, type PersonalityId,
} from '../sim/trafficConfig';
import { LANE_OFFSETS, LANE_WIDTH, ROAD_HALF, SIDEWALK_Y, STOP_LINE } from '../world/layout';
import { Car, type Lane } from './Car';
import { EmergencyFleet, type IncidentKind } from './Emergency';
import { Riders } from './Riders';

const AI_PERIOD = 1 / TRAFFIC.aiHz;
const SIREN_REFRESH = 0.1;
const MAX_SIRENS = 16;
const HONK_COLOR = new THREE.Color('#ffb02e').multiplyScalar(2.5);
const WRECK_DEBRIS = new THREE.Color('#2a2c31');
const DRIVER_COLORS = [new THREE.Color('#ffb02e'), new THREE.Color('#38f2ff'), new THREE.Color('#ff3dbb'), new THREE.Color('#2dff9a'), new THREE.Color('#f2f4ff')];

const tmp = new THREE.Vector3();
const push = new THREE.Vector3();
const awayDir = new THREE.Vector3();
const probeBox: AABB = { minX: 0, maxX: 0, minZ: 0, maxZ: 0 };

export interface SirenSource {
  x: number;
  z: number;
  fx: number;
  fz: number;
  car: Car | null;
}

interface Leader {
  car: Car | null;
  gap: number;
}

/**
 * Lane-following traffic with real variety: eleven vehicle classes, three driver personalities,
 * emergency yielding, lane filtering, bus stops, and panic. Heavy per-vehicle queries (obstacle
 * scan, siren cones, lane choice) run at `TRAFFIC.aiHz` with staggered offsets; the cheap
 * signal/following/propulsion maths runs every fixed step. Ambient traffic is a fixed pool that wraps
 * through the far ends of each lane (well outside the camera), so nothing allocates at runtime.
 */
export class Traffic {
  readonly cars: Car[] = [];
  readonly fleet: EmergencyFleet;
  private readonly riders: Riders;
  private readonly lanes: Lane[] = [];
  private readonly byLane = new Map<Lane, Car[]>();
  private readonly sister = new Map<Lane, Lane>();
  private readonly sirens: SirenSource[] = [];
  private sirenCount = 0;
  private sirenClock = 0;
  private readonly pendingMoves: { car: Car; to: Lane }[] = [];
  private readonly leader: Leader = { car: null, gap: Infinity };
  private hazards = false;
  /** Every pooled lane vehicle (including those sent home for the night). */
  private readonly ambient: Car[] = [];
  private readonly dormant: Car[] = [];
  /** Vehicles owned by the hijack system: being driven by the crew, or abandoned and coasting. */
  private readonly loose: Car[] = [];
  private density = 1;
  private densityClock = 0;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < MAX_SIRENS; i++) this.sirens.push({ x: 0, z: 0, fx: 0, fz: 0, car: null });
    this.riders = new Riders(scene);
    this.fleet = new EmergencyFleet(scene);

    const rng = new Rng(5);
    interface Slot { lane: Lane; s: number; arch: ArchetypeId; outer: boolean }
    const slots: Slot[] = [];
    const spacing = (TRAFFIC.laneSpan * 2) / TRAFFIC.carsPerMainLane;

    for (const axis of ['z', 'x'] as const) {
      for (const dir of [1, -1] as const) {
        const crossSign = axis === 'z' ? -dir : dir; // right-hand traffic
        const mains: Lane[] = [];
        LANE_OFFSETS.forEach((off, idx) => {
          const lane: Lane = { axis, dir, cross: crossSign * off };
          mains.push(lane);
          this.lanes.push(lane);
          for (let i = 0; i < TRAFFIC.carsPerMainLane; i++) {
            const s = -TRAFFIC.laneSpan + i * spacing + rng.range(0, spacing * 0.5);
            slots.push({ lane, s, arch: pickArchetype(rng, 'main', idx === 1), outer: idx === 1 });
          }
        });
        this.sister.set(mains[0]!, mains[1]!);
        this.sister.set(mains[1]!, mains[0]!);

        // Bike shoulder: bicycles and scooters hug the curb, out of the car lanes.
        const edge: Lane = { axis, dir, cross: crossSign * TRAFFIC.edgeLaneCross };
        this.lanes.push(edge);
        for (let i = 0; i < TRAFFIC.carsPerEdgeLane; i++) {
          const s = -TRAFFIC.laneSpan * 0.6 + rng.range(0, TRAFFIC.laneSpan * 1.2);
          slots.push({ lane: edge, s, arch: pickArchetype(rng, 'edge', false), outer: false });
        }
      }
    }

    // Every ambient class should be on the street at least once.
    for (const kind of ['main', 'edge'] as const) {
      for (const arch of Object.values(ARCHETYPES)) {
        if (arch.weight <= 0 || arch.laneKind !== kind || slots.some((s) => s.arch === arch.id)) continue;
        const swap = slots.find((s) => ARCHETYPES[s.arch].laneKind === kind && (kind === 'edge' || s.arch === 'sedan') && (!arch.outerLaneOnly || s.outer));
        if (swap) swap.arch = arch.id;
      }
    }

    let color = 0;
    for (const slot of slots) {
      const arch = ARCHETYPES[slot.arch];
      const car = new Car(slot.lane, slot.s, color++ + rng.int(0, 3), arch, pickPersonality(rng, arch));
      car.speed = arch.cruise * rng.range(0.6, 1);
      if (arch.stop && slot.s > arch.stop.s) car.stoppedPass = true;
      scene.add(car.group);
      this.cars.push(car);
      this.ambient.push(car);
      let list = this.byLane.get(slot.lane);
      if (!list) this.byLane.set(slot.lane, (list = []));
      list.push(car);
    }
    this.addStopMarkers(scene);
  }

  /** Current siren sources (vehicles with sirens lit, plus pursuit cruisers), for audio. */
  sirenSources(): readonly SirenSource[] {
    return this.sirens.slice(0, this.sirenCount);
  }

  setHazards(on: boolean): void {
    this.hazards = on;
  }

  // -------------------------------------------------------------------------------------------
  // Hijacking

  /**
   * Take a vehicle for the crew: it leaves the lane graph (or the emergency fleet) and is driven
   * freely. `ejectDriver` throws the driver out (skipped when re-entering your own abandoned ride).
   */
  hijack(car: Car, ejectDriver: boolean): void {
    const list = this.byLane.get(car.lane);
    const i = list ? list.indexOf(car) : -1;
    if (list && i >= 0) list.splice(i, 1);
    this.fleet.release(car);
    if (ejectDriver) {
      // The driver bails out on the curb side and runs.
      const side = car.lane.cross >= 0 ? 1 : -1;
      awayDir.set(car.lane.axis === 'z' ? side : 0, 0, car.lane.axis === 'x' ? side : 0);
      if (car.free || car.parked) awayDir.set(Math.cos(car.heading), 0, -Math.sin(car.heading));
      this.riders.spawn(car.pos, car.arch.twoWheel ? car.visual.riderColor : DRIVER_COLORS[Math.floor(Math.random() * DRIVER_COLORS.length)]!, awayDir.normalize());
    }
    car.free = true;
    car.driven = true;
    car.parked = false;
    car.loose = true;
    car.stopT = 0;
    car.hazard = false;
    car.setStopArm(false);
    car.filtering = false;
    car.panic = 0;
    car.scareBrake = 0;
    car.yieldT = 0;
    car.latVel = 0;
    car.siren = false;
    car.heading = Math.atan2(car.forward.x, car.forward.z);
    if (!car.parked) car.vel.copy(car.forward).multiplyScalar(car.speed);
    if (!this.loose.includes(car)) this.loose.push(car);
  }

  /** The crew left the vehicle: it coasts to a stop and sits there as an obstacle for a while. */
  abandon(car: Car): void {
    car.driven = false;
    car.parked = true;
    car.parkTimer = DRIVING.parkedTime;
    car.siren = false;
    if (car.visual.rider) car.visual.rider.visible = false;
    if (!this.loose.includes(car)) this.loose.push(car);
  }

  /** An abandoned vehicle goes back to the pool (or the fleet) once nobody is looking. */
  private reclaim(car: Car): void {
    const i = this.loose.indexOf(car);
    if (i >= 0) this.loose.splice(i, 1);
    const j = this.cars.indexOf(car);
    if (j >= 0) this.cars.splice(j, 1);
    car.group.visible = false;
    car.driven = false;
    car.parked = false;
    car.loose = false;
    car.siren = false;
    car.vel.set(0, 0, 0);
    if (this.fleet.owns(car)) return; // the fleet restores it on its next dispatch
    car.free = false;
    car.dormant = true;
    this.dormant.push(car);
  }

  private updateLoose(dt: number, ctx: GameContext): void {
    for (let n = this.loose.length - 1; n >= 0; n--) {
      const car = this.loose[n]!;
      if (car.driven) continue; // the driving controller moves it
      if (car.bumpCd > 0) car.bumpCd -= dt;
      // Coast to a stop and stay out of the buildings.
      car.vel.multiplyScalar(Math.max(0, 1 - 4 * dt));
      car.speed = car.vel.length();
      if (car.speed > 0.05) {
        car.pos.addScaledVector(car.vel, dt);
        for (const b of ctx.city.colliders) resolveCircleAABB(car.pos, car.arch.halfWid, b);
        car.syncTransform();
      }
      if (car.wrecked) {
        car.wreckTimer -= dt;
        if (car.wreckTimer <= 0) this.reclaim(car);
        continue;
      }
      car.parkTimer -= dt;
      const p = ctx.player.pos;
      if (car.parkTimer <= 0 && Math.hypot(car.pos.x - p.x, car.pos.z - p.z) > DRIVING.reclaimDist) this.reclaim(car);
    }
  }

  /** Time of day: headlight pools brighten as it gets dark. */
  setNight(k: number): void {
    for (const car of this.cars) car.setNight(k);
    for (const car of this.dormant) car.setNight(k);
  }

  /** Time of day: fraction (0..1) of the ambient pool that should be on the road. */
  setDensity(f: number): void {
    this.density = clamp(f, 0.2, 1);
  }

  /**
   * Ease the number of vehicles toward the target, one at a time and always out of sight: surplus
   * cars are sent home only once they're far from the player, extra ones enter at a lane's far end.
   */
  private adjustDensity(ctx: GameContext): void {
    const want = Math.round(this.ambient.length * this.density);
    const active = this.ambient.length - this.dormant.length;
    if (active > want) {
      const p = ctx.player.pos;
      const car = this.ambient.find(
        (c) => !c.dormant && !c.wrecked && c.stopT <= 0 && Math.hypot(c.pos.x - p.x, c.pos.z - p.z) > 62,
      );
      if (!car) return;
      const list = this.byLane.get(car.lane)!;
      const i = list.indexOf(car);
      if (i >= 0) list.splice(i, 1);
      const j = this.cars.indexOf(car);
      if (j >= 0) this.cars.splice(j, 1);
      car.dormant = true;
      car.group.visible = false;
      this.dormant.push(car);
    } else if (active < want && this.dormant.length > 0) {
      const car = this.dormant.pop()!;
      const list = this.byLane.get(car.lane)!;
      let tail = Infinity;
      for (const c of list) tail = Math.min(tail, c.s - c.arch.halfLen);
      car.restore(Math.min(-TRAFFIC.laneSpan, tail - car.arch.halfLen * 2 - TRAFFIC.minGap * 4));
      car.stoppedPass = car.arch.stop ? car.s > car.arch.stop.s : false;
      car.dormant = false;
      car.group.visible = true;
      list.push(car);
      this.cars.push(car);
    }
  }

  /** Dispatch hook: a burning wreck wants a fire truck, a downed pedestrian wants an ambulance. */
  report(kind: IncidentKind, pos: THREE.Vector3): void {
    this.fleet.report(kind, pos);
  }

  // -------------------------------------------------------------------------------------------
  // Damage

  /**
   * Damage a vehicle. Two-wheelers throw their rider on the first hit; everything else is
   * destroyed (with explosion and chain damage) at 0 HP. `credit` = the crew caused it (Heat, score).
   * Returns true if destroyed by this hit.
   */
  damage(car: Car, amount: number, ctx: GameContext, credit = true): boolean {
    if (car.wrecked) return false;
    car.hp -= amount;
    car.flash = 0.06;
    const a = car.arch;
    if (a.twoWheel) {
      if (amount > 0 || car.hp <= 0) this.eject(car, null, ctx);
      if (credit && amount > 0) {
        ctx.stats.score += 40;
        ctx.heat.add(3);
      }
      return false;
    }
    if (car.hp > 0) return false;

    car.wreck();
    car.wreckTimer = TRAFFIC.wreckTime;
    tmp.copy(car.pos).setY(0.8);
    ctx.fx.explosion(tmp, clamp(0.7 + a.mass * 0.15, 1, 1.6));
    ctx.fx.debris(tmp, WRECK_DEBRIS, 12, 9, 0.4);
    ctx.fx.emitter(tmp, 'fire', TRAFFIC.wreckTime - 2);
    ctx.cameraRig.shake(0.55);
    if (credit) {
      ctx.heat.add(a.emergency ? 20 : 14);
      ctx.stats.carsWrecked++;
      ctx.stats.score += Math.round(250 * Math.sqrt(a.mass));
    }
    radialDamage(ctx, car.pos, 6.5, 70, 14, { ignore: car, sparePolice: !credit });
    this.fleet.report('fire', car.pos);
    return true;
  }

  /** Throw a two-wheeler's rider (they sprint for the curb) and lay the bike on its side. */
  private eject(car: Car, from: THREE.Vector3 | null, _ctx: GameContext): void {
    if (car.fallen || car.wrecked) return;
    car.topple();
    car.wreckTimer = TRAFFIC.toppleTime;
    const side = car.lane.cross >= 0 ? 1 : -1;
    if (from) {
      awayDir.set(car.pos.x - from.x, 0, car.pos.z - from.z);
      if (awayDir.lengthSq() < 0.01) awayDir.set(side, 0, 0);
    } else {
      awayDir.set(car.lane.axis === 'z' ? side : 0, 0, car.lane.axis === 'x' ? side : 0);
    }
    this.riders.spawn(car.pos, car.visual.riderColor, awayDir.normalize());
  }

  // -------------------------------------------------------------------------------------------
  // Alerts (gunshots, blasts, drone pulses): called from the shared pedestrian alert hook.

  alert(pos: THREE.Vector3, kind: 'gunshot' | 'blast' | 'surge', ctx: GameContext): void {
    if (kind === 'surge') return;
    const base = TRAFFIC.alertRadius[kind];
    for (const car of this.cars) {
      const a = car.arch;
      if (car.wrecked || a.emergency || car.driven) continue;
      const r = base * a.panicSensitivity;
      const dx = car.pos.x - pos.x;
      const dz = car.pos.z - pos.z;
      if (dx * dx + dz * dz > r * r) continue;
      if (a.twoWheel) {
        // Cyclists and scooter riders bail at the first bang; bikers sometimes keep their nerve.
        if (a.id !== 'motorbike' || Math.random() < 0.35) this.eject(car, pos, ctx);
        else car.panic = PERSONALITIES.panicky.panicTime;
        continue;
      }
      switch (car.pcfg.scare) {
        case 'panic':
          car.panic = car.pcfg.panicTime * (0.8 + Math.random() * 0.4);
          break;
        case 'brake':
          car.scareBrake = 1.4;
          break;
        case 'honk':
          this.honk(car, ctx);
          break;
      }
    }
  }

  honk(car: Car, ctx: GameContext): void {
    if (car.honkCd > 0) return;
    car.honkCd = 1.8 + Math.random() * 1.4;
    // No audio yet: a quick amber ping ring in front of the bumper.
    tmp.copy(car.pos).addScaledVector(car.forward, car.arch.halfLen);
    ctx.fx.rings.spawn(tmp, HONK_COLOR, 2.4, 0.3, 0.6);
    ctx.audio.play('horn', tmp);
  }

  // -------------------------------------------------------------------------------------------
  // Simulation

  update(dt: number, ctx: GameContext): void {
    const gridlock = ctx.signals.isGridlocked;
    this.densityClock -= dt;
    if (this.densityClock <= 0) {
      this.densityClock = 1;
      this.adjustDensity(ctx);
    }
    this.sirenClock -= dt;
    if (this.sirenClock <= 0) {
      this.sirenClock = SIREN_REFRESH;
      this.refreshSirens(ctx);
    }

    this.pendingMoves.length = 0;
    for (const lane of this.lanes) {
      const list = this.byLane.get(lane)!;
      list.sort((a, b) => b.s - a.s); // leader first
      for (let i = 0; i < list.length; i++) {
        const car = list[i]!;
        if (car.wrecked) {
          this.updateWreck(car, list, dt);
          continue;
        }
        this.drive(car, list, i, dt, ctx, gridlock);
      }
    }
    for (const m of this.pendingMoves) this.moveToLane(m.car, m.to);

    this.updateLoose(dt, ctx);
    this.fleet.update(dt, ctx);
    this.riders.update(dt);
    for (const car of this.cars) {
      if (!car.free || car.loose) car.updateLights(dt, ctx.time, (this.hazards || gridlock) && !car.wrecked);
      if (!car.wrecked && car.hp < car.arch.hp * 0.4 && !car.arch.twoWheel && Math.random() < dt * 10) {
        ctx.fx.smokePuff(tmp.copy(car.pos).setY(1.2), 0.5);
      }
    }
  }

  private refreshSirens(ctx: GameContext): void {
    let n = 0;
    for (const car of this.cars) {
      if (!car.siren || car.wrecked || n >= MAX_SIRENS) continue;
      const s = this.sirens[n++]!;
      s.x = car.pos.x;
      s.z = car.pos.z;
      s.fx = car.forward.x;
      s.fz = car.forward.z;
      s.car = car;
    }
    // Pursuit cruisers run lights and sirens for as long as the crew is wanted.
    if (ctx.heat.level >= 1) {
      for (const cop of ctx.police.cruisers) {
        if (!cop.active || cop.wrecked || n >= MAX_SIRENS) continue;
        const s = this.sirens[n++]!;
        s.x = cop.pos.x;
        s.z = cop.pos.z;
        s.fx = cop.forward.x;
        s.fz = cop.forward.z;
        s.car = null;
      }
    }
    this.sirenCount = n;
  }

  private drive(car: Car, list: Car[], index: number, dt: number, ctx: GameContext, gridlock: boolean): void {
    const a = car.arch;
    const pc = car.pcfg;
    if (car.panic > 0) car.panic -= dt;
    if (car.scareBrake > 0) car.scareBrake -= dt;
    if (car.yieldT > 0) car.yieldT -= dt;
    if (car.honkCd > 0) car.honkCd -= dt;
    if (car.laneCd > 0) car.laneCd -= dt;
    if (a.patrol) car.siren = ctx.heat.level >= 1;

    // Throttled heavy AI, staggered per vehicle.
    car.aiClock -= dt;
    if (car.aiClock <= 0) {
      car.aiClock += AI_PERIOD;
      this.think(car, list, index, ctx, gridlock);
    }

    this.findLeader(car, list, index);
    const lead = this.leader;

    // --- Target speed --------------------------------------------------------------------------
    let target = a.cruise * car.speedJitter * pc.speedMul;
    if (car.panic > 0) target = a.cruise * pc.panicSpeedMul * (a.twoWheel ? 1 : 1);
    else if (a.patrol && car.siren) target *= 1.2;
    if (car.scareBrake > 0) target *= 0.35;
    if (car.yieldT > 0) target *= pc.id === 'cautious' ? 0.3 : 0.45;

    const front = car.s + a.halfLen;
    if (gridlock) {
      target = 0;
    } else {
      const distStop = -STOP_LINE - front;
      const runRed = car.panic > 0;
      const state = ctx.signals.state(car.lane.axis);
      if (state !== 'green' && distStop > -0.2 && !runRed) {
        if (car.siren) {
          if (distStop < 14) target = Math.min(target, 8); // lights and sirens: roll through, don't stop
        } else if (state === 'red' || distStop > pc.yellowCommit) {
          target = Math.min(target, stoppingSpeed(distStop, a.brake));
        }
      }
    }

    // Bus stops: pull up at the curb marker, dwell with hazards (and the stop arm), move on.
    if (a.stop && !gridlock) {
      if (car.stopT > 0) {
        target = 0;
        if (car.speed < 0.3) car.stopT -= dt;
        if (car.stopT <= 0) {
          car.stoppedPass = true;
          car.hazard = false;
          car.setStopArm(false);
        }
      } else if (!car.stoppedPass) {
        const d = a.stop.s - car.s;
        if (d > -0.5) {
          target = Math.min(target, stoppingSpeed(d - 0.2, a.brake));
          if (d < 0.8 && car.speed < 0.6) {
            car.stopT = a.stop.dwell[0] + Math.random() * (a.stop.dwell[1] - a.stop.dwell[0]);
            car.hazard = true;
            car.setStopArm(a.stop.stopArm);
          }
        }
      }
    }

    // Car following (filtering bikes slip past the queue).
    if (lead.car && !car.filtering) {
      target = Math.min(target, stoppingSpeed(lead.gap - TRAFFIC.minGap * (pc.gapMul - 1), a.brake));
    }
    target = Math.min(target, car.aiLimit);

    const decel = gridlock ? a.brake * 1.8 : a.brake;
    if (target < car.speed) car.speed = Math.max(target, car.speed - decel * dt);
    else car.speed = Math.min(target, car.speed + a.accel * dt);
    car.braking = target < car.speed + 0.5 && car.speed < a.cruise * 0.9;

    car.s += car.speed * dt;

    // Lateral motion: lane changes, pull-over, weave. Steering locks during the grid hijack.
    if (gridlock) {
      car.latVel = 0;
    } else {
      const maxLat = a.lateralRate * dt;
      const step = clamp(car.latTarget - car.lateral, -maxLat, maxLat);
      car.lateral += step;
      car.latVel = step / dt;
    }

    if (car.s > TRAFFIC.laneSpan) {
      let tail = Infinity;
      for (const c of list) if (c !== car) tail = Math.min(tail, c.s - c.arch.halfLen);
      car.s = Math.min(-TRAFFIC.laneSpan, tail - a.halfLen * 2 - TRAFFIC.minGap * 4);
      car.stoppedPass = a.stop ? car.s > a.stop.s : false;
      car.filtering = false;
      car.panic = 0;
    }
    car.syncTransform();
  }

  /** Nearest real obstacle ahead in the lane (filtering bikes and fallen two-wheelers don't count). */
  private findLeader(car: Car, list: Car[], index: number): void {
    const out = this.leader;
    out.car = null;
    out.gap = Infinity;
    const front = car.s + car.arch.halfLen;
    for (let j = index - 1; j >= 0; j--) {
      const c = list[j]!;
      if (c.filtering || (c.fallen && c.arch.twoWheel)) continue;
      out.car = c;
      out.gap = c.s - c.arch.halfLen - front;
      return;
    }
    // Wrap: the car at the very back follows the one at the very front, a lane-span ahead.
    for (let j = list.length - 1; j > index; j--) {
      const c = list[j]!;
      if (c === car || c.filtering || (c.fallen && c.arch.twoWheel)) continue;
      out.car = c;
      out.gap = c.s + TRAFFIC.laneSpan * 2 - c.arch.halfLen - front;
      return;
    }
  }

  /** Throttled (aiHz) per-vehicle decisions: obstacles, sirens, filtering, lane changes, horns, props. */
  private think(car: Car, list: Car[], index: number, ctx: GameContext, gridlock: boolean): void {
    const a = car.arch;
    const pc = car.pcfg;
    const crossSign = car.lane.cross >= 0 ? 1 : -1;
    const speedBrake = a.brake;
    this.fillProbe(car, 7);

    // --- Obstacles ahead: the crew, pedestrians, cross traffic, wrecks, cruisers. --------------
    let limit = Infinity;
    const p = ctx.player.pos;
    if (circleIntersectsAABB(p.x, p.z, 0.6, probeBox)) {
      limit = Math.min(limit, stoppingSpeed(this.distanceAhead(car, p) - a.halfLen - 1.2, speedBrake));
    }
    // Pedestrians get a wider, longer probe: people step off the curb sideways into the lane.
    this.fillProbe(car, 8, 0.9);
    for (const ped of ctx.peds.list) {
      if (!ped.active) continue;
      if (circleIntersectsAABB(ped.pos.x, ped.pos.z, 0.45, probeBox)) {
        limit = Math.min(limit, stoppingSpeed(this.distanceAhead(car, ped.pos) - a.halfLen - 1.4, speedBrake));
      }
    }
    this.fillProbe(car, 7);
    for (const cop of ctx.police.cruisers) {
      if (cop.active && !cop.wrecked && circleIntersectsAABB(cop.pos.x, cop.pos.z, 1.5, probeBox)) {
        limit = Math.min(limit, stoppingSpeed(this.distanceAhead(car, cop.pos) - a.halfLen - 2, speedBrake));
      }
    }
    for (const other of this.cars) {
      if (other === car) continue;
      if (!other.free && other.lane === car.lane) continue;
      // Yield to wrecks and to moving cross traffic / emergency units; same-direction traffic is
      // handled by car following, and two stopped cars never block each other.
      const moving = other.free ? true : other.lane.axis !== car.lane.axis && other.speed >= 0.5; // free = driven, abandoned or dispatched
      if (!other.wrecked && !moving) continue;
      if (other.fallen && other.arch.twoWheel) continue;
      const o = other.aabb;
      if (o.maxX > probeBox.minX && o.minX < probeBox.maxX && o.maxZ > probeBox.minZ && o.minZ < probeBox.maxZ) {
        limit = Math.min(limit, stoppingSpeed(this.distanceAhead(car, other.pos) - a.halfLen - other.arch.halfLen - 1, speedBrake));
      }
      // Running something down: bikes are knocked off, not driven through.
      if (!car.arch.twoWheel && other.arch.twoWheel && !other.wrecked && car.speed > 2 && rectsOverlap(car.aabb, o)) {
        this.damage(other, 25, ctx, false);
        car.speed *= 0.9;
      }
    }
    // A school bus with its stop arm out holds every same-direction lane behind it.
    for (const bus of this.cars) {
      if (bus === car || bus.stopT <= 0 || !bus.arch.stop?.stopArm) continue;
      if (bus.lane.axis !== car.lane.axis || bus.lane.dir !== car.lane.dir) continue;
      const ahead = bus.s - car.s;
      if (ahead > 0 && ahead < 32) {
        limit = Math.min(limit, stoppingSpeed(ahead - bus.arch.halfLen - a.halfLen - 1.5, speedBrake));
      }
    }
    car.aiLimit = limit;

    // --- Sirens: pull toward the curb and slow down inside a forward cone. ----------------------
    let yielding = false;
    if (!a.emergency) {
      const range = TRAFFIC.yieldRange * pc.sirenAwareness;
      for (let k = 0; k < this.sirenCount; k++) {
        const s = this.sirens[k]!;
        if (s.car === car) continue;
        const dx = car.pos.x - s.x;
        const dz = car.pos.z - s.z;
        const along = dx * s.fx + dz * s.fz;
        if (along <= 0 || along > range) continue;
        if (Math.abs(dx * s.fz - dz * s.fx) > TRAFFIC.yieldHalfWidth) continue;
        if (car.forward.x * s.fx + car.forward.z * s.fz < 0.3) continue; // oncoming traffic carries on
        yielding = true;
        break;
      }
    }
    if (yielding) car.yieldT = 1.4;

    // --- Lateral target. -----------------------------------------------------------------------
    let lat = 0;
    if (car.panic > 0) lat = Math.sin(ctx.time * 3.1 + car.phase) * TRAFFIC.panicSteer * (a.twoWheel ? 0.5 : 1);
    else if (a.id === 'scooter') lat = Math.sin(ctx.time * 1.7 + car.phase) * 0.35; // weaves along the curb
    if (car.yieldT > 0) lat += crossSign * TRAFFIC.yieldShift;

    // Motorbikes filter up the gap between two queued lanes.
    if (a.id === 'motorbike') {
      this.findLeader(car, list, index);
      const lead = this.leader;
      const queued = lead.car !== null && lead.gap < TRAFFIC.filterQueueGap && lead.car.speed < TRAFFIC.filterQueueSpeed;
      const stillNear = lead.car !== null && lead.gap < 22 && lead.car.speed < TRAFFIC.filterQueueSpeed + 3;
      car.filtering = !gridlock && (queued || (car.filtering && stillNear));
      if (car.filtering) lat = crossSign * (LANE_WIDTH - Math.abs(car.lane.cross));
    }
    // Stay on the tarmac (clipping the curb is allowed, driving through buildings is not).
    const maxOut = ROAD_HALF + 0.5 - a.halfWid - Math.abs(car.lane.cross);
    const maxIn = Math.abs(car.lane.cross) - a.halfWid - 0.15;
    car.latTarget = crossSign >= 0 ? clamp(lat, -maxIn, maxOut) : clamp(lat, -maxOut, maxIn);

    // --- Overtaking / lane weaving. ------------------------------------------------------------
    if (!gridlock && car.laneCd <= 0 && (a.id === 'sedan' || a.id === 'coupe') && car.panic <= 0 && car.yieldT <= 0 && Math.abs(car.s) > TRAFFIC.noChangeRadius) {
      this.findLeader(car, list, index);
      const lead = this.leader;
      const slower = lead.car !== null && lead.car.speed < car.speed * (a.id === 'coupe' ? 0.95 : 0.8) && lead.gap < TRAFFIC.overtakeGap;
      if (slower && (pc.overtakes || a.id === 'coupe')) {
        const to = this.sister.get(car.lane);
        if (to && this.laneClear(to, car)) {
          this.pendingMoves.push({ car, to });
          car.laneCd = TRAFFIC.overtakeCooldown;
        }
      }
    }

    // --- Horns (visual only for now). ----------------------------------------------------------
    if (!gridlock && car.honkCd <= 0) {
      this.findLeader(car, list, index);
      const lead = this.leader;
      const blocked = lead.car !== null && lead.gap < 3 && car.speed < 0.8 && ctx.signals.state(car.lane.axis) === 'green';
      const tailgating = lead.car !== null && lead.gap < 4 && car.speed > 3;
      const rate = car.panic > 0 ? 2 : blocked || (tailgating && pc.id === 'aggressive') ? pc.hornRate : 0;
      if (rate > 0 && Math.random() < rate * AI_PERIOD) this.honk(car, ctx);
    }

    // --- Shove props out of the way (cones go flying). -----------------------------------------
    if (car.speed > 1) {
      for (const prop of ctx.props.props) {
        if (!prop.alive) continue;
        const dx = prop.pos.x - car.pos.x;
        const dz = prop.pos.z - car.pos.z;
        const r = prop.radius + a.halfWid + 0.6;
        if (dx * dx + dz * dz > r * r + a.halfLen * a.halfLen) continue;
        if (circleIntersectsAABB(prop.pos.x, prop.pos.z, prop.radius, car.aabb)) {
          push.copy(car.forward).multiplyScalar(car.speed * 0.9);
          ctx.props.damage(prop, car.speed * 6 * AI_PERIOD * a.mass, ctx, push.multiplyScalar(0.5));
        }
      }
    }
  }

  private laneClear(lane: Lane, car: Car): boolean {
    const list = this.byLane.get(lane)!;
    for (const c of list) {
      if (c === car || c.wrecked) {
        if (c !== car && c.wrecked && Math.abs(c.s - car.s) < 14) return false;
        continue;
      }
      const behind = 8 + Math.max(0, c.speed - car.speed) * 1.4;
      if (c.s > car.s - car.arch.halfLen - c.arch.halfLen - behind && c.s < car.s + car.arch.halfLen + c.arch.halfLen + 18) return false;
    }
    return true;
  }

  private moveToLane(car: Car, to: Lane): void {
    const from = this.byLane.get(car.lane)!;
    const i = from.indexOf(car);
    if (i >= 0) from.splice(i, 1);
    this.byLane.get(to)!.push(car);
    car.lateral += car.lane.cross - to.cross; // keep the car where it is, then steer into the new lane
    car.lane = to;
    car.latTarget = 0;
  }

  private updateWreck(car: Car, list: Car[], dt: number): void {
    car.wreckTimer -= dt;
    if (car.wreckTimer > 0) return;
    let tail = Infinity;
    for (const c of list) if (c !== car) tail = Math.min(tail, c.s - c.arch.halfLen);
    car.restore(Math.min(-TRAFFIC.laneSpan, tail - car.arch.halfLen * 2 - TRAFFIC.minGap * 4));
    car.stoppedPass = car.arch.stop ? car.s > car.arch.stop.s : false;
  }

  /** Box covering `len` meters ahead of the vehicle's front bumper (slightly narrower than it). */
  private fillProbe(car: Car, len: number, extraWidth = 0): void {
    const f = car.forward;
    const cx = car.pos.x + f.x * (car.arch.halfLen + len / 2);
    const cz = car.pos.z + f.z * (car.arch.halfLen + len / 2);
    const w = Math.max(0.3, car.arch.halfWid * 0.8) + extraWidth;
    const hx = Math.abs(f.x) > 0.5 ? len / 2 : w;
    const hz = Math.abs(f.z) > 0.5 ? len / 2 : w;
    probeBox.minX = cx - hx;
    probeBox.maxX = cx + hx;
    probeBox.minZ = cz - hz;
    probeBox.maxZ = cz + hz;
  }

  private distanceAhead(car: Car, p: THREE.Vector3): number {
    return (p.x - car.pos.x) * car.forward.x + (p.z - car.pos.z) * car.forward.z;
  }

  // -------------------------------------------------------------------------------------------
  // World dressing: bus shelters + bays, school-bus stop signs.

  private addStopMarkers(scene: THREE.Scene): void {
    const bay = new THREE.MeshBasicMaterial({ color: '#ffb02e', transparent: true, opacity: 0.85 });
    const schoolBay = new THREE.MeshBasicMaterial({ color: '#ff2b45', transparent: true, opacity: 0.85 });
    const frame = new THREE.MeshStandardMaterial({ color: '#2a2e38', roughness: 0.5, metalness: 0.6 });
    const glass = new THREE.MeshStandardMaterial({ color: '#12202e', roughness: 0.2, metalness: 0.7, emissive: '#38f2ff', emissiveIntensity: 0.9, transparent: true, opacity: 0.8 });
    const sign = new THREE.MeshBasicMaterial({ color: new THREE.Color('#ff2b45').multiplyScalar(2.5) });
    const octagon = new THREE.CylinderGeometry(0.4, 0.4, 0.05, 8);

    for (const axis of ['z', 'x'] as const) {
      for (const dir of [1, -1] as const) {
        const crossSign = axis === 'z' ? -dir : dir;
        for (const id of ['bus', 'schoolbus'] as const) {
          const stop = ARCHETYPES[id].stop!;
          const along = dir * stop.s;
          const place = (c: number, a: number): [number, number] => (axis === 'z' ? [c, a] : [a, c]);

          // Painted bay along the curb edge of the outer lane.
          const [bx, bz] = place(crossSign * (ROAD_HALF - 0.3), along);
          const strip = new THREE.Mesh(new THREE.BoxGeometry(axis === 'z' ? 0.22 : 12, 0.02, axis === 'z' ? 12 : 0.22), id === 'bus' ? bay : schoolBay);
          strip.position.set(bx, 0.03, bz);
          scene.add(strip);

          const curb = crossSign * (ROAD_HALF + 1.5);
          if (id === 'bus') {
            // Shelter: roof, back glass, two posts.
            const [sx, sz] = place(curb + crossSign * 0.5, along);
            const long = (w: number, h: number, l: number) => (axis === 'z' ? new THREE.BoxGeometry(w, h, l) : new THREE.BoxGeometry(l, h, w));
            const roof = new THREE.Mesh(long(1.8, 0.1, 3.6), frame);
            roof.position.set(sx, SIDEWALK_Y + 2.4, sz);
            const back = new THREE.Mesh(long(0.06, 1.8, 3.4), glass);
            const [gx, gz] = place(curb + crossSign * 1.3, along);
            back.position.set(gx, SIDEWALK_Y + 1.3, gz);
            roof.castShadow = true;
            scene.add(roof, back);
            for (const k of [-1.6, 1.6]) {
              const [px, pz] = place(curb + crossSign * 1.2, along + k);
              const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 2.4, 0.1), frame);
              post.position.set(px, SIDEWALK_Y + 1.2, pz);
              scene.add(post);
            }
          } else {
            // Stop sign on a pole.
            const [px, pz] = place(curb, along + 2);
            const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 2.6, 6), frame);
            pole.position.set(px, SIDEWALK_Y + 1.3, pz);
            const disk = new THREE.Mesh(octagon, sign);
            disk.rotation.z = Math.PI / 2;
            disk.rotation.y = axis === 'z' ? 0 : Math.PI / 2;
            disk.position.set(px, SIDEWALK_Y + 2.5, pz);
            scene.add(pole, disk);
          }
        }
      }
    }
  }
}

/** Max speed from which we can still stop within `dist` meters. */
function stoppingSpeed(dist: number, brake: number): number {
  return dist <= 0 ? 0 : Math.sqrt(2 * brake * 0.55 * dist);
}

function rectsOverlap(a: AABB, b: AABB): boolean {
  return a.maxX > b.minX && a.minX < b.maxX && a.maxZ > b.minZ && a.minZ < b.maxZ;
}

function pickArchetype(rng: Rng, kind: LaneKind, outer: boolean): ArchetypeId {
  const pool: Archetype[] = Object.values(ARCHETYPES).filter(
    (a) => a.weight > 0 && a.laneKind === kind && (!a.outerLaneOnly || outer),
  );
  let total = 0;
  for (const a of pool) total += a.weight;
  let r = rng.range(0, total);
  for (const a of pool) {
    r -= a.weight;
    if (r <= 0) return a.id;
  }
  return pool[0]!.id;
}

function pickPersonality(rng: Rng, arch: Archetype): PersonalityId {
  const ids = Object.keys(PERSONALITIES) as PersonalityId[];
  const w = (id: PersonalityId) => arch.personalityWeights?.[id] ?? PERSONALITIES[id].weight;
  let total = 0;
  for (const id of ids) total += w(id);
  let r = rng.range(0, total);
  for (const id of ids) {
    r -= w(id);
    if (r <= 0) return id;
  }
  return 'cautious';
}
