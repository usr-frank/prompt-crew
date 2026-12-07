import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const MODEL_URL = `${import.meta.env.BASE_URL}models/getaway_car.glb`;

/** Per-car material handles, keyed by the material names authored in tools/blender/build_assets.py. */
export interface CarVisual {
  root: THREE.Object3D;
  body: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial;
  /** Every emissive material on this car (lamps, underglow) with its authored intensity. */
  glows: { mat: THREE.MeshStandardMaterial; intensity: number }[];
}

let template: THREE.Object3D | null = null;

/** Preload the car model. Must resolve before any `Car` is created. */
export async function loadCarModel(): Promise<void> {
  const gltf = await new GLTFLoader().loadAsync(MODEL_URL);
  template = gltf.scene;
}

/** Clone the model for one car, giving it its own materials so body tint and lights are per car. */
export function createCarVisual(): CarVisual {
  if (!template) throw new Error('Car model not loaded: await loadCarModel() first');
  const root = template.clone(true);
  const cloned = new Map<THREE.Material, THREE.MeshStandardMaterial>();
  const own = (m: THREE.Material): THREE.MeshStandardMaterial => {
    let c = cloned.get(m);
    if (!c) {
      c = (m as THREE.MeshStandardMaterial).clone();
      cloned.set(m, c);
    }
    return c;
  };

  root.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(own) : own(mesh.material);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
  });

  const byName = (name: string): THREE.MeshStandardMaterial => {
    for (const m of cloned.values()) if (m.name === name) return m;
    throw new Error(`Car model is missing material "${name}"`);
  };
  const glows = [...cloned.values()]
    .filter((m) => m.emissiveIntensity > 0 && m.emissive.getHex() !== 0)
    .map((mat) => ({ mat, intensity: mat.emissiveIntensity }));

  return { root, body: byName('body_red'), tail: byName('neon_magenta'), glows };
}
