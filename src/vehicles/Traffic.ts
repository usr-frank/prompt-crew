import * as THREE from 'three';
import { circleIntersectsAABB, resolveCircleAABB } from '../engine/collision';
import { Rng } from '../engine/random';
import { radialDamage } from '../combat/damage';
import type { GameContext } from '../game/context';
import { LANE_OFFSETS, STOP_LINE } from '../world/layout';
import { Car, CAR_HALF_LEN, type Lane } from './Car';

const CRUISE = 11; // m/s
const ACCEL = 7;
const BRAKE = 22;
const HARD_BRAKE = 40;
const MIN_GAP = 1.6;
const LANE_SPAN = 100; // cars wrap from +LANE_SPAN back to -LANE_SPAN
const CARS_PER_LANE = 3;
const WRECK_TIME = 9;

const tmp = new THREE.Vector3();
const WRECK_DEBRIS = new THREE.Color('#2a2c31');
const push = new THREE.Vector3();

/**
 * Lane-following traffic: signal-aware stopping, car-following, braking for the player
 * and obstacles, gridlock freeze, and car destruction with chain-reaction explosions.
 */
export class Traffic {
  readonly cars: Car[] = [];
  private readonly lanes: Lane[] = [];
  private readonly byLane = new Map<Lane, Car[]>();
  private hazards = false;

  constructor(scene: THREE.Scene) {
    const rng = new Rng(5);
    let color = 0;
    for (const axis of ['z', 'x'] as const) {
      for (const dir of [1, -1] as const) {
        const crossSign = axis === 'z' ? -dir : dir; // right-hand traffic
        for (const off of LANE_OFFSETS) {
          const lane: Lane = { axis, dir, cross: crossSign * off };
          this.lanes.push(lane);
          const list: Car[] = [];
          const spacing = (LANE_SPAN * 2) / CARS_PER_LANE;
          for (let i = 0; i < CARS_PER_LANE; i++) {
            const s = -LANE_SPAN + i * spacing + rng.range(0, spacing * 0.5);
            const car = new Car(lane, s, color++ + rng.int(0, 3));
            car.speed = CRUISE * rng.range(0.6, 1);
            scene.add(car.group);
            list.push(car);
            this.cars.push(car);
          }
          this.byLane.set(lane, list);
        }
      }
    }
  }

  setHazards(on: boolean): void {
    this.hazards = on;
  }

  /** Damage a car; destroys it (with explosion) at 0 HP. Returns true if destroyed by this hit. */
  damage(car: Car, amount: number, ctx: GameContext, credit = true): boolean {
    if (car.wrecked) return false;
    car.hp -= amount;
    car.flash = 0.06;
    if (car.hp > 0) return false;

    car.wreck();
    car.wreckTimer = WRECK_TIME;
    tmp.copy(car.pos).setY(0.8);
    ctx.fx.explosion(tmp, 1);
    ctx.fx.debris(tmp, WRECK_DEBRIS, 12, 9, 0.4);
    ctx.fx.emitter(tmp, 'fire', WRECK_TIME - 2);
    ctx.cameraRig.shake(0.55);
    if (credit) {
      ctx.heat.add(14);
      ctx.stats.carsWrecked++;
      ctx.stats.score += 250;
    }
    radialDamage(ctx, car.pos, 6.5, 70, 14, { ignore: car, sparePolice: !credit });
    return true;
  }

  update(dt: number, ctx: GameContext): void {
    const gridlock = ctx.signals.isGridlocked;
    for (const lane of this.lanes) {
      const list = this.byLane.get(lane)!;
      list.sort((a, b) => b.s - a.s); // leader first
      for (let i = 0; i < list.length; i++) {
        const car = list[i]!;
        if (car.wrecked) {
          this.updateWreck(car, list, dt);
          continue;
        }
        const leader = i === 0 ? list[list.length - 1]! : list[i - 1]!;
        const leaderS = i === 0 ? leader.s + LANE_SPAN * 2 : leader.s;
        this.drive(car, leader === car ? Infinity : leaderS - CAR_HALF_LEN, dt, ctx, gridlock);
      }
    }
    for (const car of this.cars) {
      car.updateLights(dt, ctx.time, (this.hazards || gridlock) && !car.wrecked);
      if (!car.wrecked && car.hp < 40 && Math.random() < dt * 10) ctx.fx.smokePuff(tmp.copy(car.pos).setY(1.2), 0.5);
    }
  }

  private drive(car: Car, leaderTail: number, dt: number, ctx: GameContext, gridlock: boolean): void {
    const front = car.s + CAR_HALF_LEN;
    let target = CRUISE;

    if (gridlock) {
      target = 0;
    } else {
      const state = ctx.signals.state(car.lane.axis);
      const distStop = -STOP_LINE - front;
      if (state !== 'green' && distStop > -0.2) {
        // On amber, only stop if there's room to do it comfortably.
        if (state === 'red' || distStop > 5) target = Math.min(target, stoppingSpeed(distStop));
      }
    }

    // Car following.
    target = Math.min(target, stoppingSpeed(leaderTail - front - MIN_GAP));

    // Obstacles in a probe box ahead: player, cross traffic, wrecks.
    const probe = this.probeAhead(car, 7);
    const p = ctx.player.pos;
    if (circleIntersectsAABB(p.x, p.z, 0.6, probe)) target = Math.min(target, stoppingSpeed(this.distanceAhead(car, p) - CAR_HALF_LEN - 1.2));
    // Yield to pedestrians (standing, crossing or knocked down) in the path.
    for (const ped of ctx.peds.list) {
      if (!ped.active) continue;
      if (circleIntersectsAABB(ped.pos.x, ped.pos.z, 0.45, probe)) {
        target = Math.min(target, stoppingSpeed(this.distanceAhead(car, ped.pos) - CAR_HALF_LEN - 1.2));
      }
    }
    // Police cruisers barrel through traffic: stay out of their way.
    for (const cop of ctx.police.cruisers) {
      if (cop.active && !cop.wrecked && circleIntersectsAABB(cop.pos.x, cop.pos.z, 1.5, probe)) {
        target = Math.min(target, stoppingSpeed(this.distanceAhead(car, cop.pos) - CAR_HALF_LEN - 2));
      }
    }
    for (const other of this.cars) {
      if (other === car || other.lane === car.lane) continue;
      // Yield to wrecks and to moving cross traffic only: two stopped cars never block each other.
      if (!other.wrecked && (other.lane.axis === car.lane.axis || other.speed < 0.5)) continue;
      const o = other.aabb;
      if (o.maxX > probe.minX && o.minX < probe.maxX && o.maxZ > probe.minZ && o.minZ < probe.maxZ) {
        target = Math.min(target, stoppingSpeed(this.distanceAhead(car, other.pos) - CAR_HALF_LEN - 1.4 - 1.5));
      }
    }

    const decel = gridlock ? HARD_BRAKE : BRAKE;
    if (target < car.speed) car.speed = Math.max(target, car.speed - decel * dt);
    else car.speed = Math.min(target, car.speed + ACCEL * dt);
    car.braking = target < car.speed + 0.5 && car.speed < CRUISE - 0.5;

    car.s += car.speed * dt;
    if (car.s > LANE_SPAN) {
      const list = this.byLane.get(car.lane)!;
      const tail = Math.min(...list.filter((c) => c !== car).map((c) => c.s));
      car.s = Math.min(-LANE_SPAN, tail - CAR_HALF_LEN * 2 - MIN_GAP * 3);
    }
    car.syncTransform();

    // Shove props out of the way (cones go flying).
    if (car.speed > 1) {
      for (const prop of ctx.props.props) {
        if (!prop.alive) continue;
        tmp.copy(prop.pos);
        if (resolveCircleAABB(prop.pos, prop.radius, car.aabb)) {
          push.copy(car.forward).multiplyScalar(car.speed * 0.9);
          push.x += (prop.pos.x - tmp.x) * 20;
          push.z += (prop.pos.z - tmp.z) * 20;
          ctx.props.damage(prop, car.speed * 6 * dt, ctx, push.multiplyScalar(0.5));
        }
      }
    }
  }

  private updateWreck(car: Car, list: Car[], dt: number): void {
    car.wreckTimer -= dt;
    if (car.wreckTimer > 0) return;
    const tail = Math.min(...list.filter((c) => c !== car).map((c) => c.s));
    car.restore(Math.min(-LANE_SPAN, tail - CAR_HALF_LEN * 2 - MIN_GAP * 3));
  }

  /** Box covering `len` meters ahead of the car's front bumper (slightly narrower than the car). */
  private probeAhead(car: Car, len: number) {
    const f = car.forward;
    const cx = car.pos.x + f.x * (CAR_HALF_LEN + len / 2);
    const cz = car.pos.z + f.z * (CAR_HALF_LEN + len / 2);
    const hx = f.x !== 0 ? len / 2 : 0.8;
    const hz = f.z !== 0 ? len / 2 : 0.8;
    return { minX: cx - hx, maxX: cx + hx, minZ: cz - hz, maxZ: cz + hz };
  }

  private distanceAhead(car: Car, p: THREE.Vector3): number {
    return (p.x - car.pos.x) * car.forward.x + (p.z - car.pos.z) * car.forward.z;
  }
}

/** Max speed from which we can still stop within `dist` meters. */
function stoppingSpeed(dist: number): number {
  return dist <= 0 ? 0 : Math.sqrt(2 * BRAKE * 0.55 * dist);
}
