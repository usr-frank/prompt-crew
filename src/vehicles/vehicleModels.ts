import * as THREE from 'three';
import type { Archetype } from '../sim/trafficConfig';
import { createCarVisual } from './carModel';

/**
 * Visual builders for every vehicle archetype. Cars come from the Blender GLB (repainted);
 * trucks, buses and two-wheelers are procedural boxes with strong roof markings so each class
 * reads at a glance from the angled top-down camera. Local +Z is the vehicle's front.
 */

export interface SirenBars {
  a: THREE.MeshBasicMaterial;
  b: THREE.MeshBasicMaterial;
  colorA: THREE.Color;
  colorB: THREE.Color;
}

export interface VehicleVisual {
  root: THREE.Object3D;
  /** Repainted per vehicle; also drives the hit flash. */
  body: THREE.MeshStandardMaterial;
  tail: THREE.MeshStandardMaterial | null;
  /** Emissive materials switched off when the vehicle is wrecked. */
  glows: { mat: THREE.MeshStandardMaterial; intensity: number }[];
  bars: SirenBars | null;
  /** Rider mesh group (two-wheelers); hidden when the rider is thrown off. */
  rider: THREE.Object3D | null;
  riderColor: THREE.Color;
  /** School-bus stop arm, shown while stopped. */
  stopArm: THREE.Object3D | null;
  headlights: boolean;
}

const SEDAN_COLORS = ['#e8ecf2', '#1f2430', '#c7313c', '#2f6bff', '#f2c23a', '#3dbb8a', '#8a5cff', '#ff7a2f', '#8c96a8'];
const COUPE_COLORS = ['#ff2b45', '#ffb02e', '#2f6bff', '#ff3dbb', '#38f2ff', '#8a5cff', '#2dff9a'];
const RIDER_COLORS = ['#ffb02e', '#ff3dbb', '#38f2ff', '#2dff9a', '#ff6a3d', '#f2f4ff'];

const RED = new THREE.Color('#ff1f3d');
const BLUE = new THREE.Color('#2f7bff');
const AMBER = new THREE.Color('#ffb02e');
const BAR_DIM = 0.25;

// ---------------------------------------------------------------------------------------- shared

const boxCache = new Map<string, THREE.BoxGeometry>();
function boxGeo(w: number, h: number, l: number): THREE.BoxGeometry {
  const key = `${w}|${h}|${l}`;
  let g = boxCache.get(key);
  if (!g) {
    g = new THREE.BoxGeometry(w, h, l);
    boxCache.set(key, g);
  }
  return g;
}

let sharedMats: {
  tire: THREE.MeshStandardMaterial;
  glass: THREE.MeshStandardMaterial;
  trim: THREE.MeshStandardMaterial;
  steel: THREE.MeshStandardMaterial;
  white: THREE.MeshStandardMaterial;
  black: THREE.MeshStandardMaterial;
} | null = null;
function mats() {
  if (!sharedMats) {
    sharedMats = {
      tire: new THREE.MeshStandardMaterial({ color: '#0d0e12', roughness: 0.9 }),
      glass: new THREE.MeshStandardMaterial({ color: '#141b2b', roughness: 0.15, metalness: 0.8, emissive: '#1d3350', emissiveIntensity: 0.5 }),
      trim: new THREE.MeshStandardMaterial({ color: '#2a2e38', roughness: 0.5, metalness: 0.6 }),
      steel: new THREE.MeshStandardMaterial({ color: '#9aa3b4', roughness: 0.4, metalness: 0.8 }),
      white: new THREE.MeshStandardMaterial({ color: '#eef1f7', roughness: 0.5 }),
      black: new THREE.MeshStandardMaterial({ color: '#0a0b0e', roughness: 0.7 }),
    };
  }
  return sharedMats;
}

const wheelGeos = new Map<string, THREE.CylinderGeometry>();
function wheelGeo(r: number, w: number): THREE.CylinderGeometry {
  const key = `${r}|${w}`;
  let g = wheelGeos.get(key);
  if (!g) {
    g = new THREE.CylinderGeometry(r, r, w, 14).rotateZ(Math.PI / 2);
    wheelGeos.set(key, g);
  }
  return g;
}

function add(
  parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x: number, y: number, z: number, shadow = true,
): THREE.Mesh {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(x, y, z);
  m.castShadow = shadow;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

function body(color: THREE.ColorRepresentation, rough = 0.4, metal = 0.5): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal });
  m.emissive.set(0xffffff); // hit flash drives emissiveIntensity
  m.emissiveIntensity = 0;
  return m;
}

function glowMat(color: THREE.ColorRepresentation, intensity: number): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({ color: '#111', emissive: color, emissiveIntensity: intensity });
}

function wheels(root: THREE.Object3D, r: number, w: number, x: number, zs: number[]): void {
  const g = wheelGeo(r, w);
  const m = mats().tire;
  for (const z of zs) {
    add(root, g, m, x, r, z);
    add(root, g, m, -x, r, z);
  }
}

/** Two roof light blocks that strobe when `Car.siren` is on. */
function sirenBars(root: THREE.Object3D, y: number, z: number, spread: number, a = RED, b = BLUE, width = 0.7): SirenBars {
  const ma = new THREE.MeshBasicMaterial({ color: a.clone().multiplyScalar(BAR_DIM) });
  const mb = new THREE.MeshBasicMaterial({ color: b.clone().multiplyScalar(BAR_DIM) });
  const g = boxGeo(width, 0.16, 0.34);
  add(root, g, ma, spread, y, z, false);
  add(root, g, mb, -spread, y, z, false);
  return { a: ma, b: mb, colorA: a.clone(), colorB: b.clone() };
}

function riderFigure(color: THREE.Color, scale = 1): THREE.Group {
  const g = new THREE.Group();
  const jacket = new THREE.MeshStandardMaterial({ color, roughness: 0.6, emissive: color, emissiveIntensity: 0.25 });
  const helmet = new THREE.MeshStandardMaterial({ color: '#f2f4ff', roughness: 0.3 });
  const torso = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, 0.4, 4, 8), jacket);
  torso.position.set(0, 0.5, 0);
  torso.rotation.x = 0.35;
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.15, 10, 8), helmet);
  head.position.set(0, 0.95, 0.14);
  torso.castShadow = true;
  head.castShadow = true;
  g.add(torso, head);
  g.scale.setScalar(scale);
  return g;
}

function base(root: THREE.Object3D, bodyMat: THREE.MeshStandardMaterial, tail: THREE.MeshStandardMaterial | null): VehicleVisual {
  return {
    root, body: bodyMat, tail, glows: [], bars: null, rider: null, riderColor: new THREE.Color('#ffffff'), stopArm: null, headlights: true,
  };
}

// ------------------------------------------------------------------------------- car-based (GLB)

function carBased(arch: Archetype, colorIndex: number): VehicleVisual {
  const v = createCarVisual();
  const palette = arch.id === 'coupe' ? COUPE_COLORS : SEDAN_COLORS;
  v.body.color.set(arch.id === 'police' ? '#1a2848' : palette[colorIndex % palette.length]!);
  v.body.emissive.set(0xffffff);
  v.body.emissiveIntensity = 0;
  if (arch.id === 'coupe') {
    v.root.scale.set(0.96, 0.82, 0.95); // lower, sleeker silhouette
    v.body.metalness = 0.75;
    v.body.roughness = 0.22;
  }
  const out = base(v.root, v.body, v.tail);
  out.glows = v.glows;
  if (arch.id === 'police') {
    out.bars = sirenBars(v.root, 1.62, 0.1, 0.34);
    out.body.metalness = 0.5;
  }
  if (arch.id === 'coupe') {
    // Contrast racing stripe so it reads as a different car from above.
    const stripe = new THREE.MeshBasicMaterial({ color: '#f4f6ff' });
    add(v.root, boxGeo(0.28, 0.02, 3.4), stripe, 0, 1.38, 0, false);
  }
  return out;
}

// ------------------------------------------------------------------------------- emergency

function ambulance(): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const bodyMat = body('#f4f6fb', 0.45, 0.3);
  add(root, boxGeo(2.1, 1.6, 3.6), bodyMat, 0, 1.3, -0.55);
  add(root, boxGeo(2.0, 1.15, 1.5), bodyMat, 0, 1.0, 1.6);
  add(root, boxGeo(1.85, 0.55, 0.1), m.glass, 0, 1.4, 2.38);
  const red = new THREE.MeshStandardMaterial({ color: '#ff2b45', roughness: 0.5, emissive: '#ff2b45', emissiveIntensity: 0.4 });
  for (const s of [1, -1]) add(root, boxGeo(0.05, 0.28, 3.4), red, s * 1.06, 1.1, -0.5, false);
  // Roof cross: unmistakable from above.
  const cross = new THREE.MeshBasicMaterial({ color: '#ff2b45' });
  add(root, boxGeo(1.1, 0.03, 0.34), cross, 0, 2.12, -0.8, false);
  add(root, boxGeo(0.34, 0.03, 1.1), cross, 0, 2.12, -0.8, false);
  const tail = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff2b45', emissiveIntensity: 2 });
  add(root, boxGeo(0.4, 0.2, 0.06), tail, 0.7, 1.0, -2.36, false);
  add(root, boxGeo(0.4, 0.2, 0.06), tail, -0.7, 1.0, -2.36, false);
  const head = glowMat('#fff6dc', 3);
  add(root, boxGeo(0.4, 0.18, 0.06), head, 0.7, 0.8, 2.36, false);
  add(root, boxGeo(0.4, 0.18, 0.06), head, -0.7, 0.8, 2.36, false);
  wheels(root, 0.42, 0.28, 0.98, [1.6, -1.5]);
  const out = base(root, bodyMat, tail);
  out.glows = [{ mat: head, intensity: 3 }];
  out.bars = sirenBars(root, 2.22, 1.5, 0.55, RED, BLUE, 0.8);
  return out;
}

function fireTruck(): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const bodyMat = body('#d11f2f', 0.45, 0.35);
  add(root, boxGeo(2.3, 0.6, 8.0), m.trim, 0, 0.7, 0);
  add(root, boxGeo(2.4, 1.7, 2.3), bodyMat, 0, 1.65, 2.8);
  add(root, boxGeo(2.2, 0.6, 0.1), m.glass, 0, 2.0, 3.98);
  add(root, boxGeo(2.5, 1.55, 5.1), bodyMat, 0, 1.55, -1.3);
  const stripe = new THREE.MeshStandardMaterial({ color: '#f4f6fb', roughness: 0.5 });
  for (const s of [1, -1]) add(root, boxGeo(0.05, 0.3, 7.4), stripe, s * 1.27, 1.45, 0.2, false);
  // Roof ladder + equipment.
  for (const s of [1, -1]) add(root, boxGeo(0.08, 0.1, 5.0), m.steel, s * 0.5, 2.42, -1.3);
  for (let i = 0; i < 6; i++) add(root, boxGeo(1.0, 0.06, 0.06), m.steel, 0, 2.42, -3.3 + i * 0.8, false);
  add(root, boxGeo(0.7, 0.4, 0.7), m.trim, 0, 2.5, 1.2);
  // White roof stripe on the cab for top-down readability.
  add(root, boxGeo(2.0, 0.03, 0.4), new THREE.MeshBasicMaterial({ color: '#f4f6fb' }), 0, 2.53, 2.9, false);
  const tail = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff2b45', emissiveIntensity: 2 });
  add(root, boxGeo(0.4, 0.2, 0.06), tail, 0.8, 1.0, -3.86, false);
  add(root, boxGeo(0.4, 0.2, 0.06), tail, -0.8, 1.0, -3.86, false);
  const head = glowMat('#fff6dc', 3);
  add(root, boxGeo(0.4, 0.18, 0.06), head, 0.8, 1.0, 3.98, false);
  add(root, boxGeo(0.4, 0.18, 0.06), head, -0.8, 1.0, 3.98, false);
  wheels(root, 0.55, 0.34, 1.12, [2.8, -0.6, -2.6]);
  const out = base(root, bodyMat, tail);
  out.glows = [{ mat: head, intensity: 3 }];
  out.bars = sirenBars(root, 2.58, 3.0, 0.7, RED, new THREE.Color('#ffffff'), 0.9);
  return out;
}

// ------------------------------------------------------------------------------------- buses

function windowBand(root: THREE.Object3D, y: number, len: number, halfWid: number, z: number): void {
  const m = mats();
  for (const s of [1, -1]) add(root, boxGeo(0.05, 0.85, len), m.glass, s * (halfWid + 0.01), y, z, false);
}

function cityBus(): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const bodyMat = body('#1f8fff', 0.4, 0.3);
  add(root, boxGeo(2.6, 2.5, 10.4), bodyMat, 0, 1.8, 0);
  add(root, boxGeo(2.4, 0.14, 9.9), m.white, 0, 3.1, 0); // pale roof
  add(root, boxGeo(1.4, 0.3, 1.2), m.steel, 0, 3.3, -2.5);
  add(root, boxGeo(1.4, 0.3, 1.2), m.steel, 0, 3.3, 1.2);
  windowBand(root, 2.35, 9.2, 1.3, -0.3);
  add(root, boxGeo(2.3, 0.9, 0.06), m.glass, 0, 2.3, 5.2, false); // windscreen
  const sign = glowMat('#ffb02e', 3);
  add(root, boxGeo(1.8, 0.28, 0.06), sign, 0, 2.95, 5.22, false);
  add(root, boxGeo(2.62, 0.3, 10.2), m.white, 0, 0.95, 0, false); // lower stripe
  const tail = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff2b45', emissiveIntensity: 2 });
  add(root, boxGeo(0.5, 0.22, 0.06), tail, 0.9, 1.1, -5.22, false);
  add(root, boxGeo(0.5, 0.22, 0.06), tail, -0.9, 1.1, -5.22, false);
  const head = glowMat('#fff6dc', 3);
  add(root, boxGeo(0.4, 0.2, 0.06), head, 0.9, 1.0, 5.22, false);
  add(root, boxGeo(0.4, 0.2, 0.06), head, -0.9, 1.0, 5.22, false);
  wheels(root, 0.5, 0.3, 1.2, [3.4, -3.3]);
  const out = base(root, bodyMat, tail);
  out.glows = [{ mat: head, intensity: 3 }, { mat: sign, intensity: 3 }];
  return out;
}

function schoolBus(): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const bodyMat = body('#f5be1b', 0.45, 0.2);
  add(root, boxGeo(2.5, 2.3, 8.8), bodyMat, 0, 1.7, -0.3);
  add(root, boxGeo(2.3, 1.3, 1.3), bodyMat, 0, 1.15, 4.6); // hood
  windowBand(root, 2.2, 7.6, 1.25, -0.4);
  add(root, boxGeo(2.1, 0.8, 0.06), m.glass, 0, 2.0, 4.0, false);
  for (const s of [1, -1]) add(root, boxGeo(0.05, 0.12, 8.8), m.black, s * 1.26, 1.45, -0.3, false);
  add(root, boxGeo(2.52, 0.1, 8.8), m.black, 0, 2.86, -0.3, false); // roof trim
  // Flashers: red lights strobing while the arm is out.
  const ma = new THREE.MeshBasicMaterial({ color: RED.clone().multiplyScalar(BAR_DIM) });
  const mb = new THREE.MeshBasicMaterial({ color: RED.clone().multiplyScalar(BAR_DIM) });
  add(root, boxGeo(0.5, 0.14, 0.16), ma, 0.8, 2.95, 3.9, false);
  add(root, boxGeo(0.5, 0.14, 0.16), mb, -0.8, 2.95, 3.9, false);
  add(root, boxGeo(0.5, 0.14, 0.16), ma, 0.8, 2.95, -4.4, false);
  add(root, boxGeo(0.5, 0.14, 0.16), mb, -0.8, 2.95, -4.4, false);
  // Fold-out stop arm on the left side.
  const arm = new THREE.Group();
  const disk = new THREE.Mesh(
    new THREE.CylinderGeometry(0.42, 0.42, 0.05, 8).rotateZ(Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: RED.clone().multiplyScalar(3) }),
  );
  disk.position.set(0.5, 0, 0);
  const pole = new THREE.Mesh(boxGeo(0.5, 0.06, 0.06), m.black);
  pole.position.set(0.15, -0.2, 0);
  arm.add(disk, pole);
  arm.position.set(1.28, 2.0, 1.4);
  arm.visible = false;
  root.add(arm);
  const tail = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff2b45', emissiveIntensity: 2 });
  add(root, boxGeo(0.4, 0.2, 0.06), tail, 0.9, 1.0, -4.72, false);
  add(root, boxGeo(0.4, 0.2, 0.06), tail, -0.9, 1.0, -4.72, false);
  const head = glowMat('#fff6dc', 3);
  add(root, boxGeo(0.35, 0.18, 0.06), head, 0.8, 0.9, 5.27, false);
  add(root, boxGeo(0.35, 0.18, 0.06), head, -0.8, 0.9, 5.27, false);
  wheels(root, 0.5, 0.3, 1.18, [3.3, -3.0]);
  const out = base(root, bodyMat, tail);
  out.glows = [{ mat: head, intensity: 3 }];
  out.bars = { a: ma, b: mb, colorA: RED.clone(), colorB: RED.clone() };
  out.stopArm = arm;
  return out;
}

// ------------------------------------------------------------------------------- two-wheelers

function motorbike(colorIndex: number): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const riderColor = new THREE.Color(RIDER_COLORS[colorIndex % RIDER_COLORS.length]!);
  const bodyMat = body(COUPE_COLORS[colorIndex % COUPE_COLORS.length]!, 0.3, 0.6);
  const g = wheelGeo(0.34, 0.14);
  add(root, g, m.tire, 0, 0.34, 0.62);
  add(root, g, m.tire, 0, 0.34, -0.62);
  add(root, boxGeo(0.2, 0.3, 1.2), m.trim, 0, 0.58, 0);
  add(root, boxGeo(0.3, 0.26, 0.55), bodyMat, 0, 0.86, 0.15);
  add(root, boxGeo(0.28, 0.1, 0.55), m.black, 0, 0.84, -0.4);
  add(root, boxGeo(0.5, 0.05, 0.05), m.steel, 0, 1.08, 0.4);
  const head = glowMat('#fff6dc', 3);
  add(root, boxGeo(0.16, 0.14, 0.05), head, 0, 0.92, 0.88, false);
  const tail = new THREE.MeshStandardMaterial({ color: '#300', emissive: '#ff2b45', emissiveIntensity: 2 });
  add(root, boxGeo(0.14, 0.08, 0.05), tail, 0, 0.8, -0.82, false);
  const rider = riderFigure(riderColor, 1);
  rider.position.set(0, 0.62, -0.12);
  root.add(rider);
  const out = base(root, bodyMat, tail);
  out.glows = [{ mat: head, intensity: 3 }];
  out.rider = rider;
  out.riderColor = riderColor;
  return out;
}

function bicycle(colorIndex: number): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const riderColor = new THREE.Color(RIDER_COLORS[colorIndex % RIDER_COLORS.length]!);
  const bodyMat = body(COUPE_COLORS[(colorIndex + 3) % COUPE_COLORS.length]!, 0.4, 0.4);
  const wheel = new THREE.TorusGeometry(0.32, 0.03, 6, 18).rotateY(Math.PI / 2);
  add(root, wheel, m.tire, 0, 0.35, 0.55);
  add(root, wheel, m.tire, 0, 0.35, -0.5);
  add(root, boxGeo(0.04, 0.04, 0.95), bodyMat, 0, 0.62, 0.02);
  add(root, boxGeo(0.04, 0.5, 0.04), bodyMat, 0, 0.6, 0.38);
  add(root, boxGeo(0.4, 0.04, 0.04), m.steel, 0, 0.98, 0.4);
  const rider = riderFigure(riderColor, 0.9);
  rider.position.set(0, 0.42, -0.1);
  root.add(rider);
  const out = base(root, bodyMat, null);
  out.rider = rider;
  out.riderColor = riderColor;
  out.headlights = false;
  return out;
}

function scooter(colorIndex: number): VehicleVisual {
  const root = new THREE.Group();
  const m = mats();
  const riderColor = new THREE.Color(RIDER_COLORS[(colorIndex + 2) % RIDER_COLORS.length]!);
  const bodyMat = body('#e9edf7', 0.35, 0.5);
  const g = wheelGeo(0.14, 0.08);
  add(root, g, m.tire, 0, 0.14, 0.42);
  add(root, g, m.tire, 0, 0.14, -0.4);
  add(root, boxGeo(0.24, 0.06, 0.86), bodyMat, 0, 0.2, 0);
  const stem = add(root, boxGeo(0.05, 0.95, 0.05), m.steel, 0, 0.7, 0.4);
  stem.rotation.x = -0.15;
  add(root, boxGeo(0.46, 0.05, 0.05), m.black, 0, 1.15, 0.33);
  const neon = glowMat('#38f2ff', 4);
  add(root, boxGeo(0.28, 0.03, 0.9), neon, 0, 0.14, 0, false);
  const rider = riderFigure(riderColor, 0.92);
  rider.position.set(0, 0.2, -0.1);
  rider.children[0]!.rotation.x = 0.1; // stands upright
  root.add(rider);
  const out = base(root, bodyMat, null);
  out.glows = [{ mat: neon, intensity: 4 }];
  out.rider = rider;
  out.riderColor = riderColor;
  out.headlights = false;
  return out;
}

export function buildVehicle(arch: Archetype, colorIndex: number): VehicleVisual {
  switch (arch.id) {
    case 'sedan':
    case 'coupe':
    case 'police':
      return carBased(arch, colorIndex);
    case 'ambulance':
      return ambulance();
    case 'firetruck':
      return fireTruck();
    case 'bus':
      return cityBus();
    case 'schoolbus':
      return schoolBus();
    case 'motorbike':
      return motorbike(colorIndex);
    case 'bicycle':
      return bicycle(colorIndex);
    case 'scooter':
      return scooter(colorIndex);
  }
}

/** Strobe a siren bar pair: red/blue (or whatever colors it was built with) in quick alternation. */
export function strobeBars(bars: SirenBars, t: number, on: boolean): void {
  if (!on) {
    bars.a.color.copy(bars.colorA).multiplyScalar(BAR_DIM);
    bars.b.color.copy(bars.colorB).multiplyScalar(BAR_DIM);
    return;
  }
  const phase = Math.floor(t * 8) % 2 === 0;
  bars.a.color.copy(bars.colorA).multiplyScalar(phase ? 6 : BAR_DIM);
  bars.b.color.copy(bars.colorB).multiplyScalar(phase ? BAR_DIM : 6);
}

export { AMBER as HAZARD_AMBER };
