import * as THREE from 'three';
import { aabbFromCenter, pointInAABB, type AABB } from '../engine/collision';
import { Rng } from '../engine/random';
import { ARCHETYPES } from '../sim/trafficConfig';
import type { City } from './City';
import { BUILD_EDGE, ROAD_HALF, SIDEWALK_Y, WORLD_HALF, isOnSidewalk } from './layout';
import type { PropSystem } from './Props';
import type { Signals } from './Signals';
import { KIT_LAMP_COLOR, KitInstancer, lightPoolTexture } from './StreetKit';

// Placement tunables (meters).
const TREE_CROSS = 8.1; // distance of the tree line from the road centre line (curb at 7)
const TREE_STEP = 13;
const BENCH_CROSS = 10.6;
const DECOR_LAMP_ALONG = [30, 54];
const LAMP_CROSS = 8;
const LAMP_POOL_SIZE = 9;
const CORNER_BOLLARDS = [12.4, 13.9];
const SIGN_CHANCE = 0.6;
const ESCAPE_CHANCE = 0.55;
const MIN_ESCAPE_HEIGHT = 12;

const NEON = ['#38f2ff', '#ff3dbb', '#7c5cff', '#ffb02e', '#3dffa2'];

interface Spot {
  x: number;
  z: number;
  r: number;
}

/**
 * Dresses the streets with the Blender street kit: modern lamps (the hero lamps keep their real
 * lights, extra lamps get a fake light pool), corner bollards, planted trees, benches, projecting neon
 * blade signs, fire escapes on camera-facing facades, and rooftop clutter (AC units, vents, water tanks,
 * antennas). Everything is instanced; ground-level pieces add small colliders so the crew, vehicles,
 * bolts and pedestrians treat them as solid.
 */
export function dressStreets(scene: THREE.Scene, city: City, signals: Signals, props: PropSystem): KitInstancer {
  const kit = new KitInstancer(scene, city);
  const rng = new Rng(2024);
  const taken: Spot[] = [];
  const pools: THREE.Matrix4[] = [];

  // Things already on the sidewalks.
  for (const p of props.props) taken.push({ x: p.home.x, z: p.home.z, r: p.radius + 0.5 });
  for (const b of signals.colliders) taken.push({ x: (b.minX + b.maxX) / 2, z: (b.minZ + b.maxZ) / 2, r: 0.9 });
  for (const lp of city.lampPosts) taken.push({ x: lp.x, z: lp.z, r: 1.2 });
  for (const axis of ['z', 'x'] as const) {
    for (const dir of [1, -1] as const) {
      const crossSign = axis === 'z' ? -dir : dir;
      for (const id of ['bus', 'schoolbus'] as const) {
        const along = dir * ARCHETYPES[id].stop!.s;
        const c = crossSign * (ROAD_HALF + 2);
        const [x, z] = axis === 'z' ? [c, along] : [along, c];
        taken.push({ x, z, r: id === 'bus' ? 3 : 1.4 });
      }
    }
  }

  const insideBuilding = (x: number, z: number, pad: number): boolean => city.buildings.some((b) => pointInAABB(x, z, b.box, pad));
  const free = (x: number, z: number, r: number): boolean => {
    if (!isOnSidewalk(x, z) || Math.abs(x) > WORLD_HALF - 1 || Math.abs(z) > WORLD_HALF - 1) return false;
    if (insideBuilding(x, z, r)) return false;
    return taken.every((t) => Math.hypot(t.x - x, t.z - z) > t.r + r);
  };
  const solid = (box: AABB): void => {
    city.colliders.push(box);
    city.poles.push(box);
  };
  /** Sidewalk point: `cross` from the centre line of the road along `axis`, `along` down it. */
  const at = (axis: 'x' | 'z', side: number, cross: number, along: number): [number, number] =>
    axis === 'z' ? [side * cross, along] : [along, side * cross];
  /** Rotation that turns a piece's local +Z toward the road it stands beside. */
  const towardRoad = (axis: 'x' | 'z', side: number): number => (axis === 'z' ? Math.atan2(-side, 0) : Math.atan2(0, -side));

  // --- Lamps: the Blender model replaces the procedural posts (which keep their real lights) -------
  for (const lp of city.lampPosts) {
    lp.group.visible = false;
    kit.add('lamp', lp.x, SIDEWALK_Y, lp.z, lp.rotY, 1, new THREE.Color(NEON[0]!).multiplyScalar(2));
  }
  // ...and extra lamps down each street get a cheap fake light pool instead of a point light.
  for (const axis of ['z', 'x'] as const) {
    for (const side of [-1, 1]) {
      for (const a of DECOR_LAMP_ALONG) {
        for (const sign of [-1, 1]) {
          const [x, z] = at(axis, side, LAMP_CROSS, sign * a + side * 3);
          if (!free(x, z, 0.8)) continue;
          const rot = towardRoad(axis, side);
          kit.add('lamp', x, SIDEWALK_Y, z, rot, 1, new THREE.Color(rng.pick(NEON)).multiplyScalar(2));
          taken.push({ x, z, r: 1.2 });
          solid(aabbFromCenter(x, z, 0.2, 0.2));
          const hx = x + Math.sin(rot) * 1.6;
          const hz = z + Math.cos(rot) * 1.6;
          pools.push(new THREE.Matrix4().compose(new THREE.Vector3(hx, 0.05, hz), new THREE.Quaternion(), new THREE.Vector3(LAMP_POOL_SIZE, 1, LAMP_POOL_SIZE)));
        }
      }
    }
  }

  // --- Corner bollards guarding the curb beside each crosswalk -------------------------------------
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      for (const a of CORNER_BOLLARDS) {
        for (const [x, z] of [[sx * a, sz * (ROAD_HALF + 0.45)], [sx * (ROAD_HALF + 0.45), sz * a]] as const) {
          if (!free(x, z, 0.3)) continue;
          kit.add('bollard', x, SIDEWALK_Y, z);
          taken.push({ x, z, r: 0.4 });
          solid(aabbFromCenter(x, z, 0.16, 0.16));
        }
      }
    }
  }

  // --- Street trees in planters along the curb ----------------------------------------------------
  for (const axis of ['z', 'x'] as const) {
    for (const side of [-1, 1]) {
      for (let a = -62 + rng.range(0, 5); a < 62; a += TREE_STEP + rng.range(-2, 2)) {
        if (Math.abs(a) < 16) continue; // keep the corners and crosswalks open
        const [x, z] = at(axis, side, TREE_CROSS, a);
        if (!free(x, z, 1.1)) continue;
        kit.add('tree', x, SIDEWALK_Y, z, rng.range(0, Math.PI * 2), rng.range(0.9, 1.12));
        taken.push({ x, z, r: 1.1 });
        solid(aabbFromCenter(x, z, 0.65, 0.65));
      }
    }
  }

  // --- Benches against the building line, facing the street ---------------------------------------
  for (const axis of ['z', 'x'] as const) {
    for (const side of [-1, 1]) {
      for (let a = -58 + rng.range(0, 8); a < 58; a += rng.range(20, 30)) {
        if (Math.abs(a) < 18) continue;
        const [x, z] = at(axis, side, BENCH_CROSS, a);
        if (!free(x, z, 1.1)) continue;
        const rot = towardRoad(axis, side);
        kit.add('bench', x, SIDEWALK_Y, z, rot);
        taken.push({ x, z, r: 1.2 });
        solid(axis === 'z' ? aabbFromCenter(x, z, 0.3, 0.9) : aabbFromCenter(x, z, 0.9, 0.3));
      }
    }
  }

  // --- Facades: neon blade signs on street fronts, fire escapes on camera-facing walls -------------
  const used: { x: number; z: number; nx: number; nz: number; half: number }[] = [];
  const posterNear = (x: number, z: number, nx: number, nz: number, half: number): boolean =>
    city.posters.some((p) => p.nx === nx && p.nz === nz && Math.abs((p.x - x) * nz) + Math.abs((p.z - z) * nx) < 1.6 + half &&
      Math.abs((p.x - x) * nx) + Math.abs((p.z - z) * nz) < 0.5) ||
    used.some((u) => u.nx === nx && u.nz === nz && Math.abs((u.x - x) * nz) + Math.abs((u.z - z) * nx) < u.half + half + 0.4 &&
      Math.abs((u.x - x) * nx) + Math.abs((u.z - z) * nz) < 0.5);

  for (const b of city.buildings) {
    const { box, height: h } = b;
    const cx = (box.minX + box.maxX) / 2;
    const cz = (box.minZ + box.maxZ) / 2;
    const w = box.maxX - box.minX;
    const d = box.maxZ - box.minZ;

    // Street-facing walls: (wall point, outward normal, facade length).
    const fronts: [number, number, number, number, number][] = [];
    if (Math.abs(cx) - w / 2 <= BUILD_EDGE + 1) fronts.push([cx - Math.sign(cx) * w / 2, cz, -Math.sign(cx), 0, d]);
    if (Math.abs(cz) - d / 2 <= BUILD_EDGE + 1) fronts.push([cx, cz - Math.sign(cz) * d / 2, 0, -Math.sign(cz), w]);

    if (h >= 8.5) {
      for (const [wx, wz, nx, nz, len] of fronts) {
        if (!rng.chance(SIGN_CHANCE)) continue;
        // Near one end of the facade, at a storefront-sign height.
        const end = rng.chance(0.5) ? 1 : -1;
        const off = end * (len / 2 - 0.8);
        const sx = nx === 0 ? cx + off : wx;
        const sz = nx === 0 ? wz : cz + off;
        if (posterNear(sx, sz, nx, nz, 0.3)) continue;
        const y = SIDEWALK_Y + Math.min(h - 2.2, rng.range(5.6, 8.2));
        kit.add('sign', sx + nx * 0.02, y, sz + nz * 0.02, Math.atan2(nx, nz), 1, new THREE.Color(rng.pick(NEON)).multiplyScalar(rng.range(1.8, 2.6)));
        used.push({ x: sx, z: sz, nx, nz, half: 0.3 });
      }
    }

    // Fire escapes on walls that face the camera (+Z), stacked one module per floor.
    if (h >= MIN_ESCAPE_HEIGHT && rng.chance(ESCAPE_CHANCE)) {
      const wz = box.maxZ;
      const side = rng.chance(0.5) ? 1 : -1;
      const ex = cx + side * (w / 2 - 2.3);
      // Needs open space in front of the wall (not jammed against the next building).
      if (!insideBuilding(ex, wz + 1.6, 0.2) && !posterNear(ex, wz, 0, 1, 1.8)) {
        for (let y = 4; y + 2.5 <= h; y += 4) kit.add('escape', ex, SIDEWALK_Y + y, wz + 0.02, 0);
        used.push({ x: ex, z: wz, nx: 0, nz: 1, half: 1.8 });
      }
    }

    // Rooftop clutter.
    if (h >= 6) {
      const top = SIDEWALK_Y + h;
      const roof: Spot[] = city.roofClutter.filter((r) => pointInAABB(r.x, r.z, box, 0));
      const n = rng.int(1, 3);
      for (let i = 0; i < n; i++) {
        const big = w >= 10 && d >= 10;
        const r = rng.next();
        const piece = big && r < 0.25 ? 'tank' : r < 0.6 ? 'ac' : r < 0.85 ? 'vent' : 'antenna';
        const rad = piece === 'tank' ? 1.3 : piece === 'ac' ? 0.95 : piece === 'vent' ? 0.55 : 0.5;
        for (let tries = 0; tries < 6; tries++) {
          const x = cx + rng.range(-w / 2 + rad + 0.6, w / 2 - rad - 0.6);
          const z = cz + rng.range(-d / 2 + rad + 0.6, d / 2 - rad - 0.6);
          if (roof.some((s) => Math.hypot(s.x - x, s.z - z) < s.r + rad)) continue;
          kit.add(piece, x, top, z, rng.int(0, 3) * (Math.PI / 2));
          roof.push({ x, z, r: rad });
          break;
        }
      }
    }
  }

  kit.build();

  // Fake light pools under the extra lamps: additive decals that switch on with the street lamps.
  if (pools.length > 0) {
    const base = KIT_LAMP_COLOR.clone().multiplyScalar(0.55);
    const mat = new THREE.MeshBasicMaterial({
      map: lightPoolTexture(), color: base.clone(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
    city.registerGlow(mat, base, 'lamp');
    const quad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const inst = new THREE.InstancedMesh(quad, mat, pools.length);
    pools.forEach((m, i) => inst.setMatrixAt(i, m));
    inst.renderOrder = 1;
    inst.computeBoundingSphere();
    scene.add(inst);
  }
  return kit;
}
