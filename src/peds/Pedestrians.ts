import * as THREE from 'three';
import { circleIntersectsAABB, clamp, damp, resolveCircleAABB, resolveCircleCircle } from '../engine/collision';
import type { GameContext } from '../game/context';
import { SIDEWALK_Y, WORLD_HALF } from '../world/layout';
import type { Axis } from '../world/Signals';
import {
  HIP, PART_MULT, PATTERN_TILES, SHOULDER_Y, TORSO_H, createPedMeshes, tileOffset,
  type PartName, type PedMeshes,
} from './pedModel';

// ------------------------------------------------------------------------------------------------
// Tunables

const TARGET_PEDS = 46;
const MAX_PEDS = 64;
const SPAWN_MIN_DIST = 30; // never spawn closer than this to the player once the game is running
const SPAWN_INTERVAL = 0.2;

/** Sidewalk network: four lines forming a '#' around the intersection. */
const LINE_C = 9.2; // lines sit 9.2 m from the road centre lines, in the middle of the sidewalk
const LINE_END = 60; // walkers leave the map here
const CURB = 7.5; // |t| below this on a line means "on the road" (crosswalk)
const LANE_JITTER = 1.2; // sideways wander range within the sidewalk / crosswalk
const PED_RADIUS = 0.32;
const SIDESTEP_LOOK = 3; // meters ahead people notice street furniture
const SIDESTEP_LAT = 2.1; // how far off their line they'll step to get round it

const WALK_MIN = 1.25;
const WALK_MAX = 1.85;
const FLEE_MIN = 4.6;
const FLEE_MAX = 5.8;
const STRIDE_WALK = 1.4; // meters per full leg cycle
const STRIDE_RUN = 2.8;

const FILM_RANGE_MIN = 8; // closer than this, people run instead of filming
const STUN_TIME = 3.2;
const ALERT_COOLDOWN = 0.9;
const NODE_COOLDOWN = 1.0;

export type AlertKind = 'gunshot' | 'blast' | 'surge';
const ALERT_RADIUS: Record<AlertKind, number> = { gunshot: 22, blast: 30, surge: 90 };

type State = 'walk' | 'wait' | 'flee' | 'film' | 'cower' | 'stun';
type Reaction = 'flee' | 'film' | 'cower' | 'ignore';

interface Line {
  axis: Axis; // the axis the line runs along
  c: number; // fixed coordinate on the other axis
}
const LINES: Line[] = [
  { axis: 'z', c: -LINE_C },
  { axis: 'z', c: LINE_C },
  { axis: 'x', c: -LINE_C },
  { axis: 'x', c: LINE_C },
];

// Outfit palettes ----------------------------------------------------------------------------
const SKIN = ['#f3cdb0', '#e2ab82', '#c68a5b', '#9a6540', '#6d4428', '#4a2f1d'];
const HAIR = ['#15110f', '#2a1b12', '#4a3020', '#8a6a3a', '#c9a35a', '#6f7075', '#d9d3cb', '#7b2f3a', '#2f6f9a'];
const PANTS = ['#1a1d27', '#262b38', '#3a3f52', '#14161c', '#4b3f35', '#2c3a4a', '#5a5f6e'];
const SHOES = ['#f4f4f6', '#16171b', '#ff4d8d', '#38f2ff', '#ffb02e', '#e8e8ea'];
const JACKETS = ['#e8467c', '#2fa8e8', '#f2b705', '#3ccf91', '#8a6ae8', '#f26a3d', '#d9d9e0', '#2a3040', '#c0392b', '#3bb8c4'];
/** Sleeve colour that matches each patterned torso (plain tiles use the jacket tint). */
const PATTERN_SLEEVE = ['#33373b', '#0c1318', '#61306f', '#122242'];

const pick = <T,>(a: readonly T[]): T => a[Math.floor(Math.random() * a.length)]!;
const rand = (a: number, b: number): number => a + Math.random() * (b - a);

interface Ped {
  slot: number;
  active: boolean;
  line: number;
  t: number; // distance along the line
  dir: 1 | -1;
  lat: number; // sideways offset from the line
  latTarget: number;
  pos: THREE.Vector3;
  kv: THREE.Vector2; // knockback velocity (world x/z)
  look: THREE.Vector3; // point of interest for filming / fleeing

  state: State;
  stateT: number;
  stateDur: number;
  speed: number; // personal walking speed
  vAnim: number; // smoothed speed, drives the stride
  phase: number;
  yaw: number;
  yawTarget: number;
  nodeCd: number;
  alertCd: number;
  reactIn: number; // seconds until a pending reaction fires (-1 = none)
  reaction: Reaction;
  waitT: number;
  scale: number;
  hidden: boolean;

  // Look
  tile: number;
  hasCap: boolean;
  hasHood: boolean;
  hasPack: boolean;
}

const _v = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _s = new THREE.Vector3();
const _c = new THREE.Color();
const BASE = new THREE.Matrix4();
const TORSO = new THREE.Matrix4();
const HEAD = new THREE.Matrix4();
const PART = new THREE.Matrix4();
const LOC = new THREE.Matrix4();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

function localRX(out: THREE.Matrix4, x: number, y: number, z: number, angle: number): THREE.Matrix4 {
  out.makeRotationX(angle);
  out.elements[12] = x;
  out.elements[13] = y;
  out.elements[14] = z;
  return out;
}

/**
 * Ambient pedestrians: they stroll the sidewalks, wait at curbs for the walk signal, and react to
 * gunfire, explosions and exploits (flee, film on their phones, cower, get knocked down).
 * Rendered as 11 instanced parts so a crowd costs a handful of draw calls.
 */
export class Pedestrians {
  /** Loud-event listener: lets other systems (traffic) react to the same gunshots and blasts. */
  onAlert: ((pos: THREE.Vector3, kind: AlertKind) => void) | null = null;

  readonly list: Ped[] = [];
  private readonly meshes: PedMeshes;
  private readonly torsoTile: THREE.InstancedBufferAttribute;
  private spawnTimer = 0;
  /** Time of day: fraction of TARGET_PEDS that should be out. */
  private density = 1;
  private retireTimer = 0;
  /** Per line: static obstacles (lamp posts, planters, benches...) in line space, built on first use. */
  private lineObstacles: { tMin: number; tMax: number; latMin: number; latMax: number }[][] | null = null;
  private tintDirty = false;

  constructor(scene: THREE.Scene) {
    this.meshes = createPedMeshes(scene, MAX_PEDS);
    this.torsoTile = this.meshes.torso.geometry.getAttribute('aTile') as THREE.InstancedBufferAttribute;
    for (let i = 0; i < MAX_PEDS; i++) {
      this.list.push({
        slot: i, active: false, line: 0, t: 0, dir: 1, lat: 0, latTarget: 0,
        pos: new THREE.Vector3(), kv: new THREE.Vector2(), look: new THREE.Vector3(),
        state: 'walk', stateT: 0, stateDur: 0, speed: 1.5, vAnim: 0, phase: 0, yaw: 0, yawTarget: 0,
        nodeCd: 0, alertCd: 0, reactIn: -1, reaction: 'ignore', waitT: 0, scale: 1, hidden: true,
        tile: 0, hasCap: false, hasHood: false, hasPack: false,
      });
    }
  }

  get activeCount(): number {
    let n = 0;
    for (const p of this.list) if (p.active) n++;
    return n;
  }

  /** Time of day: scale how many people are out (0..1 of the maximum). */
  setDensity(f: number): void {
    this.density = Math.min(1, Math.max(0.2, f));
  }

  /** Fill the sidewalks at game start (anywhere but on top of the player). */
  populate(ctx: GameContext): void {
    const n = Math.round(TARGET_PEDS * this.density);
    for (let i = 0; i < n; i++) this.trySpawn(ctx, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Spawning

  private trySpawn(ctx: GameContext, initial: boolean): void {
    const ped = this.list.find((p) => !p.active);
    if (!ped) return;
    for (let attempt = 0; attempt < 8; attempt++) {
      const line = Math.floor(Math.random() * LINES.length);
      const t = (Math.random() < 0.5 ? -1 : 1) * rand(initial ? 11 : 14, LINE_END - 2);
      this.place(ped, line, t);
      const d = Math.hypot(ped.pos.x - ctx.player.pos.x, ped.pos.z - ctx.player.pos.z);
      if (d < (initial ? 6 : SPAWN_MIN_DIST)) continue;
      this.initPed(ped);
      return;
    }
  }

  private place(p: Ped, line: number, t: number): void {
    p.line = line;
    p.t = t;
    p.lat = p.latTarget = rand(-LANE_JITTER, LANE_JITTER);
    this.syncPos(p);
  }

  private initPed(p: Ped): void {
    p.active = true;
    p.hidden = false;
    p.dir = Math.random() < 0.5 ? 1 : -1;
    p.speed = rand(WALK_MIN, WALK_MAX);
    p.vAnim = p.speed;
    p.phase = Math.random() * Math.PI * 2;
    p.state = 'walk';
    p.stateT = 0;
    p.nodeCd = 0;
    p.alertCd = 0;
    p.reactIn = -1;
    p.kv.set(0, 0);
    p.scale = rand(1.0, 1.14); // slightly oversized so people read from the top-down camera
    p.yaw = p.yawTarget = this.headingYaw(p);

    // Outfit: fabric tile + tint, with matching sleeves.
    const r = Math.random();
    p.tile = r < 0.58 ? Math.floor(Math.random() * PATTERN_TILES) : r < 0.8 ? 4 : 5;
    const patterned = p.tile < PATTERN_TILES;
    // Patterned torsos keep their artwork (near-white tint); plain cloth is coloured by the tint.
    this.meshes.torso.setColorAt(p.slot, patterned ? _c.setScalar(rand(0.82, 1)) : _c.set(pick(JACKETS)));
    const sleeve = new THREE.Color(patterned ? PATTERN_SLEEVE[p.tile]! : pick(JACKETS)).multiplyScalar(patterned ? rand(0.85, 1.2) : 0.85);
    this.colorAll('sleeve', p.slot, sleeve);
    this.meshes.hood.setColorAt(p.slot, sleeve);
    this.meshes.cap.setColorAt(p.slot, _c.set(pick(JACKETS)));
    this.meshes.backpack.setColorAt(p.slot, _c.set(pick(JACKETS)).multiplyScalar(0.8));
    const skin = new THREE.Color(pick(SKIN));
    this.meshes.head.setColorAt(p.slot, skin);
    this.colorAll('hand', p.slot, skin);
    this.meshes.hair.setColorAt(p.slot, _c.set(pick(HAIR)));
    this.colorAll('leg', p.slot, _c.set(pick(PANTS)));
    this.colorAll('shoe', p.slot, _c.set(pick(SHOES)));
    p.hasHood = Math.random() < 0.2;
    p.hasCap = !p.hasHood && Math.random() < 0.28;
    p.hasPack = Math.random() < 0.25;
    const [tx, ty] = tileOffset(p.tile);
    this.torsoTile.setXY(p.slot, tx, ty);
    this.tintDirty = true;
  }

  private colorAll(part: PartName, slot: number, color: THREE.Color): void {
    const n = PART_MULT[part];
    for (let k = 0; k < n; k++) this.meshes[part].setColorAt(slot * n + k, color);
  }

  // ----------------------------------------------------------------------------------------------
  // Simulation (fixed step)

  update(dt: number, ctx: GameContext): void {
    this.spawnTimer -= dt;
    let active = 0;
    for (const p of this.list) {
      if (!p.active) continue;
      active++;
      this.step(p, dt, ctx);
    }
    const target = Math.round(TARGET_PEDS * this.density);
    if (active < target && this.spawnTimer <= 0) {
      this.spawnTimer = SPAWN_INTERVAL;
      this.trySpawn(ctx, false);
    }
    // Late night: people head home, one at a time, only once they're out of sight.
    this.retireTimer -= dt;
    if (active > target + 1 && this.retireTimer <= 0) {
      this.retireTimer = 1.5;
      const pl = ctx.player.pos;
      const p = this.list.find(
        (q) => q.active && q.state === 'walk' && Math.hypot(q.pos.x - pl.x, q.pos.z - pl.z) > 42,
      );
      if (p) p.active = false;
    }
  }

  private step(p: Ped, dt: number, ctx: GameContext): void {
    p.stateT += dt;
    p.alertCd -= dt;
    p.nodeCd -= dt;
    if (p.reactIn >= 0) {
      p.reactIn -= dt;
      if (p.reactIn < 0) this.applyReaction(p);
    }

    let moveSpeed = 0;
    switch (p.state) {
      case 'walk':
        moveSpeed = p.speed;
        break;
      case 'flee':
        moveSpeed = p.speed;
        if (p.stateT > p.stateDur) this.resumeWalk(p);
        break;
      case 'wait':
        p.waitT += dt;
        if (this.canCross(p, ctx)) {
          p.state = 'walk';
          p.stateT = 0;
        }
        break;
      case 'film':
        p.yawTarget = Math.atan2(p.look.x - p.pos.x, p.look.z - p.pos.z);
        if (p.stateT > p.stateDur) this.resumeWalk(p);
        break;
      case 'cower':
        if (p.stateT > p.stateDur) this.resumeWalk(p);
        break;
      case 'stun':
        if (p.stateT > STUN_TIME) {
          if (Math.random() < 0.55) this.startFlee(p, 4 + Math.random() * 3);
          else this.resumeWalk(p);
        }
        break;
    }

    if (moveSpeed > 0) {
      this.sidestep(p, ctx);
      this.moveAlong(p, dt, moveSpeed, ctx);
    }
    p.vAnim += (moveSpeed - p.vAnim) * damp(9, dt);
    const stride = p.state === 'flee' ? STRIDE_RUN : STRIDE_WALK;
    p.phase += ((Math.PI * 2 * p.vAnim) / stride) * dt;

    p.lat += (p.latTarget - p.lat) * damp(2.5, dt);
    this.syncPos(p);
    this.collide(p, dt, ctx);

    if (p.state === 'walk' || p.state === 'flee') p.yawTarget = this.headingYaw(p);
    let dy = p.yawTarget - p.yaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    p.yaw += dy * damp(p.state === 'flee' ? 14 : 9, dt);
  }

  private headingYaw(p: Ped): number {
    return LINES[p.line]!.axis === 'z' ? Math.atan2(0, p.dir) : Math.atan2(p.dir, 0);
  }

  private resumeWalk(p: Ped): void {
    p.state = 'walk';
    p.stateT = 0;
    p.speed = rand(WALK_MIN, WALK_MAX);
  }

  /** Is the walk signal on, with enough time left to get across? */
  private canCross(p: Ped, ctx: GameContext): boolean {
    const road: Axis = LINES[p.line]!.axis === 'z' ? 'x' : 'z';
    const left = ctx.signals.redRemaining(road);
    return left > (2 * CURB) / p.speed + 1.5;
  }

  private moveAlong(p: Ped, dt: number, speed: number, ctx: GameContext): void {
    const prev = p.t;
    let next = prev + p.dir * speed * dt;

    // Wait at the curb when the road ahead isn't safe to cross (fleeing people don't).
    const inward = p.dir * Math.sign(prev) < 0;
    if (p.state === 'walk' && inward && Math.abs(prev) > CURB && Math.abs(next) <= CURB && !this.canCross(p, ctx)) {
      p.t = Math.sign(prev) * (CURB + 0.05);
      p.state = 'wait';
      p.stateT = 0;
      p.waitT = 0;
      return;
    }

    // Junctions with the perpendicular sidewalk.
    if (p.nodeCd <= 0) {
      for (const n of [-LINE_C, LINE_C]) {
        if ((prev - n) * (next - n) <= 0 && prev !== next) {
          const turn = Math.random() < (p.state === 'flee' ? 0.25 : 0.4);
          if (turn) {
            this.turnAt(p, n);
            return;
          }
          p.nodeCd = NODE_COOLDOWN;
          p.latTarget = rand(-LANE_JITTER, LANE_JITTER);
        }
      }
    }

    p.t = next;
    if (Math.abs(p.t) >= LINE_END && p.dir * Math.sign(p.t) > 0) p.active = false; // left the map
  }

  /**
   * Look a few meters ahead along the line and pick a lateral offset that clears any planter,
   * bench or post in the way, so people walk around street furniture instead of into it.
   */
  private sidestep(p: Ped, ctx: GameContext): void {
    if (!this.lineObstacles) {
      this.lineObstacles = LINES.map((l) =>
        ctx.city.poles
          .map((b) => (l.axis === 'z'
            ? { tMin: b.minZ, tMax: b.maxZ, latMin: b.minX - l.c, latMax: b.maxX - l.c }
            : { tMin: b.minX, tMax: b.maxX, latMin: b.minZ - l.c, latMax: b.maxZ - l.c }))
          .filter((o) => o.latMax > -SIDESTEP_LAT && o.latMin < SIDESTEP_LAT),
      );
    }
    const clear = PED_RADIUS + 0.2;
    for (const o of this.lineObstacles[p.line]!) {
      const ahead = p.dir > 0 ? o.tMin - p.t : p.t - o.tMax;
      if (ahead < -0.4 || ahead > SIDESTEP_LOOK) continue;
      if (p.latTarget + clear <= o.latMin || p.latTarget - clear >= o.latMax) continue;
      const left = o.latMin - clear;
      const right = o.latMax + clear;
      const okLeft = left >= -SIDESTEP_LAT;
      const okRight = right <= SIDESTEP_LAT;
      if (okLeft && (!okRight || Math.abs(left - p.lat) < Math.abs(right - p.lat))) p.latTarget = left;
      else if (okRight) p.latTarget = right;
    }
  }

  /** Switch onto the perpendicular line at the corner `n` along the current one. */
  private turnAt(p: Ped, n: number): void {
    const cur = LINES[p.line]!;
    const wantAxis: Axis = cur.axis === 'z' ? 'x' : 'z';
    const newLine = LINES.findIndex((l) => l.axis === wantAxis && l.c === Math.sign(n) * LINE_C);
    // Keep the world position continuous: the old lateral offset becomes the new position along the line.
    const tNew = cur.c + p.lat;
    p.lat = p.t - n; // small residual: how far we were from the corner along the old line
    p.line = newLine;
    p.t = tNew;
    p.dir = Math.random() < 0.5 ? 1 : -1;
    p.latTarget = rand(-LANE_JITTER, LANE_JITTER);
    p.nodeCd = NODE_COOLDOWN;
  }

  private syncPos(p: Ped): void {
    const l = LINES[p.line]!;
    if (l.axis === 'z') p.pos.set(l.c + p.lat, 0, p.t);
    else p.pos.set(p.t, 0, l.c + p.lat);
    // On the road surface only inside the crossing; elsewhere standing on the raised sidewalk.
    p.pos.y = Math.abs(p.t) < CURB - 0.2 ? 0 : SIDEWALK_Y;
  }

  private collide(p: Ped, dt: number, ctx: GameContext): void {
    if (p.kv.lengthSq() > 0.01) {
      p.pos.x += p.kv.x * dt;
      p.pos.z += p.kv.y * dt;
      p.kv.multiplyScalar(Math.exp(-5 * dt));
    }

    const R = 0.32;
    for (const prop of ctx.props.props) {
      if (!prop.alive) continue;
      const dx = prop.pos.x - p.pos.x;
      const dz = prop.pos.z - p.pos.z;
      const rr = prop.radius + R;
      if (dx * dx + dz * dz < rr * rr) resolveCircleCircle(p.pos, R, prop.pos.x, prop.pos.z, prop.radius);
    }
    for (const b of ctx.city.poles) resolveCircleAABB(p.pos, R, b);
    for (const b of ctx.signals.colliders) resolveCircleAABB(p.pos, R, b);

    // The player shoulders people aside; a dash sends them sprawling.
    const pl = ctx.player;
    const dpx = p.pos.x - pl.pos.x;
    const dpz = p.pos.z - pl.pos.z;
    if (dpx * dpx + dpz * dpz < 0.85 * 0.85) {
      if (pl.isDashing && p.state !== 'stun') {
        _v.set(pl.vel.x, 0, pl.vel.z);
        this.stun(p, _v, 6, ctx);
        ctx.heat.add(2);
      } else {
        resolveCircleCircle(p.pos, R, pl.pos.x, pl.pos.z, 0.5);
      }
    }

    // Moving cars knock people down.
    if (p.state !== 'stun') {
      for (const car of ctx.traffic.cars) {
        if (car.wrecked || car.driven || car.speed < 1.5) continue; // the driving controller handles our own ride
        if (Math.abs(car.pos.x - p.pos.x) > 4 || Math.abs(car.pos.z - p.pos.z) > 4) continue;
        if (circleIntersectsAABB(p.pos.x, p.pos.z, 0.35, car.aabb)) {
          _v.copy(car.forward);
          this.stun(p, _v, 7, ctx);
          this.alert(p.pos, 'gunshot', false); // the crowd screams; drivers don't mistake it for gunfire
          break;
        }
      }
    }

    // Write the (possibly pushed) position back onto the line.
    const l = LINES[p.line]!;
    if (l.axis === 'z') {
      p.lat = clamp(p.pos.x - l.c, -2.4, 2.4);
      p.t = clamp(p.pos.z, -WORLD_HALF, WORLD_HALF);
    } else {
      p.lat = clamp(p.pos.z - l.c, -2.4, 2.4);
      p.t = clamp(p.pos.x, -WORLD_HALF, WORLD_HALF);
    }
  }

  // ----------------------------------------------------------------------------------------------
  // Reactions

  /** Something loud happened at `pos`. Each person reacts after their own delay and in their own way. */
  alert(pos: THREE.Vector3, kind: AlertKind, notifyTraffic = true): void {
    if (notifyTraffic) this.onAlert?.(pos, kind);
    const radius = ALERT_RADIUS[kind];
    for (const p of this.list) {
      if (!p.active || p.state === 'stun' || p.alertCd > 0) continue;
      const d = Math.hypot(p.pos.x - pos.x, p.pos.z - pos.z);
      if (d > radius) continue;
      if (p.state === 'flee') continue;
      const onRoad = Math.abs(p.t) < CURB;

      let role: Reaction;
      const r = Math.random();
      if (kind === 'surge') role = r < 0.6 ? 'film' : r < 0.75 ? 'flee' : r < 0.85 ? 'cower' : 'ignore';
      else if (d < FILM_RANGE_MIN) role = r < 0.75 ? 'flee' : r < 0.9 ? 'cower' : 'ignore';
      else if (kind === 'blast') role = r < 0.6 ? 'flee' : r < 0.85 ? 'film' : r < 0.95 ? 'cower' : 'ignore';
      else role = r < 0.45 ? 'flee' : r < 0.8 ? 'film' : r < 0.9 ? 'cower' : 'ignore';

      // Someone already filming gets spooked by a second bang; nobody films from the middle of the road.
      if (p.state === 'film' && kind !== 'surge') role = Math.random() < 0.35 ? 'flee' : 'film';
      if (onRoad && role === 'film') role = 'flee';

      p.alertCd = ALERT_COOLDOWN + Math.random();
      p.reaction = role;
      p.reactIn = rand(0.05, 0.45) + d * 0.004; // reaction delay + sound travel, so nobody moves in lockstep
      p.look.copy(pos);
    }
  }

  private applyReaction(p: Ped): void {
    if (p.state === 'stun' || p.state === 'flee') return;
    switch (p.reaction) {
      case 'flee':
        this.startFlee(p, rand(5.5, 9));
        break;
      case 'film':
        p.state = 'film';
        p.stateT = 0;
        p.stateDur = rand(5, 9);
        break;
      case 'cower':
        p.state = 'cower';
        p.stateT = 0;
        p.stateDur = rand(3, 5);
        break;
      default:
        break;
    }
  }

  private startFlee(p: Ped, duration: number): void {
    const l = LINES[p.line]!;
    const away = l.axis === 'z' ? p.pos.z - p.look.z : p.pos.x - p.look.x;
    p.dir = Math.abs(away) < 0.5 ? (Math.random() < 0.5 ? 1 : -1) : away > 0 ? 1 : -1;
    p.state = 'flee';
    p.stateT = 0;
    p.stateDur = duration;
    p.speed = rand(FLEE_MIN, FLEE_MAX);
  }

  /** Knock a pedestrian down (non-lethal: they get back up after a few seconds). */
  stun(p: Ped, dir: THREE.Vector3, power: number, ctx: GameContext): boolean {
    if (p.state === 'stun' || !p.active) return false;
    p.state = 'stun';
    p.stateT = 0;
    p.reactIn = -1;
    p.kv.set(dir.x, dir.z).setLength(power);
    p.look.set(p.pos.x - dir.x * 5, 0, p.pos.z - dir.z * 5);
    ctx.stats.pedsStunned++;
    ctx.traffic.report('medical', p.pos); // someone is down: an ambulance rolls
    ctx.audio.play('pedHit', p.pos);
    ctx.stats.score += 15;
    _v.set(p.pos.x, p.pos.y + 1, p.pos.z);
    ctx.fx.sparks(_v, null, _c.set('#ffd28a').multiplyScalar(3), 6, 5);
    return true;
  }

  // ----------------------------------------------------------------------------------------------
  // Rendering (per frame)

  render(time: number): void {
    const m = this.meshes;
    for (const p of this.list) {
      if (!p.active) {
        if (!p.hidden) this.hide(p);
        continue;
      }
      this.pose(p, time);
    }
    for (const k of Object.keys(PART_MULT) as PartName[]) m[k].instanceMatrix.needsUpdate = true;
    if (this.tintDirty) {
      for (const k of Object.keys(PART_MULT) as PartName[]) if (m[k].instanceColor) m[k].instanceColor!.needsUpdate = true;
      this.torsoTile.needsUpdate = true;
      this.tintDirty = false;
    }
  }

  private hide(p: Ped): void {
    p.hidden = true;
    for (const k of Object.keys(PART_MULT) as PartName[]) {
      const n = PART_MULT[k];
      for (let i = 0; i < n; i++) this.meshes[k].setMatrixAt(p.slot * n + i, ZERO);
      this.meshes[k].instanceMatrix.needsUpdate = true;
    }
  }

  private set(part: PartName, slot: number, k: number, m: THREE.Matrix4): void {
    this.meshes[part].setMatrixAt(slot * PART_MULT[part] + k, m);
  }

  private pose(p: Ped, time: number): void {
    const t = p.stateT;
    const run = p.state === 'flee';
    const sw = Math.sin(p.phase);
    const moving = clamp(p.vAnim / 1.2, 0, 1);

    let lean = 0.03 + (run ? 0.3 : 0) * moving;
    let headPitch = 0;
    let legL = sw * (run ? 0.95 : 0.5) * moving;
    let legR = -legL;
    let armL = -legL * 0.85; // arms counter-swing the legs
    let armR = legL * 0.85;
    let bob = Math.abs(sw) * (run ? 0.06 : 0.03) * moving;
    let crouch = 0;
    let fall = 0; // 0 standing .. 1 flat on the back
    let phone = false;

    // Idle breathing / sway when standing.
    const idle = 1 - moving;
    bob += Math.sin(time * 1.7 + p.slot) * 0.004 * idle;
    armL += Math.sin(time * 1.3 + p.slot * 2) * 0.04 * idle;
    armR += Math.sin(time * 1.1 + p.slot * 3) * 0.04 * idle;

    if (p.state === 'film') {
      const up = clamp(t / 0.3, 0, 1);
      armR = -1.5 * up + Math.sin(time * 9 + p.slot) * 0.012;
      armL = armL * (1 - up) + 0.1 * up;
      headPitch = -0.12 * up;
      lean = -0.04 * up;
      phone = t > 0.18;
    } else if (p.state === 'cower') {
      const d = clamp(t / 0.25, 0, 1);
      lean = 0.95 * d;
      armL = armR = -2.5 * d;
      crouch = 0.2 * d;
      legL = -0.4 * d;
      legR = 0.3 * d;
      headPitch = 0.4 * d;
      bob = Math.sin(time * 18 + p.slot) * 0.012 * d; // trembling
    } else if (p.state === 'stun') {
      const down = clamp(t / 0.28, 0, 1);
      const up = clamp((STUN_TIME - t) / 0.6, 0, 1);
      fall = Math.min(down, up);
      fall = fall * fall * (3 - 2 * fall);
      lean = 0.1 * fall;
      armL = -0.7 * fall;
      armR = 0.6 * fall;
      legL = 0.25 * fall;
      legR = -0.2 * fall;
      bob = 0;
    }

    // Base transform: pivot about the hips so a fall rotates the whole body.
    const pivotY = THREE.MathUtils.lerp(HIP, 0.16, fall);
    _v.set(p.pos.x, p.pos.y + pivotY * p.scale, p.pos.z);
    _e.set(-fall * (Math.PI / 2), p.yaw, 0);
    _q.setFromEuler(_e);
    _s.setScalar(p.scale);
    BASE.compose(_v, _q, _s);
    BASE.multiply(LOC.makeTranslation(0, -HIP, 0));

    const hipY = HIP + bob - crouch;
    TORSO.multiplyMatrices(BASE, localRX(LOC, 0, hipY, 0, lean));
    HEAD.multiplyMatrices(TORSO, localRX(LOC, 0, TORSO_H + 0.04, 0, headPitch));
    this.set('torso', p.slot, 0, TORSO);
    this.set('head', p.slot, 0, HEAD);
    this.set('hair', p.slot, 0, p.hasCap ? ZERO : HEAD);
    this.set('cap', p.slot, 0, p.hasCap ? HEAD : ZERO);
    this.set('hood', p.slot, 0, p.hasHood ? TORSO : ZERO);
    this.set('backpack', p.slot, 0, p.hasPack ? TORSO : ZERO);

    for (let k = 0; k < 2; k++) {
      const side = k === 0 ? -1 : 1;
      PART.multiplyMatrices(TORSO, localRX(LOC, side * 0.3, SHOULDER_Y, 0, k === 0 ? armL : armR));
      this.set('sleeve', p.slot, k, PART);
      this.set('hand', p.slot, k, PART);
      if (k === 1) this.set('phone', p.slot, 0, phone ? PART : ZERO);
      PART.multiplyMatrices(BASE, localRX(LOC, side * 0.1, hipY, 0, k === 0 ? legL : legR));
      this.set('leg', p.slot, k, PART);
      this.set('shoe', p.slot, k, PART);
    }
  }
}
