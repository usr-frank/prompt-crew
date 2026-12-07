import * as THREE from 'three';

const LOGO_URL = `${import.meta.env.BASE_URL}textures/crew_logo.jpg`;
const TAG_SIZE = 15; // meters; the logo fills roughly the middle half of the image
const TAG_ROTATION = -0.28; // rad, so it reads as hand-sprayed rather than stencilled

let logo: THREE.Texture | null = null;

/** Preload decal textures. Must resolve before `CrewTag` is created. */
export async function loadDecalTextures(): Promise<void> {
  logo = await new THREE.TextureLoader().loadAsync(LOGO_URL);
  logo.colorSpace = THREE.SRGBColorSpace;
  logo.anisotropy = 8;
}

/**
 * The crew's neon spray-paint tag on the asphalt at the middle of the intersection.
 * The artwork (Gemini-generated, see assets/gemini/) has a black background, so it is drawn
 * additively: black vanishes and the paint glows onto the road. Cars drive over it.
 */
export class CrewTag {
  private readonly mat: THREE.MeshBasicMaterial;

  constructor(scene: THREE.Scene) {
    if (!logo) throw new Error('Decal textures not loaded: await loadDecalTextures() first');
    this.mat = new THREE.MeshBasicMaterial({
      map: logo, blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, toneMapped: false,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(TAG_SIZE, TAG_SIZE).rotateX(-Math.PI / 2), this.mat);
    mesh.rotation.y = TAG_ROTATION;
    mesh.position.set(0, 0.03, 0);
    mesh.renderOrder = 1;
    scene.add(mesh);
  }

  /** Gentle flicker, like paint catching the light. */
  update(time: number): void {
    const k = 0.85 + 0.15 * Math.sin(time * 1.7) * Math.sin(time * 0.9 + 1);
    this.mat.color.setScalar(k);
  }
}
