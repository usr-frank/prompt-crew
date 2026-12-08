import * as THREE from 'three';
import type { GameContext } from '../game/context';

const dir = new THREE.Vector3();
const impulse = new THREE.Vector3();

export interface RadialOptions {
  /** Source car to skip (no self-damage). */
  ignore?: object;
  /** Don't shove the player (friendly effects like the crew's drone). */
  sparePlayer?: boolean;
  /** Skip police cruisers (a cruiser's own collateral shouldn't wreck its squad). */
  sparePolice?: boolean;
}

/**
 * Area damage with linear falloff: hurts props and cars, shoves props and the player.
 * Used by explosions and shockwaves.
 */
export function radialDamage(
  ctx: GameContext, center: THREE.Vector3, radius: number, damage: number, force: number, opts: RadialOptions = {},
): void {
  const { ignore, sparePlayer = false, sparePolice = false } = opts;
  ctx.peds.alert(center, 'blast');
  for (const ped of ctx.peds.list) {
    if (!ped.active) continue;
    dir.set(ped.pos.x - center.x, 0, ped.pos.z - center.z);
    const d = dir.length();
    if (d > radius) continue;
    if (d > 1e-4) dir.divideScalar(d);
    else dir.set(1, 0, 0);
    ctx.peds.stun(ped, dir, force * 0.6 * (1 - d / radius) + 2, ctx);
  }
  for (const p of ctx.props.props) {
    if (!p.alive) continue;
    dir.subVectors(p.pos, center).setY(0);
    const d = dir.length();
    if (d > radius + p.radius) continue;
    const k = 1 - Math.min(1, d / (radius + p.radius));
    if (d > 1e-4) dir.divideScalar(d);
    else dir.set(1, 0, 0);
    impulse.copy(dir).multiplyScalar(force * k);
    ctx.props.damage(p, damage * k, ctx, impulse);
  }

  for (const car of ctx.traffic.cars) {
    if (car === ignore || car.wrecked) continue;
    const d = Math.hypot(car.pos.x - center.x, car.pos.z - center.z);
    const half = car.arch.halfLen;
    if (d > radius + half * 0.6) continue;
    const k = 1 - Math.min(1, d / (radius + half));
    // The crew's own ride shrugs off most of the splash.
    ctx.traffic.damage(car, damage * Math.max(0.25, k) * (car.driven ? 0.35 : 1), ctx, !car.driven);
  }

  if (!sparePolice) ctx.police.radialHit(center, radius, damage, ignore, ctx);

  dir.subVectors(ctx.player.pos, center).setY(0);
  const pd = dir.length();
  if (!sparePlayer && pd < radius && pd > 1e-4) {
    ctx.player.knock(dir.divideScalar(pd).multiplyScalar(force * 0.8 * (1 - pd / radius)));
  }
}
