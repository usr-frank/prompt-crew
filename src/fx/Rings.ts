import * as THREE from 'three';

const THICK = new THREE.RingGeometry(0.86, 1, 96, 1).rotateX(-Math.PI / 2);
const THIN = new THREE.RingGeometry(0.965, 1, 128, 1).rotateX(-Math.PI / 2);

interface Ring {
  mesh: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  age: number;
  duration: number;
  radius: number;
  alive: boolean;
}

const POOL = 24;

/** Expanding ground rings for shockwaves, pulses and impacts. */
export class Rings {
  private readonly rings: Ring[] = [];

  constructor(scene: THREE.Scene) {
    for (let i = 0; i < POOL; i++) {
      const mat = new THREE.MeshBasicMaterial({
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(THICK, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      scene.add(mesh);
      this.rings.push({ mesh, mat, age: 0, duration: 1, radius: 1, alive: false });
    }
  }

  spawn(pos: THREE.Vector3, color: THREE.Color, radius: number, duration: number, y = 0.25): void {
    const r = this.rings.find((x) => !x.alive) ?? this.rings[0]!;
    r.alive = true;
    r.age = 0;
    r.duration = duration;
    r.radius = radius;
    r.mat.color.copy(color);
    r.mesh.geometry = radius > 15 ? THIN : THICK;
    r.mesh.position.set(pos.x, y, pos.z);
    r.mesh.visible = true;
    r.mesh.scale.setScalar(0.01);
  }

  update(dt: number): void {
    for (const r of this.rings) {
      if (!r.alive) continue;
      r.age += dt;
      const t = r.age / r.duration;
      if (t >= 1) {
        r.alive = false;
        r.mesh.visible = false;
        continue;
      }
      const ease = 1 - Math.pow(1 - t, 3);
      r.mesh.scale.setScalar(Math.max(0.01, r.radius * ease));
      r.mat.opacity = 1 - t;
    }
  }
}
