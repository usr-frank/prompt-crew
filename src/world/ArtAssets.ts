import * as THREE from 'three';

const BASE = import.meta.env.BASE_URL;
const dir = `${BASE}textures/`;

/**
 * Gemini-generated street art (sources in assets/gemini/, cropped into public/textures/):
 *  - seamless ground tiles: `asphalt_tile`, `sidewalk_tile`, `rooftop_tile`
 *  - `grime_0..3`: oil stain, cracks, manhole, repaired patch (dark on white; converted to alpha at load)
 *  - `glyph_0..3`: neon blade-sign glyphs, `store_0..3`: neon storefront signs, `tag_0..3`: graffiti
 *    (all on pure black, drawn additively)
 */
export interface ArtAssets {
  asphalt: THREE.Texture;
  sidewalk: THREE.Texture;
  rooftop: THREE.Texture;
  /** Alpha-masked street grime (normal blending). */
  grime: THREE.Texture[];
  /** Additive neon art. */
  glyph: THREE.Texture[];
  store: THREE.Texture[];
  tag: THREE.Texture[];
}

let loaded: ArtAssets | null = null;

export function art(): ArtAssets {
  if (!loaded) throw new Error('Art assets not loaded: await loadArtAssets() first');
  return loaded;
}

const loader = new THREE.TextureLoader();

async function tile(name: string): Promise<THREE.Texture> {
  const t = await loader.loadAsync(`${dir}${name}.jpg`);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

async function glow(name: string): Promise<THREE.Texture> {
  const t = await loader.loadAsync(`${dir}${name}.jpg`);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

/**
 * Dark-on-white grime photo -> alpha-masked decal: white becomes transparent (so the feathered edges
 * of the photo vanish), dark asphalt/oil stays, and a soft radial mask turns the square into a blob.
 */
async function grimeTexture(name: string): Promise<THREE.Texture> {
  const src = await loader.loadAsync(`${dir}${name}.jpg`);
  const img = src.image as HTMLImageElement;
  const size = 384;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0, size, size);
  const data = ctx.getImageData(0, 0, size, size);
  const px = data.data;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const lum = (px[i]! + px[i + 1]! + px[i + 2]!) / (3 * 255);
      const r = Math.hypot(x / size - 0.5, y / size - 0.5) * 2; // 0 centre .. 1 edge midpoints
      const mask = Math.min(1, Math.max(0, (0.8 - r) / 0.36));
      const soft = mask * mask * (3 - 2 * mask);
      const a = Math.min(1, Math.max(0, (0.9 - lum) * 2.4)) * soft;
      px[i + 3] = Math.round(a * 255 * 0.9);
    }
  }
  ctx.putImageData(data, 0, 0);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  src.dispose();
  return t;
}

/** Preload every street-art texture. Must resolve before the City is created. */
export async function loadArtAssets(): Promise<void> {
  const four = [0, 1, 2, 3];
  const [asphalt, sidewalk, rooftop, grime, glyph, store, tag] = await Promise.all([
    tile('asphalt_tile'),
    tile('sidewalk_tile'),
    tile('rooftop_tile'),
    Promise.all(four.map((i) => grimeTexture(`grime_${i}`))),
    Promise.all(four.map((i) => glow(`glyph_${i}`))),
    Promise.all(four.map((i) => glow(`store_${i}`))),
    Promise.all(four.map((i) => glow(`tag_${i}`))),
  ]);
  loaded = { asphalt, sidewalk, rooftop, grime, glyph, store, tag };
}
