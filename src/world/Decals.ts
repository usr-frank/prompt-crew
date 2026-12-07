import * as THREE from 'three';

const BASE = import.meta.env.BASE_URL;

/** Tag artwork is Gemini-generated (see assets/gemini/) on pure black, so it is drawn additively. */
const TEXTURES = {
  crew: `${BASE}textures/crew_logo.jpg`,
  rival: `${BASE}textures/rival_tag.jpg`,
} as const;
export type TagKind = keyof typeof TEXTURES;

const loaded = new Map<TagKind, THREE.Texture>();

/** Preload decal textures. Must resolve before any `Tag` is created. */
export async function loadDecalTextures(): Promise<void> {
  const loader = new THREE.TextureLoader();
  await Promise.all(
    (Object.keys(TEXTURES) as TagKind[]).map(async (kind) => {
      const tex = await loader.loadAsync(TEXTURES[kind]);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = 8;
      loaded.set(kind, tex);
    }),
  );
}

interface TagOptions {
  kind: TagKind;
  x: number;
  z: number;
  /** Edge length in meters; the artwork fills roughly the middle half of the image. */
  size: number;
  /** Rotation about the vertical axis (rad), so it reads as hand-sprayed rather than stencilled. */
  rotation: number;
  /** Offsets the flicker so tags don't pulse in sync. */
  phase: number;
}

/**
 * A neon spray-paint tag on the asphalt. Black in the artwork vanishes under additive blending
 * and the paint glows onto the road. Cars drive over it.
 */
export class Tag {
  private readonly mat: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene, private readonly opts: TagOptions) {
    const map = loaded.get(opts.kind);
    if (!map) throw new Error('Decal textures not loaded: await loadDecalTextures() first');
    this.mat = new THREE.MeshBasicMaterial({
      map, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(opts.size, opts.size).rotateX(-Math.PI / 2), this.mat);
    mesh.rotation.y = opts.rotation;
    mesh.position.set(opts.x, 0.03, opts.z);
    mesh.renderOrder = 1;
    scene.add(mesh);
  }

  /** Gentle flicker, like paint catching the light. */
  update(time: number): void {
    const t = time + this.opts.phase;
    this.mat.color.setScalar(0.85 + 0.15 * Math.sin(t * 1.7) * Math.sin(t * 0.9 + 1));
  }
}

/** The crew's own tag at the heart of the intersection. */
export const createCrewTag = (scene: THREE.Scene) =>
  new Tag(scene, { kind: 'crew', x: 0, z: 0, size: 15, rotation: -0.28, phase: 0 });

/** A rival crew's tag marking their turf up the north road. */
export const createRivalTag = (scene: THREE.Scene) =>
  new Tag(scene, { kind: 'rival', x: 0, z: -34, size: 14, rotation: 0.4, phase: 2.3 });
