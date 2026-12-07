import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const BASE = import.meta.env.BASE_URL;

/** Body proportions, matching tools/blender/build_peds.py (meters, rest pose). */
export const HIP = 0.92;
export const TORSO_H = 0.62;
export const SHOULDER_Y = 0.57;

export type PartName =
  | 'torso' | 'head' | 'hair' | 'cap' | 'hood' | 'backpack'
  | 'sleeve' | 'hand' | 'leg' | 'shoe' | 'phone';

/** Instances per pedestrian for each part (limbs come in pairs). */
export const PART_MULT: Record<PartName, number> = {
  torso: 1, head: 1, hair: 1, cap: 1, hood: 1, backpack: 1, sleeve: 2, hand: 2, leg: 2, shoe: 2, phone: 1,
};
const PARTS = Object.keys(PART_MULT) as PartName[];

/** Fabric atlas layout: 3 columns × 2 rows of 512 px tiles. */
export const ATLAS_COLS = 3;
export const ATLAS_ROWS = 2;
/** Tiles 0-3 are Gemini fabric patterns; 4 and 5 are plain cloth that the per-ped tint colours. */
export const PATTERN_TILES = 4;
export const TILE_COUNT = 6;

let geometries: Map<PartName, THREE.BufferGeometry> | null = null;
let atlas: THREE.CanvasTexture | null = null;

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load ${url}`));
    img.src = url;
  });
}

/** Preload the Blender-built parts and compose the fabric atlas. Must resolve before `Pedestrians`. */
export async function loadPedAssets(): Promise<void> {
  const [gltf, ...images] = await Promise.all([
    new GLTFLoader().loadAsync(`${BASE}models/pedestrian_parts.glb`),
    ...Array.from({ length: PATTERN_TILES }, (_, i) => loadImage(`${BASE}textures/ped_pattern_${i}.jpg`)),
  ]);

  geometries = new Map();
  gltf.scene.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (mesh.isMesh && (PARTS as string[]).includes(mesh.name)) geometries!.set(mesh.name as PartName, mesh.geometry.clone());
  });
  for (const p of PARTS) if (!geometries.has(p)) throw new Error(`pedestrian_parts.glb is missing part "${p}"`);

  const canvas = document.createElement('canvas');
  canvas.width = 512 * ATLAS_COLS;
  canvas.height = 512 * ATLAS_ROWS;
  const ctx = canvas.getContext('2d')!;
  const cell = (i: number) => [(i % ATLAS_COLS) * 512, Math.floor(i / ATLAS_COLS) * 512] as const;
  images.forEach((img, i) => ctx.drawImage(img, ...cell(i), 512, 512));
  // Plain cloth tiles with a subtle weave so tinted jackets still read as fabric.
  for (const [i, base] of [[4, '#dcdde3'], [5, '#8f9aab']] as const) {
    const [x, y] = cell(i);
    ctx.fillStyle = base;
    ctx.fillRect(x, y, 512, 512);
    for (let k = 0; k < 5000; k++) {
      ctx.fillStyle = `rgba(0,0,0,${0.03 + Math.random() * 0.07})`;
      ctx.fillRect(x + Math.random() * 512, y + Math.random() * 512, 2, 2);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    for (let k = 0; k < 512; k += 8) ctx.fillRect(x, y + k, 512, 1);
  }
  atlas = new THREE.CanvasTexture(canvas);
  atlas.colorSpace = THREE.SRGBColorSpace;
  atlas.anisotropy = 8;
}

interface PartStyle {
  roughness: number;
  metalness?: number;
  /** Emissive HDR basic material (phone screen). */
  glow?: boolean;
}

const STYLE: Record<PartName, PartStyle> = {
  torso: { roughness: 0.78 },
  head: { roughness: 0.55 },
  hair: { roughness: 0.6 },
  cap: { roughness: 0.7 },
  hood: { roughness: 0.8 },
  backpack: { roughness: 0.7 },
  sleeve: { roughness: 0.78 },
  hand: { roughness: 0.55 },
  leg: { roughness: 0.85 },
  shoe: { roughness: 0.4, metalness: 0.1 },
  phone: { roughness: 0.3, glow: true },
};

export type PedMeshes = Record<PartName, THREE.InstancedMesh>;

/** One InstancedMesh per part; the torso also gets a per-instance fabric tile attribute. */
export function createPedMeshes(scene: THREE.Scene, capacity: number): PedMeshes {
  if (!geometries || !atlas) throw new Error('Pedestrian assets not loaded: await loadPedAssets() first');
  const meshes = {} as PedMeshes;
  const white = new THREE.Color(1, 1, 1);
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);

  for (const part of PARTS) {
    const count = capacity * PART_MULT[part];
    const style = STYLE[part];
    const geometry = geometries.get(part)!;
    let material: THREE.Material;

    if (style.glow) {
      material = new THREE.MeshBasicMaterial({ color: new THREE.Color('#9eeeff').multiplyScalar(3), toneMapped: false });
    } else {
      const mat = new THREE.MeshStandardMaterial({ roughness: style.roughness, metalness: style.metalness ?? 0 });
      if (part === 'torso') {
        mat.map = atlas;
        const tile = new THREE.InstancedBufferAttribute(new Float32Array(count * 2), 2);
        geometry.setAttribute('aTile', tile);
        mat.onBeforeCompile = (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute vec2 aTile;')
            .replace(
              '#include <uv_vertex>',
              `#include <uv_vertex>
               #ifdef USE_MAP
                 // Sample this instance's fabric tile (inset slightly to avoid bleeding into neighbours).
                 vMapUv = aTile + (vMapUv * 0.92 + 0.04) * vec2(${(1 / ATLAS_COLS).toFixed(5)}, ${(1 / ATLAS_ROWS).toFixed(5)});
               #endif`,
            );
        };
      }
      material = mat;
    }

    const mesh = new THREE.InstancedMesh(geometry, material, count);
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    mesh.frustumCulled = false;
    mesh.castShadow = part !== 'phone';
    mesh.receiveShadow = part !== 'phone';
    for (let i = 0; i < count; i++) {
      mesh.setMatrixAt(i, zero);
      if (!style.glow) mesh.setColorAt(i, white);
    }
    scene.add(mesh);
    meshes[part] = mesh;
  }
  return meshes;
}

/** aTile value for atlas tile `i` (v is flipped because canvas rows run top-down). */
export function tileOffset(i: number): [number, number] {
  const row = Math.floor(i / ATLAS_COLS);
  return [(i % ATLAS_COLS) / ATLAS_COLS, 1 - (row + 1) / ATLAS_ROWS];
}
