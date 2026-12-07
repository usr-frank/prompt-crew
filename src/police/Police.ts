import * as THREE from 'three';
import { circleIntersectsAABB, clamp, pointInAABB, resolveCircleAABB, type AABB } from '../engine/collision';
import { Rng } from '../engine/random';
import type { GameContext } from '../game/context';
import { LANE_WIDTH, ROAD_HALF } from '../world/layout';
import { Cruiser, CRUISER_RADIUS } from './Cruiser';

// Dispatch tunables, indexed by Heat level (0..5).
const CRUISERS_BY_LEVEL = [0, 1, 2, 3, 4, 4] as const;
const MAX_CRUISERS = 4;
const CRUISE_BY_LEVEL = [0, 13, 14.5, 16, 17.5, 19] as const; // m/s
const FIRE_INTERVAL_BY_LEVEL = [0, 1.7, 1.35, 1.1, 0.9, 0.75] as const;
const DISPATCH_DELAY = 2.5; // seconds between cruisers arriving
const FIRST_DISPATCH_DELAY = 3;
const SPAWN_DIST = 66; // cruisers enter from the road ends
const MIN_SPAWN_FROM_PLAYER = 45;
const DESPAWN_DIST = 80; // retreating cruisers vanish past this

// Driving.
const ACCEL = 9;
const BRAKE = 26;
const TURN_RATE = 2.6; // rad/s at speed
const HOLD_DIST = 10; // cruisers park this close to the player and open fire
const LOS_STEP = 1.5;

// Shooting.
const FIRE_RANGE = 32;
const FIRE_MIN = 3;
const BOLT_SPEED = 36;
const BOLT_DAMAGE = 5;
const BOLT_RADIUS = 0.6;
const BOLT_POOL = 40;
const BOLT_LIFE = 1.2;

const RAM_COOLDOWN = 0.5;
const WRECK_TIME = 8;
const BUST_TIME = 3;
const BUST_PENALTY = 500;

const BOLT_COLOR = new THREE.Color('#ff4a3d').multiplyScalar(4);
const WRECK_DEBRIS = new THREE.Color('#1c2236');
const SPARK = new THREE.Color('#ff7a6a').multiplyScalar(2);

interface PoliceBolt {
  mesh: THREE.Mesh;
  vel: THREE.Vector3;
  life: number;
  alive: boolean;
}

interface SpawnPoint {
  x: number;
  z: number;
  heading: number;
}

const tmp = new THREE.Vector3();
const dir = new THREE.Vector3();
const push = new THREE.Vector3();
const normal = new THREE.Vector3();

/**
 * Police response keyed to Heat. Cruisers enter from the road ends, hunt the crew along the
 * street grid, ram traffic, and open fire on sight (dash through bolts to dodge them). Heat stops
 * cooling while a cruiser has eyes on you; break line of sight or wreck them to shake pursuit.
 * Getting shot down to 0 HP means getting busted: a score penalty and a reset to the safehouse.
 */
export class Police {
  readonly cruisers: Cruiser[] = [];
  /** Seconds the BUSTED banner stays up (read by the HUD). */
  bustedTimer = 0;

  private readonly bolts: PoliceBolt[] = [];
  private readonly spawnPoints: SpawnPoint[] = [];
  private readonly rng = new Rng(77);
  private dispatchTimer = FIRST_DISPATCH_DELAY;
  private wasWanted = false;

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < MAX_CRUISERS; i++) this.cruisers.push(new Cruiser(scene));

    // Inbound lane at each of the four road ends (right-hand traffic), heading to the centre.
    const off = LANE_WIDTH * 0.5;
    for (const dirSign of [1, -1]) {
      this.spawnPoints.push({ x: -dirSign * off, z: -dirSign * SPAWN_DIST, heading: dirSign === 1 ? 0 : Math.PI });
      this.spawnPoints.push({ x: -dirSign * SPAWN_DIST, z: dirSign * off, heading: dirSign === 1 ? Math.PI / 2 : -Math.PI / 2 });
    }

    const geo = new THREE.CapsuleGeometry(1, 3, 4, 8).rotateX(Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ color: BOLT_COLOR.clone(), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
    for (let i = 0; i < BOLT_POOL; i++) {
      const mesh = new THREE.Mesh(geo, mat);
      mesh.scale.set(0.07, 0.07, 0.22);
      mesh.visible = false;
      scene.add(mesh);
      this.bolts.push({ mesh, vel: new THREE.Vector3(), life: 0, alive: false });
    }
  }

  /** Cruisers currently on the street (alive or smoking). */
  get activeCount(): number {
    let n = 0;
    for (const c of this.cruisers) if (c.active && !c.wrecked) n++;
    return n;
  }

  update(dt: number, ctx: GameContext): void {
    if (this.bustedTimer > 0) this.bustedTimer -= dt;
    const level = ctx.heat.level;
    const wanted = level >= 1;

    if (wanted && !this.wasWanted) this.dispatchTimer = FIRST_DISPATCH_DELAY;
    this.wasWanted = wanted;

    if (wanted) {
      this.dispatchTimer -= dt;
      if (this.dispatchTimer <= 0 && this.activeCount < CRUISERS_BY_LEVEL[level]!) {
        if (this.dispatch(ctx)) this.dispatchTimer = DISPATCH_DELAY;
        else this.dispatchTimer = 0.5;
      }
    }

    const frozen = ctx.signals.isGridlocked; // the grid hijack stalls dispatch units too
    for (const cop of this.cruisers) {
      if (!cop.active) continue;
      if (cop.wrecked) {
        cop.wreckTimer -= dt;
        if (cop.wreckTimer <= 0) cop.deactivate();
        continue;
      }
      cop.mode = wanted ? 'respond' : 'retreat';
      if (cop.mode === 'retreat' && (Math.abs(cop.pos.x) > DESPAWN_DIST || Math.abs(cop.pos.z) > DESPAWN_DIST)) {
        cop.deactivate(); // out of sight, off the grid
        continue;
      }
      this.drive(cop, dt, ctx, frozen, level);
      cop.animate(dt, ctx.time);
    }
    this.updateBolts(dt, ctx);
  }

  /** Damage a cruiser; wrecks it (with fire and a heat bonus) at 0 HP. */
  damage(cop: Cruiser, amount: number, ctx: GameContext): boolean {
    if (!cop.active || cop.wrecked) return false;
    cop.hp -= amount;
    cop.flash = 0.06;
    if (cop.hp > 0) return false;

    cop.wreck();
    cop.wreckTimer = WRECK_TIME;
    tmp.copy(cop.pos).setY(0.8);
    ctx.fx.explosion(tmp, 1);
    ctx.fx.debris(tmp, WRECK_DEBRIS, 12, 9, 0.4);
    ctx.fx.emitter(tmp, 'fire', WRECK_TIME - 2);
    ctx.cameraRig.shake(0.5);
    ctx.heat.add(8);
    ctx.stats.cruisersWrecked++;
    ctx.stats.score += 400;
    ctx.peds.alert(cop.pos, 'blast');
    return true;
  }

  /** Area damage from explosions and shockwaves. */
  radialHit(center: THREE.Vector3, radius: number, damage: number, ignore: object | undefined, ctx: GameContext): void {
    for (const cop of this.cruisers) {
      if (!cop.active || cop.wrecked || cop === ignore) continue;
      const d = Math.hypot(cop.pos.x - center.x, cop.pos.z - center.z);
      if (d > radius + CRUISER_RADIUS) continue;
      const k = 1 - Math.min(1, d / (radius + CRUISER_RADIUS));
      this.damage(cop, damage * Math.max(0.25, k), ctx);
    }
  }

  /** The crew went down: fined, patched up and dropped back at the safehouse with the heat wiped. */
  bust(ctx: GameContext): void {
    tmp.copy(ctx.player.pos);
    ctx.fx.rings.spawn(tmp, BOLT_COLOR, 7, 0.6, 0.3);
    ctx.fx.flash(tmp, '#ff4a3d', 60, 0.4, 2);
    ctx.stats.score = Math.max(0, ctx.stats.score - BUST_PENALTY);
    ctx.heat.clear();
    ctx.player.respawn();
    ctx.cameraRig.snapTo(ctx.player.pos);
    this.bustedTimer = BUST_TIME;
    for (const b of this.bolts) {
      b.alive = false;
      b.mesh.visible = false;
    }
  }

  /** Send the next cruiser in from a road end that's well away from the player. */
  private dispatch(ctx: GameContext): boolean {
    const free = this.cruisers.find((c) => !c.active);
    if (!free) return false;
    const p = ctx.player.pos;
    const far = this.spawnPoints.filter((s) => Math.hypot(s.x - p.x, s.z - p.z) >= MIN_SPAWN_FROM_PLAYER);
    const pool = far.length > 0 ? far : this.spawnPoints;
    const sp = pool[this.rng.int(0, pool.length - 1)]!;
    for (const c of this.cruisers) {
      if (c.active && Math.hypot(c.pos.x - sp.x, c.pos.z - sp.z) < 10) return false; // entrance is busy
    }
    free.spawn(sp.x, sp.z, sp.heading);
    return true;
  }

  private drive(cop: Cruiser, dt: number, ctx: GameContext, frozen: boolean, level: number): void {
    const p = ctx.player.pos;
    const toPx = p.x - cop.pos.x;
    const toPz = p.z - cop.pos.z;
    const dist = Math.hypot(toPx, toPz);

    // --- Navigation: stay on the street grid, switching roads through the intersection. ---------
    let wx: number;
    let wz: number;
    if (cop.mode === 'retreat') {
      const alongZ = Math.abs(cop.pos.x) < ROAD_HALF - 1.2;
      const sign = alongZ ? (cop.pos.z >= 0 ? 1 : -1) : cop.pos.x >= 0 ? 1 : -1;
      // Head for the road end, drifting back to the lane centre.
      wx = alongZ ? cop.pos.x * 0.5 : sign * 90;
      wz = alongZ ? sign * 90 : cop.pos.z * 0.5;
    } else {
      // Goal: the point on the road nearest the player.
      let gx = p.x;
      let gz = p.z;
      const pOnZ = Math.abs(p.x) < ROAD_HALF - 1;
      const pOnX = Math.abs(p.z) < ROAD_HALF - 1;
      if (!pOnZ && !pOnX) {
        if (Math.abs(p.x) < Math.abs(p.z)) gx = clamp(p.x, -4.5, 4.5);
        else gz = clamp(p.z, -4.5, 4.5);
      }
      const inZ = Math.abs(cop.pos.x) < ROAD_HALF - 1.2;
      const inX = Math.abs(cop.pos.z) < ROAD_HALF - 1.2;
      const goalZ = Math.abs(gx) < ROAD_HALF - 1;
      const goalX = Math.abs(gz) < ROAD_HALF - 1;
      if ((inZ && goalZ) || (inX && goalX)) {
        wx = gx;
        wz = gz;
      } else {
        wx = 0;
        wz = 0;
      }
    }

    // --- Steering and speed. -------------------------------------------------------------------
    const desired = Math.atan2(wx - cop.pos.x, wz - cop.pos.z);
    const diff = Math.atan2(Math.sin(desired - cop.heading), Math.cos(desired - cop.heading));
    const maxTurn = TURN_RATE * Math.min(1, cop.speed / 4 + 0.3) * dt;
    cop.heading += clamp(diff, -maxTurn, maxTurn);

    let target = CRUISE_BY_LEVEL[Math.max(1, level)]! * (cop.mode === 'retreat' ? 0.7 : 1);
    target *= 1 - Math.min(0.7, Math.abs(diff) / 1.4); // slow for sharp turns
    if (cop.mode === 'respond' && dist < HOLD_DIST) target = 0; // park and shoot
    if (frozen) target = 0;
    const rate = frozen ? BRAKE * 1.6 : target < cop.speed ? BRAKE : ACCEL;
    cop.speed += clamp(target - cop.speed, -rate * dt, rate * dt);

    cop.forward.set(Math.sin(cop.heading), 0, Math.cos(cop.heading));
    cop.pos.addScaledVector(cop.forward, cop.speed * dt);
    cop.group.rotation.y = cop.heading;

    // --- Collisions. ---------------------------------------------------------------------------
    for (const b of ctx.city.colliders) this.slide(cop, b, wx, wz);
    for (const b of ctx.signals.colliders) this.slide(cop, b, wx, wz);
    cop.ramCd -= dt;
    for (const car of ctx.traffic.cars) {
      if (!circleIntersectsAABB(cop.pos.x, cop.pos.z, CRUISER_RADIUS - 0.1, car.aabb)) continue;
      if (cop.ramCd <= 0 && cop.speed > 3 && !car.wrecked) {
        cop.ramCd = RAM_COOLDOWN;
        ctx.traffic.damage(car, 22 + cop.speed * 1.5, ctx, false);
        cop.hp -= 4; // the push bar takes a beating too
        cop.flash = 0.05;
        cop.speed *= 0.55;
        ctx.fx.sparks(cop.pos, cop.forward, SPARK, 8, 8);
        ctx.cameraRig.shake(0.06);
      }
      resolveCircleAABB(cop.pos, CRUISER_RADIUS - 0.1, car.aabb);
    }
    if (cop.hp <= 0) {
      this.damage(cop, 0, ctx);
      return;
    }
    if (cop.speed > 2) {
      for (const ped of ctx.peds.list) {
        if (!ped.active || ped.state === 'stun') continue;
        const dx = ped.pos.x - cop.pos.x;
        const dz = ped.pos.z - cop.pos.z;
        if (dx * dx + dz * dz < 1.4 * 1.4) ctx.peds.stun(ped, cop.forward, 6, ctx);
      }
      for (const prop of ctx.props.props) {
        if (!prop.alive) continue;
        const dx = prop.pos.x - cop.pos.x;
        const dz = prop.pos.z - cop.pos.z;
        const r = prop.radius + 1.3;
        if (dx * dx + dz * dz < r * r) {
          push.copy(cop.forward).multiplyScalar(cop.speed * 0.45);
          ctx.props.damage(prop, cop.speed * 6 * dt, ctx, push);
        }
      }
    }

    // --- Eyes on the crew: no cooling off, and open fire. --------------------------------------
    if (cop.mode !== 'respond' || frozen) return;
    const sees = dist < FIRE_RANGE + 8 && this.clearLine(ctx, cop.pos.x, cop.pos.z, p.x, p.z);
    if (sees) ctx.heat.hold();
    cop.fireCd -= dt;
    if (sees && dist <= FIRE_RANGE && dist >= FIRE_MIN && cop.fireCd <= 0) {
      cop.fireCd = FIRE_INTERVAL_BY_LEVEL[level]! * (0.85 + Math.random() * 0.3);
      this.shoot(cop, ctx);
    }
  }

  /** Collide with a static box and slide along it instead of stopping dead. */
  private slide(cop: Cruiser, box: AABB, wx: number, wz: number): void {
    if (!resolveCircleAABB(cop.pos, CRUISER_RADIUS, box, normal)) return;
    const into = cop.forward.dot(normal);
    if (into >= 0) return;
    // Slide along the obstacle, toward whichever side the waypoint lies on (so a head-on hit
    // with a pole swings around it instead of pinning the car).
    let tx = -normal.z;
    let tz = normal.x;
    if (tx * (wx - cop.pos.x) + tz * (wz - cop.pos.z) < 0) {
      tx = -tx;
      tz = -tz;
    }
    const k = -into;
    dir.set(cop.forward.x + normal.x * k + tx * k, 0, cop.forward.z + normal.z * k + tz * k);
    cop.speed *= 0.93;
    if (dir.lengthSq() > 1e-4) cop.heading = Math.atan2(dir.x, dir.z);
  }

  private shoot(cop: Cruiser, ctx: GameContext): void {
    const bolt = this.bolts.find((b) => !b.alive);
    if (!bolt) return;
    const p = ctx.player.pos;
    // Lead the target a little; the spread keeps it dodgeable.
    tmp.set(p.x + ctx.player.vel.x * 0.25, 1.1, p.z + ctx.player.vel.z * 0.25);
    const mx = cop.pos.x + cop.forward.x * 2.1;
    const mz = cop.pos.z + cop.forward.z * 2.1;
    dir.set(tmp.x - mx, 0, tmp.z - mz).normalize();
    const jitter = (Math.random() - 0.5) * 0.16;
    dir.set(dir.x * Math.cos(jitter) - dir.z * Math.sin(jitter), 0, dir.x * Math.sin(jitter) + dir.z * Math.cos(jitter));
    bolt.alive = true;
    bolt.life = BOLT_LIFE;
    bolt.vel.copy(dir).multiplyScalar(BOLT_SPEED);
    bolt.mesh.position.set(mx, 1.1, mz);
    bolt.mesh.lookAt(mx + dir.x, 1.1, mz + dir.z);
    bolt.mesh.visible = true;
    tmp.set(mx, 1.1, mz);
    ctx.fx.sparks(tmp, dir, SPARK, 3, 5);
    ctx.fx.flash(tmp, '#ff4a3d', 6, 0.06, 1.1);
    ctx.peds.alert(tmp, 'gunshot');
  }

  private updateBolts(dt: number, ctx: GameContext): void {
    const p = ctx.player.pos;
    for (const b of this.bolts) {
      if (!b.alive) continue;
      b.life -= dt;
      const pos = b.mesh.position;
      pos.addScaledVector(b.vel, dt);
      let dead = b.life <= 0;
      if (!dead) {
        for (const box of ctx.city.colliders) {
          if (pointInAABB(pos.x, pos.z, box)) {
            dead = true;
            break;
          }
        }
      }
      if (!dead) {
        for (const box of ctx.signals.colliders) if (pointInAABB(pos.x, pos.z, box)) dead = true;
      }
      if (dead) {
        ctx.fx.sparks(pos, null, SPARK, 4, 5);
        b.alive = false;
        b.mesh.visible = false;
        continue;
      }
      const dx = p.x - pos.x;
      const dz = p.z - pos.z;
      if (dx * dx + dz * dz < BOLT_RADIUS * BOLT_RADIUS && !ctx.player.isDashing) {
        ctx.player.hurt(BOLT_DAMAGE, ctx);
        ctx.fx.sparks(pos, null, SPARK, 8, 7);
        b.alive = false;
        b.mesh.visible = false;
      }
    }
  }

  /** True when no building stands between the two points. */
  private clearLine(ctx: GameContext, ax: number, az: number, bx: number, bz: number): boolean {
    const dx = bx - ax;
    const dz = bz - az;
    const len = Math.hypot(dx, dz);
    const steps = Math.ceil(len / LOS_STEP);
    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = ax + dx * t;
      const z = az + dz * t;
      for (const box of ctx.city.colliders) if (pointInAABB(x, z, box)) return false;
    }
    return true;
  }
}
