import * as THREE from 'three';

const POSTER_COUNT = 7;
export const POSTER_WIDTH = 3.2;
export const POSTER_HEIGHT = 4.8; // textures are 2:3 portrait

let materials: THREE.MeshStandardMaterial[] | null = null;

/**
 * Preload the Gemini-generated street posters (public/textures/poster_0..6.jpg, cropped from
 * assets/gemini/posters_sheet_source.jpeg and posters2_sheet_source.jpeg). Must resolve before the City is created.
 */
export async function loadPosterTextures(): Promise<void> {
  const loader = new THREE.TextureLoader();
  const base = `${import.meta.env.BASE_URL}textures/poster_`;
  const textures = await Promise.all(Array.from({ length: POSTER_COUNT }, (_, i) => loader.loadAsync(`${base}${i}.jpg`)));
  materials = textures.map((map) => {
    map.colorSpace = THREE.SRGBColorSpace;
    map.anisotropy = 8;
    // Self-lit like a backlit street poster, so it reads at dusk and still catches the light.
    return new THREE.MeshStandardMaterial({
      map, emissiveMap: map, emissive: 0xffffff, emissiveIntensity: 0.85, roughness: 0.55, metalness: 0,
    });
  });
}

export function posterMaterial(index: number): THREE.MeshStandardMaterial {
  if (!materials) throw new Error('Poster textures not loaded: await loadPosterTextures() first');
  return materials[index % POSTER_COUNT]!;
}

export const POSTER_VARIANTS = POSTER_COUNT;
