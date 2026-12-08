import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { City } from './City';

const KIT_URL = `${import.meta.env.BASE_URL}models/street_kit.glb`;

export type KitPiece = 'lamp' | 'bollard' | 'tree' | 'sign' | 'ac' | 'tank' | 'antenna' | 'vent' | 'escape' | 'bench';

interface KitMesh {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  materialName: string;
}

const LAMP_COLOR = new THREE.Color('#ffc98a');
let kit: Map<KitPiece, KitMesh[]> | null = null;

/** Preload the Blender street kit (tools/blender/build_street.py). Must resolve before the world is dressed. */
export async function loadStreetKit(): Promise<void> {
  const gltf = await new GLTFLoader().loadAsync(KIT_URL);
  gltf.scene.updateMatrixWorld(true);
  kit = new Map();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    // Objects are named `<piece>__<material>` by the exporter.
    const [piece, materialName] = mesh.name.split('__') as [KitPiece, string];
    const geometry = mesh.geometry.clone().applyMatrix4(mesh.matrixWorld);
    const list = kit!.get(piece) ?? [];
    list.push({ geometry, material: mesh.material as THREE.Material, materialName: materialName ?? '' });
    kit!.set(piece, list);
  });
}

interface Placement {
  matrix: THREE.Matrix4;
  tint: THREE.Color | null;
}

const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);
const WHITE = new THREE.Color(1, 1, 1);

/**
 * Collects placements of kit pieces, then builds ONE InstancedMesh per (piece, material): a whole
 * street of lamps, trees, signs and rooftop clutter costs a couple of dozen draw calls and still casts
 * real shadows. Emissive kit materials are swapped for bloom-friendly basic materials and handed to
 * the City so they follow the day/night cycle and the gridlock pulse.
 */
export class KitInstancer {
  private readonly placements = new Map<KitPiece, Placement[]>();
  private readonly shared = new Map<string, THREE.Material>();
  readonly meshes: THREE.InstancedMesh[] = [];

  constructor(private readonly scene: THREE.Scene, private readonly city: City) {
    if (!kit) throw new Error('Street kit not loaded: await loadStreetKit() first');
  }

  /** Place a piece. `rotY` turns its local +Z (front / "toward the street") in the world. */
  add(piece: KitPiece, x: number, y: number, z: number, rotY = 0, scale = 1, tint: THREE.Color | null = null): void {
    _p.set(x, y, z);
    _q.setFromAxisAngle(_up, rotY);
    _s.setScalar(scale);
    const list = this.placements.get(piece) ?? [];
    list.push({ matrix: new THREE.Matrix4().compose(_p, _q, _s), tint });
    this.placements.set(piece, list);
  }

  count(piece: KitPiece): number {
    return this.placements.get(piece)?.length ?? 0;
  }

  build(): void {
    for (const [piece, list] of this.placements) {
      for (const part of kit!.get(piece) ?? []) {
        const { material, glow } = this.materialFor(part);
        const inst = new THREE.InstancedMesh(part.geometry, material, list.length);
        list.forEach((pl, i) => {
          inst.setMatrixAt(i, pl.matrix);
          if (part.materialName === 'kit_neon') inst.setColorAt(i, pl.tint ?? WHITE);
        });
        inst.instanceMatrix.needsUpdate = true;
        if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
        inst.castShadow = !glow;
        inst.receiveShadow = !glow;
        inst.computeBoundingSphere();
        this.scene.add(inst);
        this.meshes.push(inst);
      }
    }
  }

  private materialFor(part: KitMesh): { material: THREE.Material; glow: boolean } {
    const name = part.materialName;
    const cached = this.shared.get(name);
    const glow = name === 'kit_glow_lamp' || name === 'kit_neon' || name === 'kit_band' || name === 'kit_beacon';
    if (cached) return { material: cached, glow };

    let material: THREE.Material;
    if (name === 'kit_glow_lamp') {
      const m = new THREE.MeshBasicMaterial({ color: LAMP_COLOR.clone().multiplyScalar(4) });
      this.city.registerGlow(m, LAMP_COLOR.clone().multiplyScalar(4), 'lamp');
      material = m;
    } else if (name === 'kit_neon') {
      // Per-instance tint (instanceColor carries HDR colors for the bloom).
      const m = new THREE.MeshBasicMaterial({ color: 0xffffff });
      this.city.registerGlow(m, new THREE.Color(1, 1, 1), 'neon');
      material = m;
    } else if (name === 'kit_band') {
      const base = new THREE.Color('#ffb02e').multiplyScalar(1.6);
      const m = new THREE.MeshBasicMaterial({ color: base.clone() });
      this.city.registerGlow(m, base, 'neon');
      material = m;
    } else if (name === 'kit_beacon') {
      const base = new THREE.Color('#ff2b45').multiplyScalar(3);
      const m = new THREE.MeshBasicMaterial({ color: base.clone() });
      this.city.registerGlow(m, base, 'neon');
      material = m;
    } else {
      material = part.material;
    }
    this.shared.set(name, material);
    return { material, glow };
  }
}

/** Soft radial gradient for fake street-lamp light pools on the pavement. */
export function lightPoolTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,0.9)');
  g.addColorStop(0.45, 'rgba(255,255,255,0.3)');
  g.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export { LAMP_COLOR as KIT_LAMP_COLOR };
