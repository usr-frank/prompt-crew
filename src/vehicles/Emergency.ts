import * as THREE from 'three';
import { circleIntersectsAABB, clamp, resolveCircleAABB } from '../engine/collision';
import type { GameContext } from '../game/context';
import { ARCHETYPES, EMERGENCY, type ArchetypeId } from '../sim/trafficConfig';
import { LANE_WIDTH } from '../world/layout';
import { nearestRoadPoint, roadExitWaypoint, roadWaypoint } from '../world/roadNav';
import { Car, type Lane } from './Car';
import { slideOffBox } from './steer';

export type IncidentKind = 'fire' | 'medical';
type UnitState = 'idle' | 'respond' | 'onscene' | 'leave';

const UNIT_ARCH: Record<IncidentKind, ArchetypeId> = { fire: 'firetruck', medical: 'ambulance' };
const TURN_RATE = 2.2;

interface Unit {
  kind: IncidentKind;
  car: Car;
  state: UnitState;
  incident: THREE.Vector3;
  /** Dispatch countdown (>0 while a call is waiting to roll). */
  dispatchIn: number;
  pending: boolean;
  cooldown: number;
  dwell: number;
  ramCd: number;
  /** Seconds spent (almost) stationary while it should be driving. */
  stuckT: number;
  /** Progress check: where the unit was a second ago. */
  checkX: number;
  checkZ: number;
  checkT: number;
}

interface SpawnPoint {
  x: number;
  z: number;
  heading: number;
}

const wp = { x: 0, z: 0 };
const goal = { x: 0, z: 0 };
const push = new THREE.Vector3();
const SPARK = new THREE.Color('#ffd28a').multiplyScalar(2);

/**
 * Off-screen emergency dispatch. A wrecked vehicle sends a fire truck, a downed pedestrian
 * sends an ambulance. Each unit drives in from a road end with sirens lit, parks at the scene,
 * waits, then leaves. They are ordinary entries in `traffic.cars` while out, so shots, blasts and
 * rams treat them like any vehicle (the fire truck's mass makes it the best ram in the city).
 * They never attack: hurting one is just a crime.
 */
export class EmergencyFleet {
  private readonly units: Unit[] = [];
  private readonly spawnPoints: SpawnPoint[] = [];

  constructor(scene: THREE.Scene) {
    const dummy: Lane = { axis: 'z', dir: 1, cross: 0 };
    for (const kind of ['fire', 'medical'] as const) {
      const car = new Car(dummy, 0, 0, ARCHETYPES[UNIT_ARCH[kind]], 'cautious');
      car.free = true;
      car.group.visible = false;
      scene.add(car.group);
      this.units.push({
        kind, car, state: 'idle', incident: new THREE.Vector3(), dispatchIn: 0, pending: false, cooldown: 0, dwell: 0, ramCd: 0, stuckT: 0, checkX: 0, checkZ: 0, checkT: 0,
      });
    }
    const off = LANE_WIDTH * 0.5;
    const d = EMERGENCY.spawnDist;
    for (const dirSign of [1, -1]) {
      this.spawnPoints.push({ x: -dirSign * off, z: -dirSign * d, heading: dirSign === 1 ? 0 : Math.PI });
      this.spawnPoints.push({ x: -dirSign * d, z: dirSign * off, heading: dirSign === 1 ? Math.PI / 2 : -Math.PI / 2 });
    }
  }

  /** True if `car` is one of the dispatch units. */
  owns(car: Car): boolean {
    return this.units.some((u) => u.car === car);
  }

  /** The crew took a unit's vehicle: stand the unit down (it stays on the street as a normal vehicle). */
  release(car: Car): void {
    const u = this.units.find((x) => x.car === car);
    if (!u) return;
    u.state = 'idle';
    u.pending = false;
    u.cooldown = EMERGENCY.cooldown * 2;
  }

  /** Dispatch hook: queue a response if the right unit is free and off cooldown. */
  report(kind: IncidentKind, pos: THREE.Vector3): void {
    const u = this.units.find((x) => x.kind === kind)!;
    if (u.state !== 'idle' || u.pending || u.cooldown > 0 || u.car.loose || u.car.group.visible) return;
    u.pending = true;
    u.dispatchIn = EMERGENCY.dispatchDelay;
    u.incident.copy(pos);
  }

  /** Units currently on the road with their lights on (siren sources for civilian yielding). */
  get active(): Car[] {
    return this.units.filter((u) => u.state !== 'idle' && !u.car.wrecked).map((u) => u.car);
  }

  update(dt: number, ctx: GameContext): void {
    const frozen = ctx.signals.isGridlocked;
    for (const u of this.units) {
      if (u.cooldown > 0) u.cooldown -= dt;
      if (u.state === 'idle') {
        if (u.pending) {
          u.dispatchIn -= dt;
          if (u.dispatchIn <= 0) this.launch(u, ctx);
        }
        continue;
      }
      const car = u.car;
      if (car.wrecked) {
        car.wreckTimer -= dt;
        car.updateLights(dt, ctx.time, false);
        if (car.wreckTimer <= 0) this.retire(u, ctx, 30);
        continue;
      }
      this.drive(u, dt, ctx, frozen);
      car.updateLights(dt, ctx.time, false);
    }
  }

  private launch(u: Unit, ctx: GameContext): void {
    u.pending = false;
    const p = ctx.player.pos;
    const far = this.spawnPoints.filter((s) => Math.hypot(s.x - p.x, s.z - p.z) >= EMERGENCY.minSpawnFromPlayer);
    const pool = far.length > 0 ? far : this.spawnPoints;
    const sp = pool[Math.floor(Math.random() * pool.length)]!;
    const car = u.car;
    car.free = true;
    car.wrecked = false;
    car.restore(0);
    car.free = true;
    car.pos.set(sp.x, 0, sp.z);
    car.heading = sp.heading;
    car.speed = 9;
    car.siren = true;
    car.syncTransform();
    car.group.visible = true;
    ctx.traffic.cars.push(car);
    u.state = 'respond';
    u.ramCd = 0;
    u.stuckT = 0;
    u.checkX = sp.x;
    u.checkZ = sp.z;
    u.checkT = 0;
  }

  private retire(u: Unit, ctx: GameContext, cooldown: number): void {
    const i = ctx.traffic.cars.indexOf(u.car);
    if (i >= 0) ctx.traffic.cars.splice(i, 1);
    u.car.group.visible = false;
    u.car.siren = false;
    u.state = 'idle';
    u.cooldown = cooldown;
  }

  /** Speed cap from what's in the way: pedestrians stop the unit, other vehicles slow it to a creep. */
  private obstacleLimit(car: Car, ctx: GameContext): number {
    const a = car.arch;
    const reach = a.halfLen + 9;
    let limit = Infinity;
    for (const ped of ctx.peds.list) {
      if (!ped.active) continue;
      const dx = ped.pos.x - car.pos.x;
      const dz = ped.pos.z - car.pos.z;
      const along = dx * car.forward.x + dz * car.forward.z;
      if (along < 0 || along > reach) continue;
      if (Math.abs(dx * car.forward.z - dz * car.forward.x) > a.halfWid + 0.9) continue;
      limit = Math.min(limit, Math.sqrt(2 * a.brake * 0.55 * Math.max(0, along - a.halfLen - 1.2)));
    }
    for (const other of ctx.traffic.cars) {
      if (other === car || other.wrecked && other.fallen) continue;
      const dx = other.pos.x - car.pos.x;
      const dz = other.pos.z - car.pos.z;
      const along = dx * car.forward.x + dz * car.forward.z;
      if (along < 0 || along > reach + other.arch.halfLen) continue;
      if (Math.abs(dx * car.forward.z - dz * car.forward.x) > a.halfWid + other.arch.halfWid) continue;
      // Civilians are pulling over for the siren: edge through at a crawl rather than ramming.
      limit = Math.min(limit, Math.max(2.5, Math.sqrt(2 * a.brake * 0.55 * Math.max(0, along - a.halfLen - other.arch.halfLen - 1))));
    }
    return limit;
  }

  private drive(u: Unit, dt: number, ctx: GameContext, frozen: boolean): void {
    const car = u.car;
    const a = car.arch;
    const dist = Math.hypot(u.incident.x - car.pos.x, u.incident.z - car.pos.z);

    if (u.state === 'leave') {
      roadExitWaypoint(car.pos.x, car.pos.z, wp);
      if (Math.abs(car.pos.x) > EMERGENCY.despawnDist || Math.abs(car.pos.z) > EMERGENCY.despawnDist) {
        this.retire(u, ctx, EMERGENCY.cooldown);
        return;
      }
    } else {
      roadWaypoint(car.pos.x, car.pos.z, nearestRoadPoint(u.incident.x, u.incident.z, goal), wp);
    }

    const desired = Math.atan2(wp.x - car.pos.x, wp.z - car.pos.z);
    const diff = Math.atan2(Math.sin(desired - car.heading), Math.cos(desired - car.heading));
    const maxTurn = TURN_RATE * Math.min(1, car.speed / 4 + 0.3) * dt;
    car.heading += clamp(diff, -maxTurn, maxTurn);

    let target = a.cruise * (u.state === 'leave' ? 0.75 : EMERGENCY.cruiseBoost);
    target *= 1 - Math.min(0.7, Math.abs(diff) / 1.4);
    const hold = EMERGENCY.holdDist[u.kind === 'fire' ? 'firetruck' : 'ambulance'];
    if (u.state === 'respond' && dist < hold) {
      u.state = 'onscene';
      u.dwell = EMERGENCY.dwell[u.kind === 'fire' ? 'firetruck' : 'ambulance'];
    }
    if (u.state === 'onscene') {
      target = 0;
      if (car.speed < 0.5) u.dwell -= dt;
      if (u.dwell <= 0) u.state = 'leave';
    }
    if (u.state !== 'onscene') target = Math.min(target, this.obstacleLimit(car, ctx));
    if (frozen) target = 0;
    const rate = frozen ? a.brake * 1.6 : target < car.speed ? a.brake : a.accel;
    car.speed += clamp(target - car.speed, -rate * dt, rate * dt);

    car.forward.set(Math.sin(car.heading), 0, Math.cos(car.heading));
    car.pos.addScaledVector(car.forward, car.speed * dt);

    // Collisions: buildings and poles (slide), traffic (ram with momentum), people, props.
    const radius = a.halfWid + 0.3;
    for (const b of ctx.city.colliders) slideOffBox(car, radius, b, wp.x, wp.z);
    for (const b of ctx.signals.colliders) slideOffBox(car, radius, b, wp.x, wp.z);
    u.ramCd -= dt;
    for (const other of ctx.traffic.cars) {
      if (other === car) continue;
      if (!circleIntersectsAABB(car.pos.x, car.pos.z, radius, other.aabb)) continue;
      if (u.ramCd <= 0 && car.speed > 3 && !other.wrecked) {
        u.ramCd = 0.5;
        ctx.traffic.damage(other, 12 + car.speed * a.mass * 1.2, ctx, false);
        car.hp -= other.arch.mass * 3;
        car.flash = 0.05;
        car.speed *= a.mass / (a.mass + other.arch.mass * 0.6);
        ctx.fx.sparks(car.pos, car.forward, SPARK, 8, 8);
        ctx.audio.play('crash', car.pos, car.speed);
        ctx.cameraRig.shake(0.05 + a.mass * 0.02);
      }
      resolveCircleAABB(car.pos, radius, other.aabb);
    }
    if (car.hp <= 0) {
      ctx.traffic.damage(car, 0, ctx);
      return;
    }
    if (car.speed > 3.2) {
      for (const ped of ctx.peds.list) {
        if (!ped.active || ped.state === 'stun') continue;
        const dx = ped.pos.x - car.pos.x;
        const dz = ped.pos.z - car.pos.z;
        const r = a.halfWid + 0.6;
        if (dx * dx + dz * dz < r * r) ctx.peds.stun(ped, car.forward, 6, ctx);
      }
      for (const prop of ctx.props.props) {
        if (!prop.alive) continue;
        const dx = prop.pos.x - car.pos.x;
        const dz = prop.pos.z - car.pos.z;
        const r = prop.radius + a.halfWid + 0.2;
        if (dx * dx + dz * dz < r * r) {
          push.copy(car.forward).multiplyScalar(car.speed * 0.45);
          ctx.props.damage(prop, car.speed * 6 * dt, ctx, push);
        }
      }
    }
    car.syncTransform();

    // Wedged in a pile-up or against a wall: give up, vanish off-screen and roll again.
    u.checkT += dt;
    if (u.checkT >= 1) {
      const moved = Math.hypot(car.pos.x - u.checkX, car.pos.z - u.checkZ);
      if (u.state !== 'onscene' && !frozen && moved < 0.8) u.stuckT += u.checkT;
      else u.stuckT = 0;
      u.checkX = car.pos.x;
      u.checkZ = car.pos.z;
      u.checkT = 0;
    }
    if (u.stuckT > EMERGENCY.stuckTime) {
      const redo = u.state === 'respond';
      this.retire(u, ctx, redo ? 0 : EMERGENCY.cooldown);
      if (redo) {
        u.pending = true;
        u.dispatchIn = 1.5;
      }
    }
  }
}
