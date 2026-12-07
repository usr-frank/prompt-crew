import * as THREE from 'three';
import { TRAFFIC } from '../sim/trafficConfig';

const POOL = 8;
const FADE = 0.6;

interface Rider {
  group: THREE.Group;
  mat: THREE.MeshStandardMaterial;
  vel: THREE.Vector3;
  life: number;
  alive: boolean;
  phase: number;
}

const torsoGeo = new THREE.CapsuleGeometry(0.2, 0.55, 4, 8);
const headGeo = new THREE.SphereGeometry(0.17, 10, 8);

/**
 * Cyclists, scooter riders and bikers thrown off (or bailing out of) their ride: a pooled
 * figure that sprints away from the road toward the curb, then fades. Never harmed.
 */
export class Riders {
  private readonly pool: Rider[] = [];

  constructor(scene: THREE.Scene) {
    const helmet = new THREE.MeshStandardMaterial({ color: '#f2f4ff', roughness: 0.3 });
    for (let i = 0; i < POOL; i++) {
      const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.6, emissive: '#ffffff', emissiveIntensity: 0.25 });
      const group = new THREE.Group();
      const torso = new THREE.Mesh(torsoGeo, mat);
      torso.position.y = 0.95;
      const head = new THREE.Mesh(headGeo, helmet);
      head.position.y = 1.58;
      torso.castShadow = true;
      head.castShadow = true;
      group.add(torso, head);
      group.visible = false;
      scene.add(group);
      this.pool.push({ group, mat, vel: new THREE.Vector3(), life: 0, alive: false, phase: Math.random() * 6 });
    }
  }

  /** Throw a rider off at `pos`; they run along `awayDir` (a unit vector on the ground plane). */
  spawn(pos: THREE.Vector3, color: THREE.Color, awayDir: THREE.Vector3): void {
    const r = this.pool.find((x) => !x.alive) ?? this.pool[0]!;
    r.alive = true;
    r.life = TRAFFIC.riderFleeTime;
    r.group.visible = true;
    r.group.scale.setScalar(1);
    r.group.position.set(pos.x, 0, pos.z);
    r.mat.color.copy(color);
    r.mat.emissive.copy(color);
    r.vel.set(awayDir.x, 0, awayDir.z).setLength(TRAFFIC.riderFleeSpeed * (0.9 + Math.random() * 0.25));
    r.group.rotation.y = Math.atan2(r.vel.x, r.vel.z);
  }

  update(dt: number): void {
    for (const r of this.pool) {
      if (!r.alive) continue;
      r.life -= dt;
      if (r.life <= 0) {
        r.alive = false;
        r.group.visible = false;
        continue;
      }
      r.group.position.addScaledVector(r.vel, dt);
      r.phase += dt * 16;
      r.group.position.y = Math.abs(Math.sin(r.phase)) * 0.12;
      r.group.rotation.z = Math.sin(r.phase) * 0.12;
      r.group.scale.setScalar(Math.min(1, r.life / FADE));
    }
  }
}
