import * as THREE from 'three';
import { clamp, damp, resolveCircleAABB, resolveCircleCircle } from '../engine/collision';
import type { GameContext } from '../game/context';
import { SIDEWALK_Y, WORLD_HALF, isOnSidewalk } from '../world/layout';

// Movement tunables.
const MAX_SPEED = 9.5;
const ACCEL_SHARPNESS = 13;
const STOP_SHARPNESS = 16;
const RADIUS = 0.5;
const DASH_SPEED = 30;
const DASH_TIME = 0.16;
const DASH_CHARGES = 2;
const DASH_RECHARGE = 1.1;
const TURN_SHARPNESS = 22;

// Health tunables (police fire hurts; busted at 0).
export const PLAYER_MAX_HP = 100;
const REGEN_DELAY = 5; // seconds without damage before health returns
const REGEN_PER_SEC = 7;
const SPAWN = { x: -9.5, z: 9.5 };

// Weapon tunables.
const FIRE_INTERVAL = 0.13;
const OVERCHARGE_INTERVAL = 0.05;
const GUN_HEIGHT = 1.15;

const BOLT_COLOR = new THREE.Color('#38f2ff').multiplyScalar(4);
const OVER_COLOR = new THREE.Color('#ff3dbb').multiplyScalar(5);
const RETICLE_COLOR = new THREE.Color('#38f2ff').multiplyScalar(2.5);

const aimPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -GUN_HEIGHT);
const raycaster = new THREE.Raycaster();
const hitPoint = new THREE.Vector3();
const wish = new THREE.Vector3();
const muzzle = new THREE.Vector3();
const spread = new THREE.Vector3();

/**
 * The player: a crew member in a hoodie with a glowing visor and a smart pistol.
 * Velocity-based movement (accel + friction) on the fixed step, dash with charges,
 * mouse aiming on a ground-parallel plane, held-to-fire.
 */
export class Player {
  readonly group = new THREE.Group();
  readonly pos: THREE.Vector3;
  readonly vel = new THREE.Vector3();
  /** Normalized aim direction on the ground plane. */
  readonly aimDir = new THREE.Vector3(0, 0, -1);
  readonly aimPoint = new THREE.Vector3();

  dashCharges = DASH_CHARGES;
  dashRecharge = 0;
  overcharged = false;
  hp = PLAYER_MAX_HP;
  /** Seconds of red-edge feedback left after taking a hit. */
  hurtFlash = 0;
  /** Seconds of damage immunity (after respawn). */
  invuln = 0;
  private regenWait = 0;

  private dashTimer = 0;
  private readonly dashDir = new THREE.Vector3();
  private fireCooldown = 0;
  private yaw = 0;
  private bob = 0;
  private readonly body = new THREE.Group();
  private readonly visorMat: THREE.MeshBasicMaterial;
  private readonly reticle: THREE.Mesh;
  private readonly laser: THREE.Mesh;
  private readonly glow: THREE.PointLight;

  constructor(scene: THREE.Scene) {
    this.pos = this.group.position;
    const hoodie = new THREE.MeshStandardMaterial({ color: '#2a2f3d', roughness: 0.75 });
    const pants = new THREE.MeshStandardMaterial({ color: '#161920', roughness: 0.8 });
    const skin = new THREE.MeshStandardMaterial({ color: '#c99a7a', roughness: 0.6 });
    const accent = new THREE.MeshStandardMaterial({ color: '#ff3dbb', roughness: 0.4, emissive: '#ff3dbb', emissiveIntensity: 0.6 });
    const gunMat = new THREE.MeshStandardMaterial({ color: '#0f1115', roughness: 0.3, metalness: 0.8 });
    this.visorMat = new THREE.MeshBasicMaterial({ color: BOLT_COLOR.clone() });

    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.7, 0.34), pants);
    legs.position.y = 0.35;
    const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.5, 4, 12), hoodie);
    torso.position.y = 1.08;
    torso.scale.set(1.15, 1, 0.8);
    const hood = new THREE.Mesh(new THREE.SphereGeometry(0.3, 16, 12), hoodie);
    hood.position.set(0, 1.72, -0.04);
    const face = new THREE.Mesh(new THREE.SphereGeometry(0.22, 16, 12), skin);
    face.position.set(0, 1.7, 0.08);
    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.08, 0.12), this.visorMat);
    visor.position.set(0, 1.74, 0.22);
    const pack = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.55, 0.22), accent);
    pack.position.set(0, 1.1, -0.36);
    const gun = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.16, 0.6), gunMat);
    gun.position.set(0.32, GUN_HEIGHT, 0.45);
    this.body.add(legs, torso, hood, face, visor, pack, gun);
    this.body.traverse((o) => {
      o.castShadow = true;
      o.receiveShadow = true;
    });
    this.group.add(this.body);

    // Personal glow: subtle rim light, flares on overcharge.
    this.glow = new THREE.PointLight('#38f2ff', 4, 6, 2);
    this.glow.position.y = 2;
    this.group.add(this.glow);
    scene.add(this.group);

    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.52, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: RETICLE_COLOR, transparent: true, opacity: 0.9, depthWrite: false }),
    );
    scene.add(this.reticle);

    this.laser = new THREE.Mesh(
      new THREE.BoxGeometry(0.03, 0.03, 1).translate(0, 0, 0.5),
      new THREE.MeshBasicMaterial({ color: RETICLE_COLOR, transparent: true, opacity: 0.25, blending: THREE.AdditiveBlending, depthWrite: false }),
    );
    scene.add(this.laser);

    this.pos.set(SPAWN.x, SIDEWALK_Y, SPAWN.z); // spawn on the south-west corner, clear of traffic
  }

  get isDashing(): boolean {
    return this.dashTimer > 0;
  }

  knock(impulse: THREE.Vector3): void {
    this.vel.add(impulse);
  }

  /** Show or hide the crew (hidden while driving a vehicle). */
  setVisible(v: boolean): void {
    this.group.visible = v;
    this.laser.visible = v;
  }

  /** Take damage. Dashing is an i-frame dodge; the vehicle absorbs hits while driving. Reaching 0 HP means getting busted. */
  hurt(amount: number, ctx: GameContext): void {
    if (ctx.driving.active || this.isDashing || this.invuln > 0 || this.hp <= 0) return;
    this.hp -= amount;
    this.hurtFlash = 0.4;
    this.regenWait = REGEN_DELAY;
    ctx.cameraRig.shake(0.14);
    if (this.hp <= 0) ctx.police.bust(ctx);
  }

  /** Back on the street after getting busted. */
  respawn(): void {
    this.pos.set(SPAWN.x, SIDEWALK_Y, SPAWN.z);
    this.vel.set(0, 0, 0);
    this.hp = PLAYER_MAX_HP;
    this.invuln = 2.5;
    this.dashCharges = DASH_CHARGES;
  }

  step(dt: number, ctx: GameContext, camera: THREE.Camera): void {
    const input = ctx.input;

    if (this.hurtFlash > 0) this.hurtFlash -= dt;
    if (this.invuln > 0) this.invuln -= dt;
    if (this.regenWait > 0) this.regenWait -= dt;
    else if (this.hp < PLAYER_MAX_HP) this.hp = Math.min(PLAYER_MAX_HP, this.hp + REGEN_PER_SEC * dt);

    // --- Aim -----------------------------------------------------------------------------------
    if (input.hasPointer) {
      raycaster.setFromCamera(input.pointer, camera);
      if (raycaster.ray.intersectPlane(aimPlane, hitPoint)) {
        this.aimPoint.copy(hitPoint);
        const dx = hitPoint.x - this.pos.x;
        const dz = hitPoint.z - this.pos.z;
        const len = Math.hypot(dx, dz);
        if (len > 0.3) this.aimDir.set(dx / len, 0, dz / len);
      }
    }

    if (!ctx.driving.active) this.onFoot(dt, ctx);

    // --- Firing --------------------------------------------------------------------------------
    this.fireCooldown -= dt;
    if (input.firing && this.fireCooldown <= 0) {
      this.fireCooldown = this.overcharged ? OVERCHARGE_INTERVAL : FIRE_INTERVAL;
      this.shoot(ctx);
    }
  }

  /** On-foot movement: WASD run, dash with charges, collisions and the sidewalk step-up. */
  private onFoot(dt: number, ctx: GameContext): void {
    const input = ctx.input;

    // --- Movement ------------------------------------------------------------------------------
    wish.set(
      (input.isDown('KeyD', 'ArrowRight') ? 1 : 0) - (input.isDown('KeyA', 'ArrowLeft') ? 1 : 0),
      0,
      (input.isDown('KeyS', 'ArrowDown') ? 1 : 0) - (input.isDown('KeyW', 'ArrowUp') ? 1 : 0),
    );
    if (wish.lengthSq() > 0) wish.normalize();
    if (!input.hasPointer && wish.lengthSq() > 0) {
      this.aimDir.copy(wish);
      this.aimPoint.copy(this.pos).addScaledVector(wish, 8);
    }

    if (input.wasPressed('ShiftLeft', 'ShiftRight', 'Space') && this.dashCharges > 0 && this.dashTimer <= 0) {
      this.dashCharges--;
      this.dashTimer = DASH_TIME;
      this.dashDir.copy(wish.lengthSq() > 0 ? wish : this.aimDir);
      ctx.fx.rings.spawn(this.pos, RETICLE_COLOR, 2.2, 0.3, this.pos.y + 0.1);
      ctx.audio.play('dash');
      ctx.cameraRig.shake(0.08);
    }
    if (this.dashCharges < DASH_CHARGES) {
      this.dashRecharge += dt;
      if (this.dashRecharge >= DASH_RECHARGE) {
        this.dashRecharge = 0;
        this.dashCharges++;
      }
    }

    if (this.dashTimer > 0) {
      this.dashTimer -= dt;
      this.vel.copy(this.dashDir).multiplyScalar(DASH_SPEED);
      if (Math.random() < 0.7) {
        ctx.fx.glow.emit({
          x: this.pos.x, y: this.pos.y + 1 + Math.random() * 0.6, z: this.pos.z,
          vx: 0, vy: 0.5, vz: 0, life: 0.25, size: 0.22, color: this.overcharged ? OVER_COLOR : BOLT_COLOR, floor: -10,
        });
      }
      if (this.dashTimer <= 0) this.vel.multiplyScalar(MAX_SPEED / DASH_SPEED);
    } else {
      // Exponential approach to the wished velocity: snappy starts/stops, no ice-skating on turns,
      // and knockback impulses bleed off naturally.
      const k = damp(wish.lengthSq() > 0 ? ACCEL_SHARPNESS : STOP_SHARPNESS, dt);
      this.vel.x += (wish.x * MAX_SPEED - this.vel.x) * k;
      this.vel.z += (wish.z * MAX_SPEED - this.vel.z) * k;
    }

    this.pos.addScaledVector(this.vel, dt);
    this.collide(ctx);

    // Sidewalk step-up.
    const floor = isOnSidewalk(this.pos.x, this.pos.z) ? SIDEWALK_Y : 0;
    this.pos.y += (floor - this.pos.y) * damp(30, dt);
  }

  private shoot(ctx: GameContext): void {
    const right = spread.set(-this.aimDir.z, 0, this.aimDir.x);
    muzzle.copy(this.pos).addScaledVector(this.aimDir, 0.9).addScaledVector(right, 0.32);
    muzzle.y = this.pos.y + GUN_HEIGHT;
    const jitter = (Math.random() - 0.5) * (this.overcharged ? 0.1 : 0.04);
    const d = this.aimDir.clone().addScaledVector(right, jitter).normalize();
    ctx.projectiles.fire(muzzle, d, this.overcharged
      ? { speed: 75, damage: 22, pierce: 2, size: 1.7, color: OVER_COLOR }
      : { speed: 62, damage: 10, pierce: 0, size: 1, color: BOLT_COLOR });
    ctx.peds.alert(muzzle, 'gunshot');
    ctx.audio.play(this.overcharged ? 'overShot' : 'shot', muzzle);
    ctx.fx.sparks(muzzle, this.aimDir, this.overcharged ? OVER_COLOR : BOLT_COLOR, 3, 5);
    ctx.fx.flash(muzzle, this.overcharged ? '#ff3dbb' : '#38f2ff', this.overcharged ? 10 : 5, 0.06, muzzle.y);
    this.vel.addScaledVector(this.aimDir, this.overcharged ? -0.6 : -0.3);
    ctx.cameraRig.shake(this.overcharged ? 0.05 : 0.02);
  }

  private collide(ctx: GameContext): void {
    for (const b of ctx.city.colliders) resolveCircleAABB(this.pos, RADIUS, b);
    for (const b of ctx.signals.colliders) resolveCircleAABB(this.pos, RADIUS, b);
    for (const car of ctx.traffic.cars) {
      const hit = resolveCircleAABB(this.pos, RADIUS, car.aabb);
      // Dashing (or walking) into a rider knocks them off.
      if (hit && car.arch.twoWheel && !car.wrecked && (this.isDashing || car.speed > 2)) ctx.traffic.damage(car, 15, ctx, false);
      if (hit && car.speed > 4) {
        // Clipped by a moving car: get shoved along its travel direction.
        this.vel.addScaledVector(car.forward, car.speed * 0.25);
      }
    }
    for (const cop of ctx.police.cruisers) {
      if (!cop.active) continue;
      if (resolveCircleCircle(this.pos, RADIUS, cop.pos.x, cop.pos.z, 1.5) && !cop.wrecked && cop.speed > 5) {
        // Clipped by a cruiser: shoved aside and hurt.
        this.vel.addScaledVector(cop.forward, cop.speed * 0.4);
        this.hurt(10, ctx);
      }
    }
    for (const p of ctx.props.props) {
      if (p.alive && resolveCircleCircle(this.pos, RADIUS, p.pos.x, p.pos.z, p.radius) && this.isDashing) {
        // Dashing into props barges them.
        p.vel.addScaledVector(this.dashDir, 10);
      }
    }
    this.pos.x = clamp(this.pos.x, -WORLD_HALF, WORLD_HALF);
    this.pos.z = clamp(this.pos.z, -WORLD_HALF, WORLD_HALF);
  }

  /** Per-render-frame visuals: facing, bob, reticle, laser sight, glow. */
  animate(dt: number, time: number): void {
    const targetYaw = Math.atan2(this.aimDir.x, this.aimDir.z);
    let diff = targetYaw - this.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    this.yaw += diff * damp(TURN_SHARPNESS, dt);
    this.body.rotation.y = this.yaw;

    const speed = Math.hypot(this.vel.x, this.vel.z);
    this.bob += dt * speed * 1.6;
    this.body.position.y = Math.abs(Math.sin(this.bob)) * 0.08 * Math.min(1, speed / MAX_SPEED);
    this.body.rotation.x = this.isDashing ? 0.35 : Math.min(0.12, speed * 0.012);

    this.reticle.position.set(this.aimPoint.x, 0.25, this.aimPoint.z);
    this.reticle.rotation.y = time * 1.5;
    this.reticle.scale.setScalar(this.overcharged ? 1.4 + Math.sin(time * 20) * 0.1 : 1);

    const gunX = this.pos.x + this.aimDir.x * 0.9 - this.aimDir.z * 0.32;
    const gunZ = this.pos.z + this.aimDir.z * 0.9 + this.aimDir.x * 0.32;
    const len = Math.max(0.1, Math.hypot(this.aimPoint.x - gunX, this.aimPoint.z - gunZ));
    this.laser.position.set(gunX, this.pos.y + GUN_HEIGHT, gunZ);
    this.laser.rotation.y = Math.atan2(this.aimPoint.x - gunX, this.aimPoint.z - gunZ);
    this.laser.scale.set(1, 1, len);

    const col = this.overcharged ? OVER_COLOR : BOLT_COLOR;
    this.visorMat.color.copy(col);
    (this.reticle.material as THREE.MeshBasicMaterial).color.copy(this.overcharged ? OVER_COLOR : RETICLE_COLOR);
    this.glow.color.set(this.overcharged ? '#ff3dbb' : '#38f2ff');
    this.glow.intensity = this.overcharged ? 9 + Math.sin(time * 30) * 3 : 3;
  }
}
