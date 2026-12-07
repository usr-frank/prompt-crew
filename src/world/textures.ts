import * as THREE from 'three';
import { Rng } from '../engine/random';

/** One facade tile covers this many meters horizontally and vertically. */
export const FACADE_TILE_M = 32;
const CELLS = 8; // windows per tile edge → 4 m per floor / bay
const PX = 256;

export interface FacadeTextures {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
}

/**
 * Procedural window facade: a base color map and a matching emissive map where only
 * lit windows glow. Different seeds/palettes give each building family its own look.
 */
export function makeFacade(seed: number, wall: string, frame: string, lit: readonly string[], litRatio: number): FacadeTextures {
  const rng = new Rng(seed);
  const base = document.createElement('canvas');
  const glow = document.createElement('canvas');
  base.width = base.height = glow.width = glow.height = PX;
  const b = base.getContext('2d')!;
  const g = glow.getContext('2d')!;

  b.fillStyle = wall;
  b.fillRect(0, 0, PX, PX);
  g.fillStyle = '#000';
  g.fillRect(0, 0, PX, PX);

  const cell = PX / CELLS;
  for (let row = 0; row < CELLS; row++) {
    // Floor slab line.
    b.fillStyle = frame;
    b.fillRect(0, row * cell, PX, 2);
    for (let col = 0; col < CELLS; col++) {
      const x = col * cell + cell * 0.18;
      const y = row * cell + cell * 0.28;
      const w = cell * 0.64;
      const h = cell * 0.5;
      const on = rng.chance(litRatio);
      b.fillStyle = on ? '#1d2433' : '#121722';
      b.fillRect(x, y, w, h);
      b.fillStyle = 'rgba(255,255,255,0.05)';
      b.fillRect(x, y, w, 2);
      if (on) {
        const c = rng.pick(lit);
        g.fillStyle = c;
        g.globalAlpha = rng.range(0.45, 1);
        g.fillRect(x, y, w, h);
        // Blinds: a darker band across some lit windows.
        if (rng.chance(0.35)) {
          g.globalAlpha = 1;
          g.fillStyle = '#000';
          g.fillRect(x, y, w, h * rng.range(0.2, 0.6));
        }
        g.globalAlpha = 1;
      }
    }
  }

  const map = new THREE.CanvasTexture(base);
  map.colorSpace = THREE.SRGBColorSpace;
  const emissiveMap = new THREE.CanvasTexture(glow);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;
  for (const t of [map, emissiveMap]) {
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
  }
  return { map, emissiveMap };
}

/** Subtle speckled asphalt tile. */
export function makeAsphalt(seed: number): THREE.CanvasTexture {
  const rng = new Rng(seed);
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#2a2e36';
  ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 2600; i++) {
    const v = rng.int(30, 70);
    ctx.fillStyle = `rgba(${v},${v + 2},${v + 8},${rng.range(0.15, 0.5)})`;
    ctx.fillRect(rng.range(0, 256), rng.range(0, 256), rng.range(1, 3), rng.range(1, 3));
  }
  // A few cracks / patches.
  ctx.strokeStyle = 'rgba(10,12,16,0.5)';
  for (let i = 0; i < 6; i++) {
    ctx.beginPath();
    let x = rng.range(0, 256);
    let y = rng.range(0, 256);
    ctx.moveTo(x, y);
    for (let k = 0; k < 5; k++) {
      x += rng.range(-20, 20);
      y += rng.range(-20, 20);
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}

/** Concrete sidewalk tile with paving joints. */
export function makePavement(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#5b6170';
  ctx.fillRect(0, 0, 128, 128);
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillRect(0, 0, 128, 2);
  ctx.fillRect(0, 0, 2, 128);
  ctx.fillRect(0, 64, 128, 1);
  ctx.fillRect(64, 0, 1, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  return t;
}
