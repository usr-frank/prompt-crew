import * as THREE from 'three';
import { clamp, pointInAABB, resolveCircleAABB } from '../engine/collision';
import type { GameContext } from '../game/context';
import { CRUISER_RADIUS } from '../police/Cruiser';
import { DRIVE, DRIVING } from '../sim/trafficConfig';
import { SIDEWALK_Y, WORLD_HALF, isOnSidewalk } from '../world/layout';
import type { Car } from './Car';

const SPARK = new THREE.Color('#ffd28a').multiplyScalar(2);

const fwd = new THREE.Vector3();
const right = new THREE.Vector3();
const circle = new THREE.Vector3();
const moved = new THREE.Vector3();
const normal = new THREE.Vector3();
const otherVel = new THREE.Vector3();
const push = new THREE.Vector3();

/**
 * Hijack + drive. Press E (or F) next to a vehicle to throw the driver out and take the wheel;
 * press it again to bail out. Handling is an arcade model per class (`DRIVE` in the traffic config):
 * W/S throttle and brake/reverse, A/D steer, Space handbrake (drift), Q siren or horn. The vehicle
 * is a free (off-lane) member of `traffic.cars`, so cars brake for it, shots and blasts hit it, and
 * the police shoot at it. The crew stays invisible and shares its position while driving.
 */
export class Driving {
  /** The vehicle currently being driven. */
  car: Car | null = null;
  /** Nearest vehicle that could be hijacked right now (drives the HUD prompt). */
  target: Car | null = null;

  get active(): boolean {
    return this.car !== null;
  }

  update(dt: number, ctx: GameContext): void {
    const input = ctx.input;
    const car = this.car;
    if (!car) {
      this.target = ctx.player.hp > 0 ? this.findTarget(ctx) : null;
      if (this.target && input.wasPressed('KeyE', 'KeyF')) this.enter(this.target, ctx);
      return;
    }
    this.target = null;
    if (car.wrecked || car.fallen) {
      this.exit(ctx, true);
      return;
    }
    if (input.wasPressed('KeyE', 'KeyF')) {
      this.exit(ctx, false);
      return;
    }
    if (input.wasPressed('KeyQ')) this.hornOrSiren(car, ctx);
    this.drive(car, dt, ctx);
    if (car.wrecked || car.fallen) this.exit(ctx, true);
  }

  // -------------------------------------------------------------------------------------------
  // Getting in and out

  private findTarget(ctx: GameContext): Car | null {
    const p = ctx.player.pos;
    let best: Car | null = null;
    let bestD = DRIVING.hijackRange * DRIVING.hijackRange;
    for (const c of ctx.traffic.cars) {
      if (c.wrecked || c.fallen || c.driven) continue;
      const a = c.aabb;
      const dx = Math.max(a.minX - p.x, 0, p.x - a.maxX);
      const dz = Math.max(a.minZ - p.z, 0, p.z - a.maxZ);
      const d = dx * dx + dz * dz;
      if (d < bestD) {
        bestD = d;
        best = c;
      }
    }
    return best;
  }

  private enter(car: Car, ctx: GameContext): void {
    const reclaiming = car.parked; // climbing back into your own abandoned ride: no driver to throw out
    ctx.traffic.hijack(car, !reclaiming);
    this.car = car;
    ctx.player.setVisible(false);
    ctx.player.pos.copy(car.pos);
    ctx.player.vel.set(0, 0, 0);
    ctx.audio.play('hijack', car.pos);
    if (reclaiming) return;

    const emergency = car.arch.emergency === true;
    ctx.heat.add(emergency ? DRIVING.hijackHeatEmergency : DRIVING.hijackHeat);
    ctx.stats.score += DRIVING.hijackScore;
    ctx.peds.alert(car.pos, 'gunshot'); // screaming bystanders and spooked drivers
    ctx.cameraRig.shake(0.12);
    ctx.fx.rings.spawn(car.pos, SPARK, 4, 0.35, 0.3);
  }

  /** Bail out (or get thrown out when the ride is wrecked / the rider is knocked off). */
  private exit(ctx: GameContext, forced: boolean): void {
    const car = this.car;
    if (!car) return;
    const hw = car.arch.halfWid;
    const hl = car.arch.halfLen;
    fwd.set(Math.sin(car.heading), 0, Math.cos(car.heading));
    right.set(Math.cos(car.heading), 0, -Math.sin(car.heading));
    const spots: [THREE.Vector3, number][] = [[right, hw + 0.9], [right, -(hw + 0.9)], [fwd, hl + 1.1], [fwd, -(hl + 1.1)]];
    let placed = false;
    for (const [dir, dist] of spots) {
      const x = car.pos.x + dir.x * dist;
      const z = car.pos.z + dir.z * dist;
      if (Math.abs(x) > WORLD_HALF || Math.abs(z) > WORLD_HALF) continue;
      if (ctx.city.colliders.some((b) => pointInAABB(x, z, b, 0.6))) continue;
      ctx.player.pos.set(x, isOnSidewalk(x, z) ? SIDEWALK_Y : 0, z);
      placed = true;
      break;
    }
    if (!placed) ctx.player.pos.set(car.pos.x, 0, car.pos.z);
    // Keep some momentum but never fling the crew.
    ctx.player.vel.copy(car.vel).multiplyScalar(0.4).clampLength(0, 8);
    ctx.player.setVisible(true);
    this.car = null;
    ctx.traffic.abandon(car);
    ctx.cameraRig.shake(forced ? 0.3 : 0.08);
    if (forced) ctx.player.hurt(DRIVING.ejectDamage, ctx);
  }

  // -------------------------------------------------------------------------------------------
  // Handling

  private drive(car: Car, dt: number, ctx: GameContext): void {
    const input = ctx.input;
    const spec = DRIVE[car.arch.id];
    const throttle = (input.isDown('KeyW', 'ArrowUp') ? 1 : 0) - (input.isDown('KeyS', 'ArrowDown') ? 1 : 0);
    const steer = (input.isDown('KeyD', 'ArrowRight') ? 1 : 0) - (input.isDown('KeyA', 'ArrowLeft') ? 1 : 0);
    const handbrake = input.isDown('Space');

    // Split the velocity into forward / sideways components in the current frame.
    fwd.set(Math.sin(car.heading), 0, Math.cos(car.heading));
    right.set(Math.cos(car.heading), 0, -Math.sin(car.heading));
    let vF = car.vel.dot(fwd);

    if (throttle > 0) {
      if (vF < -0.5) vF += spec.brake * dt;
      else vF += spec.accel * dt * Math.max(0, 1 - vF / spec.top);
    } else if (throttle < 0) {
      if (vF > 0.5) vF -= spec.brake * dt;
      else vF -= spec.accel * 0.7 * dt * Math.max(0, 1 - -vF / spec.reverse);
    } else {
      vF -= Math.sign(vF) * Math.min(Math.abs(vF), DRIVING.rollingDrag * dt);
    }
    if (handbrake) vF -= Math.sign(vF) * Math.min(Math.abs(vF), spec.brake * 0.7 * dt);
    vF = clamp(vF, -spec.reverse, spec.top);

    // World velocity before steering, so turning at speed produces natural slip.
    const vL = car.vel.dot(right);
    car.vel.copy(fwd).multiplyScalar(vF).addScaledVector(right, vL);

    // Steering: strong at moderate speed, tighter at the limit, inverted in reverse.
    const sf = clamp(Math.abs(vF) / 5, 0, 1) * (vF >= 0 ? 1 : -1);
    car.heading += (steer * spec.steerRate * sf) / (1 + Math.abs(vF) / (spec.top * 0.9)) * dt;

    // Re-split in the new frame and kill sideways slip according to grip.
    fwd.set(Math.sin(car.heading), 0, Math.cos(car.heading));
    right.set(Math.cos(car.heading), 0, -Math.sin(car.heading));
    const nF = car.vel.dot(fwd);
    const nL = car.vel.dot(right) * Math.exp(-(handbrake ? DRIVING.handbrakeGrip : spec.grip) * dt);
    car.vel.copy(fwd).multiplyScalar(nF).addScaledVector(right, nL);
    car.pos.addScaledVector(car.vel, dt);
    car.forward.copy(fwd);

    if (car.bumpCd > 0) car.bumpCd -= dt;
    this.collide(car, dt, ctx);

    car.speed = car.vel.dot(fwd);
    car.braking = (throttle < 0 && car.speed > 1) || handbrake;
    car.syncTransform();
    ctx.player.pos.copy(car.pos);
    ctx.player.vel.copy(car.vel);
    car.updateLights(dt, ctx.time, false);
  }

  // -------------------------------------------------------------------------------------------
  // Collisions

  /** Hull circles spaced along the vehicle's length (long vehicles use several). */
  private hullCircle(car: Car, k: number, count: number): number {
    const r = car.arch.halfWid * 0.95;
    const span = Math.max(0, car.arch.halfLen - r);
    return count === 1 ? 0 : -span + (2 * span * k) / (count - 1);
  }

  private collide(car: Car, dt: number, ctx: GameContext): void {
    const r = car.arch.halfWid * 0.95;
    const count = Math.max(1, Math.ceil(car.arch.halfLen / (r * 1.1)));
    const speed = car.vel.length();

    for (let k = 0; k < count; k++) {
      const off = this.hullCircle(car, k, count);
      circle.copy(car.pos).addScaledVector(fwd, off);

      // Buildings and poles: slide along them, lose speed, take damage on hard hits.
      for (const list of [ctx.city.colliders, ctx.signals.colliders]) {
        for (const box of list) {
          moved.copy(circle);
          if (!resolveCircleAABB(moved, r, box, normal)) continue;
          moved.sub(circle);
          car.pos.add(moved);
          circle.add(moved);
          const into = -car.vel.dot(normal);
          if (into > 0) {
            car.vel.addScaledVector(normal, into * 1.25);
            this.crash(car, into, ctx);
          }
        }
      }

      // Pedestrians: knocked down, never killed, and it draws heat.
      if (speed > 3) {
        for (const ped of ctx.peds.list) {
          if (!ped.active || ped.state === 'stun') continue;
          const dx = ped.pos.x - circle.x;
          const dz = ped.pos.z - circle.z;
          if (dx * dx + dz * dz > (r + 0.4) * (r + 0.4)) continue;
          if (ctx.peds.stun(ped, car.vel, 7 + speed * 0.2, ctx)) {
            ctx.heat.add(3);
            ctx.stats.score += 25;
            ctx.peds.alert(ped.pos, 'gunshot', false);
          }
        }
      }

      // Props get shoved aside.
      if (speed > 2) {
        for (const prop of ctx.props.props) {
          if (!prop.alive) continue;
          const dx = prop.pos.x - circle.x;
          const dz = prop.pos.z - circle.z;
          const rr = prop.radius + r;
          if (dx * dx + dz * dz > rr * rr) continue;
          push.copy(car.vel).multiplyScalar(0.5);
          ctx.props.damage(prop, speed * 6 * dt * car.arch.mass, ctx, push);
        }
      }

      // Police cruisers.
      for (const cop of ctx.police.cruisers) {
        if (!cop.active || cop.wrecked) continue;
        const dx = cop.pos.x - circle.x;
        const dz = cop.pos.z - circle.z;
        const rr = r + CRUISER_RADIUS;
        if (dx * dx + dz * dz > rr * rr) continue;
        const d = Math.max(0.01, Math.hypot(dx, dz));
        normal.set(-dx / d, 0, -dz / d); // points from the cruiser toward us
        car.pos.addScaledVector(normal, rr - d);
        if (cop.ramCd <= 0) {
          cop.ramCd = 0.5;
          otherVel.copy(cop.forward).multiplyScalar(cop.speed);
          const rel = otherVel.sub(car.vel).length();
          ctx.police.damage(cop, rel * car.arch.mass * 1.6, ctx);
          this.hurtVehicle(car, rel * 1.1, ctx);
          cop.speed *= 0.5;
          car.vel.multiplyScalar(0.8);
          ctx.fx.sparks(car.pos, normal, SPARK, 8, 8);
          ctx.cameraRig.shake(0.12);
        }
      }
    }

    // Other vehicles: trade damage by closing speed and mass.
    for (const other of ctx.traffic.cars) {
      if (other === car || other.driven) continue;
      const a = car.aabb;
      const b = other.aabb;
      if (!(a.maxX > b.minX && a.minX < b.maxX && a.maxZ > b.minZ && a.minZ < b.maxZ)) continue;
      const ox = Math.min(a.maxX - b.minX, b.maxX - a.minX);
      const oz = Math.min(a.maxZ - b.minZ, b.maxZ - a.minZ);
      if (ox < oz) car.pos.x += (car.pos.x < other.pos.x ? -1 : 1) * ox * 0.5;
      else car.pos.z += (car.pos.z < other.pos.z ? -1 : 1) * oz * 0.5;
      if (other.bumpCd > 0) continue;
      other.bumpCd = DRIVING.bumpCooldown;
      if (other.free) otherVel.copy(other.vel);
      else otherVel.copy(other.forward).multiplyScalar(other.speed);
      const rel = otherVel.sub(car.vel).length();
      if (rel < 2) continue;
      if (!other.wrecked) {
        ctx.traffic.damage(other, rel * car.arch.mass * 1.6, ctx, true);
        ctx.heat.add(2);
        if (other.free) other.vel.addScaledVector(car.vel, 0.4 * car.arch.mass / (car.arch.mass + other.arch.mass));
        else other.speed *= 0.4;
      }
      this.hurtVehicle(car, (rel * other.arch.mass * 0.7) / Math.sqrt(car.arch.mass), ctx);
      car.vel.multiplyScalar(car.arch.mass / (car.arch.mass + other.arch.mass * 0.6));
      ctx.fx.sparks(car.pos, null, SPARK, 8, 8);
      ctx.audio.play('crash', car.pos, rel);
      ctx.cameraRig.shake(Math.min(0.35, 0.05 + rel * 0.015));
    }

    // The edge of the map is a wall.
    if (Math.abs(car.pos.x) > WORLD_HALF) {
      this.crash(car, Math.abs(car.vel.x), ctx);
      car.pos.x = clamp(car.pos.x, -WORLD_HALF, WORLD_HALF);
      car.vel.x = 0;
    }
    if (Math.abs(car.pos.z) > WORLD_HALF) {
      this.crash(car, Math.abs(car.vel.z), ctx);
      car.pos.z = clamp(car.pos.z, -WORLD_HALF, WORLD_HALF);
      car.vel.z = 0;
    }
  }

  /** A wall hit: damage scaled by speed over the threshold, softened by mass. */
  private crash(car: Car, impact: number, ctx: GameContext): void {
    if (car.bumpCd > 0 || impact < 2) return;
    car.bumpCd = DRIVING.bumpCooldown;
    ctx.cameraRig.shake(Math.min(0.4, impact * 0.02));
    ctx.fx.sparks(car.pos, null, SPARK, 6, 7);
    ctx.audio.play('crash', car.pos, impact);
    if (car.arch.twoWheel) {
      if (impact > DRIVING.throwSpeed) ctx.traffic.damage(car, 1, ctx, false); // thrown off
      return;
    }
    if (impact > DRIVING.crashSpeed) this.hurtVehicle(car, ((impact - DRIVING.crashSpeed) * DRIVING.crashDamage) / Math.sqrt(car.arch.mass), ctx);
  }

  private hurtVehicle(car: Car, amount: number, ctx: GameContext): void {
    if (car.arch.twoWheel) {
      if (amount > 6) ctx.traffic.damage(car, 1, ctx, false);
      return;
    }
    ctx.traffic.damage(car, amount, ctx, false);
  }

  /** Q: toggle the siren on lit vehicles, otherwise lean on the horn. */
  private hornOrSiren(car: Car, ctx: GameContext): void {
    if (car.visual.bars) car.siren = !car.siren;
    else ctx.traffic.honk(car, ctx);
  }
}
