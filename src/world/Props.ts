import * as THREE from 'three';
import { clamp, resolveCircleAABB, resolveCircleCircle, type AABB } from '../engine/collision';
import { Rng } from '../engine/random';
import type { GameContext } from '../game/context';
import { BUILD_EDGE, ROAD_HALF, SIDEWALK_Y, WORLD_HALF, isOnSidewalk } from './layout';

type PropKind = 'crate' | 'bin' | 'hydrant' | 'barrier' | 'newsbox' | 'cone';

interface PropSpec {
  hp: number;
  radius: number;
  color: string;
  heat: number;
  score: number;
  build: (mat: THREE.MeshStandardMaterial) => THREE.Object3D[];
}

const box = (w: number, h: number, d: number, mat: THREE.Material, y = h / 2) => {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.y = y;
  return m;
};
const cyl = (rt: number, rb: number, h: number, mat: THREE.Material, y = h / 2) => {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rt, rb, h, 14), mat);
  m.position.y = y;
  return m;
};

const SPECS: Record<PropKind, PropSpec> = {
  crate: { hp: 30, radius: 0.7, color: '#b07a43', heat: 2, score: 25, build: (m) => [box(1.1, 1.1, 1.1, m)] },
  bin: { hp: 24, radius: 0.5, color: '#2f8a63', heat: 2, score: 20, build: (m) => [cyl(0.45, 0.4, 1.0, m), cyl(0.5, 0.5, 0.08, m, 1.04)] },
  hydrant: { hp: 40, radius: 0.35, color: '#e23b3b', heat: 4, score: 60, build: (m) => [cyl(0.22, 0.26, 0.75, m), cyl(0.28, 0.28, 0.1, m, 0.78), box(0.7, 0.14, 0.14, m, 0.5)] },
  barrier: { hp: 36, radius: 0.95, color: '#ff8a1f', heat: 2, score: 30, build: (m) => [box(2.0, 0.55, 0.32, m, 0.65), box(0.12, 0.5, 0.5, m, 0.25)] },
  newsbox: { hp: 20, radius: 0.45, color: '#2f6bff', heat: 2, score: 20, build: (m) => [box(0.62, 1.1, 0.5, m)] },
  cone: { hp: 6, radius: 0.3, color: '#ff6a1f', heat: 1, score: 5, build: (m) => [new THREE.Mesh(new THREE.ConeGeometry(0.28, 0.75, 14), m).translateY(0.375), box(0.6, 0.06, 0.6, m, 0.03)] },
};

export interface Prop {
  kind: PropKind;
  group: THREE.Group;
  mat: THREE.MeshStandardMaterial;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  radius: number;
  hp: number;
  maxHp: number;
  alive: boolean;
  flash: number;
  /** Seconds until respawn once destroyed. */
  respawn: number;
  home: THREE.Vector3;
}

const RESPAWN_TIME = 25;
const FRICTION = 5;
const tmp = new THREE.Vector3();

/**
 * Destructible street furniture. Props take damage from bullets and shockwaves, can be
 * shoved around (velocity + friction), and burst into physical debris when destroyed.
 */
export class PropSystem {
  readonly props: Prop[] = [];
  private readonly rng = new Rng(99);

  constructor(private readonly scene: THREE.Scene, avoid: readonly AABB[]) {
    const spots: [PropKind, number, number][] = [];
    // Sidewalk strips along each road side.
    for (const axis of ['x', 'z'] as const) {
      for (const side of [-1, 1]) {
        for (const dir of [-1, 1]) {
          for (let a = BUILD_EDGE + 2; a < WORLD_HALF - 4; a += this.rng.range(4, 8)) {
            const nearCurb = this.rng.chance(0.4);
            const cross = side * (nearCurb ? ROAD_HALF + 0.9 : this.rng.range(9.6, 10.6));
            const kind: PropKind = nearCurb
              ? this.rng.pick(['hydrant', 'newsbox', 'bin'] as const)
              : this.rng.pick(['crate', 'bin', 'crate', 'barrier', 'newsbox'] as const);
            const al = dir * a;
            spots.push(axis === 'z' ? [kind, cross, al] : [kind, al, cross]);
          }
        }
      }
    }
    // Construction zone on the east road shoulder: cones + barriers.
    for (let i = 0; i < 6; i++) spots.push(['cone', 20 + i * 2.2, -ROAD_HALF + 0.8]);
    spots.push(['barrier', 30, -ROAD_HALF + 1.2], ['barrier', 33, -ROAD_HALF + 1.2]);
    // Crate stacks at the corner plazas.
    for (const [cx, cz] of [[12.5, 12.5], [-12.8, 12.6], [12.6, -12.8], [-12.5, -12.5]] as const) {
      spots.push(['crate', cx, cz], ['crate', cx + 1.3 * Math.sign(cx), cz], ['crate', cx, cz + 1.3 * Math.sign(cz)]);
    }

    for (const [kind, x, z] of spots) {
      if (avoid.some((b) => x > b.minX - 1.2 && x < b.maxX + 1.2 && z > b.minZ - 1.2 && z < b.maxZ + 1.2)) continue;
      if (this.props.some((p) => p.pos.distanceToSquared(tmp.set(x, 0, z)) < 2)) continue;
      this.spawn(kind, x, z);
    }
  }

  private spawn(kind: PropKind, x: number, z: number): void {
    const spec = SPECS[kind];
    const mat = new THREE.MeshStandardMaterial({ color: spec.color, roughness: 0.6, metalness: 0.1, emissive: 0xffffff, emissiveIntensity: 0 });
    const group = new THREE.Group();
    for (const part of spec.build(mat)) {
      part.castShadow = true;
      part.receiveShadow = true;
      group.add(part);
    }
    const y = isOnSidewalk(x, z) ? SIDEWALK_Y : 0;
    group.position.set(x, y, z);
    group.rotation.y = this.rng.range(0, Math.PI * 2);
    if (kind === 'barrier') group.rotation.y = 0;
    this.scene.add(group);
    this.props.push({
      kind, group, mat, pos: group.position, vel: new THREE.Vector3(), radius: spec.radius,
      hp: spec.hp, maxHp: spec.hp, alive: true, flash: 0, respawn: 0, home: new THREE.Vector3(x, y, z),
    });
  }

  /** Apply damage; returns true if this hit destroyed the prop. */
  damage(p: Prop, amount: number, ctx: GameContext, impulse?: THREE.Vector3): boolean {
    if (!p.alive) return false;
    p.hp -= amount;
    p.flash = 0.08;
    if (impulse) p.vel.addScaledVector(impulse, 1 / Math.max(0.4, p.radius));
    if (p.hp > 0) return false;

    const spec = SPECS[p.kind];
    p.alive = false;
    p.respawn = RESPAWN_TIME;
    p.group.visible = false;
    const c = new THREE.Color(spec.color);
    tmp.copy(p.pos).setY(p.pos.y + 0.5);
    ctx.fx.debris(tmp, c, p.kind === 'cone' ? 5 : 14, 7, p.kind === 'crate' ? 0.4 : 0.28);
    ctx.fx.sparks(tmp, null, new THREE.Color('#ffd28a').multiplyScalar(4), 10, 8);
    ctx.cameraRig.shake(0.12);
    if (p.kind === 'hydrant') {
      ctx.fx.emitter(p.pos, 'water', 6);
      ctx.fx.rings.spawn(p.pos, new THREE.Color('#8fd8ff').multiplyScalar(2), 4, 0.6);
    }
    ctx.heat.add(spec.heat);
    ctx.stats.propsWrecked++;
    ctx.stats.score += spec.score;
    return true;
  }

  update(dt: number, ctx: GameContext): void {
    for (const p of this.props) {
      if (!p.alive) {
        p.respawn -= dt;
        // Respawn quietly when the player isn't right on top of it.
        if (p.respawn <= 0 && ctx.player.pos.distanceTo(p.home) > 18) {
          p.alive = true;
          p.hp = p.maxHp;
          p.pos.copy(p.home);
          p.vel.set(0, 0, 0);
          p.group.visible = true;
        }
        continue;
      }
      if (p.vel.lengthSq() > 1e-4) {
        p.pos.addScaledVector(p.vel, dt);
        p.vel.multiplyScalar(Math.exp(-FRICTION * dt));
        p.group.rotation.y += p.vel.length() * dt * 0.6;
        for (const b of ctx.city.colliders) {
          if (resolveCircleAABB(p.pos, p.radius, b)) p.vel.multiplyScalar(0.4);
        }
        p.pos.x = clamp(p.pos.x, -WORLD_HALF, WORLD_HALF);
        p.pos.z = clamp(p.pos.z, -WORLD_HALF, WORLD_HALF);
        p.pos.y = isOnSidewalk(p.pos.x, p.pos.z) ? SIDEWALK_Y : 0;
      }
      if (p.flash > 0) {
        p.flash -= dt;
        p.mat.emissiveIntensity = p.flash > 0 ? 2.5 : 0;
      }
    }
    // Props push each other apart so shoved props don't overlap.
    for (let i = 0; i < this.props.length; i++) {
      const a = this.props[i]!;
      if (!a.alive || a.vel.lengthSq() < 1e-3) continue;
      for (let j = 0; j < this.props.length; j++) {
        const b = this.props[j]!;
        if (i === j || !b.alive) continue;
        if (resolveCircleCircle(a.pos, a.radius, b.pos.x, b.pos.z, b.radius)) {
          b.vel.addScaledVector(a.vel, 0.3);
          a.vel.multiplyScalar(0.7);
        }
      }
    }
  }
}
