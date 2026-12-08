import * as THREE from 'three';
import { circleIntersectsAABB, pointInAABB } from '../engine/collision';
import type { GameContext } from '../game/context';
import { WORLD_HALF } from '../world/layout';

const POOL = 96;
const RADIUS = 0.18;

export interface ShotParams {
  speed: number;
  damage: number;
  pierce: number;
  size: number;
  color: THREE.Color;
}

interface Bolt {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  life: number;
  damage: number;
  pierce: number;
  alive: boolean;
  hit: Set<object>;
}

const dir = new THREE.Vector3();
const sparkColor = new THREE.Color();

/** Pooled energy bolts fired by the player. */
export class Projectiles {
  private readonly bolts: Bolt[] = [];

  constructor(scene: THREE.Scene) {
    const geo = new THREE.CapsuleGeometry(1, 4, 4, 8).rotateX(Math.PI / 2);
    for (let i = 0; i < POOL; i++) {
      const mat = new THREE.MeshBasicMaterial({ blending: THREE.AdditiveBlending, transparent: true, depthWrite: false });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.visible = false;
      scene.add(mesh);
      this.bolts.push({
        mesh, mat, pos: mesh.position, vel: new THREE.Vector3(), life: 0, damage: 0, pierce: 0, alive: false, hit: new Set(),
      });
    }
  }

  fire(origin: THREE.Vector3, direction: THREE.Vector3, p: ShotParams): void {
    const b = this.bolts.find((x) => !x.alive) ?? this.bolts[0]!;
    b.alive = true;
    b.life = 0.9;
    b.damage = p.damage;
    b.pierce = p.pierce;
    b.hit.clear();
    b.pos.copy(origin);
    b.vel.copy(direction).setY(0).normalize().multiplyScalar(p.speed);
    b.mat.color.copy(p.color);
    b.mesh.scale.set(0.06 * p.size, 0.06 * p.size, 0.2 * p.size);
    b.mesh.lookAt(b.pos.x + b.vel.x, b.pos.y, b.pos.z + b.vel.z);
    b.mesh.visible = true;
  }

  update(dt: number, ctx: GameContext): void {
    for (const b of this.bolts) {
      if (!b.alive) continue;
      b.life -= dt;
      b.pos.addScaledVector(b.vel, dt);
      if (b.life <= 0 || Math.abs(b.pos.x) > WORLD_HALF + 20 || Math.abs(b.pos.z) > WORLD_HALF + 20) {
        this.kill(b);
        continue;
      }
      dir.copy(b.vel).normalize();
      sparkColor.copy(b.mat.color).multiplyScalar(1.5);

      // Static geometry stops every bolt.
      let blocked = false;
      for (const box of ctx.city.colliders) {
        if (pointInAABB(b.pos.x, b.pos.z, box)) {
          blocked = true;
          break;
        }
      }
      if (!blocked) {
        for (const box of ctx.signals.colliders) if (pointInAABB(b.pos.x, b.pos.z, box)) blocked = true;
      }
      if (blocked) {
        ctx.audio.play('ricochet', b.pos);
        ctx.fx.sparks(b.pos, dir.negate(), sparkColor, 8, 7);
        this.kill(b);
        continue;
      }

      for (const prop of ctx.props.props) {
        if (!prop.alive || b.hit.has(prop)) continue;
        const dx = prop.pos.x - b.pos.x;
        const dz = prop.pos.z - b.pos.z;
        const r = prop.radius + RADIUS;
        if (dx * dx + dz * dz < r * r) {
          b.hit.add(prop);
          ctx.props.damage(prop, b.damage, ctx, dir.clone().multiplyScalar(2.5));
          ctx.fx.sparks(b.pos, dir.clone().negate(), sparkColor, 6, 6);
          if (--b.pierce < 0) break;
        }
      }
      if (b.pierce < 0) {
        this.kill(b);
        continue;
      }

      // Bystanders are knocked down (not killed) and everyone nearby reacts.
      for (const ped of ctx.peds.list) {
        if (!ped.active || ped.state === 'stun' || b.hit.has(ped)) continue;
        const dx = ped.pos.x - b.pos.x;
        const dz = ped.pos.z - b.pos.z;
        if (dx * dx + dz * dz < 0.5 * 0.5 && ctx.peds.stun(ped, dir, 5, ctx)) {
          b.hit.add(ped);
          ctx.heat.add(2);
          ctx.peds.alert(b.pos, 'gunshot');
          ctx.fx.sparks(b.pos, dir.clone().negate(), sparkColor, 6, 6);
          if (--b.pierce < 0) break;
        }
      }
      if (b.pierce < 0) {
        this.kill(b);
        continue;
      }

      for (const cop of ctx.police.cruisers) {
        if (!cop.active || cop.wrecked || b.hit.has(cop)) continue;
        const dx = cop.pos.x - b.pos.x;
        const dz = cop.pos.z - b.pos.z;
        if (dx * dx + dz * dz < 1.9 * 1.9) {
          b.hit.add(cop);
          ctx.police.damage(cop, b.damage, ctx);
          ctx.audio.play('hit', b.pos);
          ctx.fx.sparks(b.pos, dir.clone().negate(), sparkColor, 10, 8);
          if (--b.pierce < 0) break;
        }
      }
      if (b.pierce < 0) {
        this.kill(b);
        continue;
      }

      for (const car of ctx.traffic.cars) {
        if (b.hit.has(car) || car.driven) continue; // never shoot our own ride
        if (circleIntersectsAABB(b.pos.x, b.pos.z, RADIUS, car.aabb)) {
          b.hit.add(car);
          ctx.traffic.damage(car, b.damage, ctx);
          ctx.audio.play('hit', b.pos);
          ctx.fx.sparks(b.pos, dir.clone().negate(), sparkColor, 10, 8);
          if (--b.pierce < 0) break;
        }
      }
      if (b.pierce < 0) this.kill(b);
    }
  }

  private kill(b: Bolt): void {
    b.alive = false;
    b.mesh.visible = false;
  }
}
