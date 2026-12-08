import * as THREE from 'three';
import type { AABB } from '../engine/collision';
import { aabbFromCenter } from '../engine/collision';
import { Rng } from '../engine/random';
import { BUILD_EDGE, CITY_HALF, LANE_WIDTH, ROAD_HALF, SIDEWALK_Y, STOP_LINE } from './layout';
import { POSTER_HEIGHT, POSTER_VARIANTS, POSTER_WIDTH, posterMaterial } from './Posters';
import { FACADE_TILE_M, makeFacade } from './textures';
import { art } from './ArtAssets';

const NEON = ['#38f2ff', '#ff3dbb', '#7c5cff', '#ffb02e', '#3dffa2'] as const;
const LAMP_COLOR = new THREE.Color('#ffc98a');

export interface Building {
  box: AABB;
  height: number;
}

export interface StreetLamp {
  light: THREE.PointLight;
  baseIntensity: number;
  bulb: THREE.Mesh;
}

/** Positions (x, z) of lamps that get a real point light; kept small for forward-rendering cost. */
const LAMP_SPOTS: ReadonlyArray<readonly [number, number, 'x' | 'z']> = [
  [8, -18, 'z'], [-8, 18, 'z'], [8, 42, 'z'], [-8, -42, 'z'],
  [18, 8, 'x'], [-18, -8, 'x'], [42, -8, 'x'], [-42, 8, 'x'],
];

const ROOF_TILE_M = 6; // one rooftop texture repeat covers this many meters

const hdr = (hex: string, k: number) => new THREE.Color(hex).multiplyScalar(k);

/**
 * Builds the static city block: ground, roads + markings, sidewalks, extruded buildings with
 * procedural facades and neon trims, and street lamps. Exposes building colliders.
 */
export class City {
  readonly group = new THREE.Group();
  readonly buildings: Building[] = [];
  readonly colliders: AABB[] = [];
  /** Lamp-post footprints (also in `colliders`), for things that only need to dodge poles. */
  readonly poles: AABB[] = [];
  readonly lamps: StreetLamp[] = [];
  private readonly facadeMats: THREE.MeshStandardMaterial[] = [];
  private readonly neonMats: { mat: THREE.MeshBasicMaterial; base: THREE.Color }[] = [];
  private readonly rng = new Rng(7);
  /** Separate stream so adding posters never changes the building layout. */
  private readonly posterRng = new Rng(321);
  private readonly pulseColor = new THREE.Color('#ff3b3b');
  private readonly white = new THREE.Color(1, 1, 1);
  private bulbMat: THREE.MeshBasicMaterial | null = null;
  /** Extra lamp-glow materials (kit lamp heads, fake light pools) that follow the street lamps. */
  private readonly lampGlows: { mat: THREE.MeshBasicMaterial; base: THREE.Color }[] = [];
  /** Facade posters (centre, wall normal) so street dressing can keep clear of them. */
  readonly posters: { x: number; z: number; nx: number; nz: number }[] = [];
  /** Rooftop boxes per building (centre + radius) so kit clutter doesn't overlap them. */
  readonly roofClutter: { x: number; z: number; r: number }[] = [];
  /** Procedural lamp-post meshes; the street kit swaps them for the Blender model. */
  readonly lampPosts: { group: THREE.Group; x: number; z: number; rotY: number }[] = [];
  private nightK = 0.8;
  private pulseK = 0;
  private pulseFlicker = 1;

  constructor(scene: THREE.Scene) {
    this.buildGround();
    this.buildMarkings();
    this.buildBlocks();
    this.buildLamps();
    scene.add(this.group);
  }

  // ---------------------------------------------------------------------------------------------
  // Ground, roads, sidewalks

  private buildGround(): void {
    // Gemini asphalt tile (10 m per repeat), darkened and cooled so the neon still pops.
    const asphalt = art().asphalt.clone();
    asphalt.needsUpdate = true;
    asphalt.repeat.set(40, 40);
    const ground = new THREE.Mesh(
      new THREE.PlaneGeometry(400, 400),
      new THREE.MeshStandardMaterial({ map: asphalt, color: '#7d869c', roughness: 0.9, metalness: 0.05 }),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.receiveShadow = true;
    this.group.add(ground);

    // Four raised sidewalk/lot slabs, one per quadrant.
    // Gemini paving tile: four slabs per repeat (3 m).
    const pave = art().sidewalk.clone();
    pave.needsUpdate = true;
    const size = CITY_HALF + 30 - ROAD_HALF;
    pave.repeat.set(size / 3, size / 3);
    const slabMat = new THREE.MeshStandardMaterial({ map: pave, roughness: 0.85, color: '#aeb6c8' });
    const curbMat = new THREE.MeshStandardMaterial({ color: '#8d93a3', roughness: 0.7 });
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const slab = new THREE.Mesh(new THREE.BoxGeometry(size, SIDEWALK_Y, size), [curbMat, curbMat, slabMat, curbMat, curbMat, curbMat]);
        slab.position.set(sx * (ROAD_HALF + size / 2), SIDEWALK_Y / 2, sz * (ROAD_HALF + size / 2));
        slab.receiveShadow = true;
        this.group.add(slab);
      }
    }
  }

  private buildMarkings(): void {
    const white = new THREE.MeshStandardMaterial({ color: '#e8ebf2', roughness: 0.6 });
    const yellow = new THREE.MeshStandardMaterial({ color: '#f2c23a', roughness: 0.6 });
    const plane = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const whites: THREE.Matrix4[] = [];
    const yellows: THREE.Matrix4[] = [];
    const m = (x: number, z: number, sx: number, sz: number) =>
      new THREE.Matrix4().compose(new THREE.Vector3(x, 0.015, z), new THREE.Quaternion(), new THREE.Vector3(sx, 1, sz));

    // Place a mark given (along, cross) coordinates on an axis.
    const put = (list: THREE.Matrix4[], axis: 'x' | 'z', along: number, cross: number, lenAlong: number, lenCross: number) => {
      list.push(axis === 'z' ? m(cross, along, lenCross, lenAlong) : m(along, cross, lenAlong, lenCross));
    };

    const start = ROAD_HALF + 4;
    const len = CITY_HALF + 30 - start;
    for (const axis of ['x', 'z'] as const) {
      for (const side of [-1, 1]) {
        const mid = side * (start + len / 2);
        // Double yellow centre line.
        put(yellows, axis, mid, 0.18, len, 0.12);
        put(yellows, axis, mid, -0.18, len, 0.12);
        // Dashed lane dividers.
        for (let a = start + 1; a < start + len; a += 6) {
          put(whites, axis, side * (a + 1.5), LANE_WIDTH, 3, 0.14);
          put(whites, axis, side * (a + 1.5), -LANE_WIDTH, 3, 0.14);
        }
        // Zebra crosswalk.
        for (let c = -ROAD_HALF + 0.7; c < ROAD_HALF - 0.4; c += 1.2) {
          put(whites, axis, side * 9.3, c, 2.8, 0.6);
        }
        // Stop line on the approach lanes (right-hand traffic).
        const crossSign = axis === 'z' ? side : -side;
        put(whites, axis, side * (STOP_LINE - 0.1), crossSign * ROAD_HALF * 0.5, 0.4, ROAD_HALF);
      }
    }

    for (const [mat, list] of [[white, whites], [yellow, yellows]] as const) {
      const inst = new THREE.InstancedMesh(plane, mat, list.length);
      list.forEach((mx, i) => inst.setMatrixAt(i, mx));
      inst.receiveShadow = true;
      this.group.add(inst);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Buildings

  private buildBlocks(): void {
    const families = [
      makeFacade(11, '#2b3140', '#3a4256', ['#ffd29a', '#ffb867', '#fff1d6'], 0.38),
      makeFacade(23, '#3a3238', '#4c4148', ['#9fe8ff', '#c4f1ff', '#ffffff'], 0.3),
      makeFacade(37, '#20242c', '#30353f', ['#ff9de6', '#b49cff', '#9fe8ff'], 0.26),
    ];
    for (const f of families) {
      this.facadeMats.push(
        new THREE.MeshStandardMaterial({
          map: f.map,
          emissiveMap: f.emissiveMap,
          emissive: 0xffffff,
          emissiveIntensity: 1.5,
          roughness: 0.78,
          metalness: 0.15,
        }),
      );
    }
    // Gemini rooftop tile; UVs are world-scaled per building in remapFacadeUVs.
    const roofMat = new THREE.MeshStandardMaterial({ map: art().rooftop, color: '#6f7688', roughness: 0.95 });
    const roofDetailMat = new THREE.MeshStandardMaterial({ color: '#4a5060', roughness: 0.6, metalness: 0.4 });

    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        // North blocks (sz < 0) sit "behind" the action on screen, so they may tower;
        // south blocks stay lower so they never hide the player from the angled camera.
        const maxH = sz < 0 ? 30 : 11;
        let u = BUILD_EDGE;
        while (u < CITY_HALF - 6) {
          const w = this.rng.range(9, 15);
          let v = BUILD_EDGE;
          while (v < CITY_HALF - 6) {
            const d = this.rng.range(9, 15);
            const frontage = u === BUILD_EDGE || v === BUILD_EDGE;
            if (frontage || this.rng.chance(0.82)) {
              const inset = this.rng.range(0.4, 1.4);
              const bw = w - inset;
              const bd = d - inset;
              const h = frontage ? this.rng.range(7, maxH) : this.rng.range(6, maxH + 6);
              const cx = sx * (u + inset * 0.5 + bw / 2);
              const cz = sz * (v + inset * 0.5 + bd / 2);
              this.addBuilding(cx, cz, bw, bd, h, roofMat, roofDetailMat, frontage);
            }
            v += d + this.rng.range(1.6, 3.2);
          }
          u += w + this.rng.range(1.6, 3.2);
        }
      }
    }
  }

  private addBuilding(
    cx: number, cz: number, w: number, d: number, h: number,
    roofMat: THREE.Material, detailMat: THREE.Material, frontage: boolean,
  ): void {
    const geo = new THREE.BoxGeometry(w, h, d);
    this.remapFacadeUVs(geo, w, h, d);
    const facade = this.rng.pick(this.facadeMats);
    const mesh = new THREE.Mesh(geo, [facade, facade, roofMat, roofMat, facade, facade]);
    mesh.position.set(cx, SIDEWALK_Y + h / 2, cz);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);

    const top = SIDEWALK_Y + h;
    // Rooftop clutter: AC units, vents, water tanks.
    const n = this.rng.int(1, 4);
    for (let i = 0; i < n; i++) {
      const s = this.rng.range(1.2, 2.6);
      const box = new THREE.Mesh(new THREE.BoxGeometry(s, this.rng.range(0.6, 1.6), s * this.rng.range(0.6, 1.4)), detailMat);
      box.position.set(cx + this.rng.range(-w / 2 + 1.5, w / 2 - 1.5), top + 0.4, cz + this.rng.range(-d / 2 + 1.5, d / 2 - 1.5));
      this.roofClutter.push({ x: box.position.x, z: box.position.z, r: s * 0.75 });
      box.castShadow = true;
      box.receiveShadow = true;
      this.group.add(box);
    }

    // Neon roof trim on some buildings.
    if (this.rng.chance(0.4)) {
      const base = hdr(this.rng.pick(NEON), 1.2);
      const mat = new THREE.MeshBasicMaterial({ color: base.clone() });
      this.neonMats.push({ mat, base });
      const t = 0.18;
      for (const [ox, oz, lw, ld] of [[0, d / 2, w, t], [0, -d / 2, w, t], [w / 2, 0, t, d], [-w / 2, 0, t, d]] as const) {
        const strip = new THREE.Mesh(new THREE.BoxGeometry(lw + t, t, ld + t), mat);
        strip.position.set(cx + ox, top + t / 2, cz + oz);
        this.group.add(strip);
      }
    }

    // Glowing storefront band facing the street on frontage buildings.
    if (frontage && this.rng.chance(0.65)) {
      const base = hdr(this.rng.pick(NEON), 1.25);
      const mat = new THREE.MeshBasicMaterial({ color: base.clone() });
      this.neonMats.push({ mat, base });
      const facingX = Math.abs(cx) - w / 2 <= BUILD_EDGE + 1;
      const facingZ = Math.abs(cz) - d / 2 <= BUILD_EDGE + 1;
      if (facingX) {
        const band = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.35, d * 0.8), mat);
        band.position.set(cx - Math.sign(cx) * (w / 2 + 0.06), SIDEWALK_Y + 3.2, cz);
        this.group.add(band);
      }
      if (facingZ) {
        const band = new THREE.Mesh(new THREE.BoxGeometry(w * 0.8, 0.35, 0.12), mat);
        band.position.set(cx, SIDEWALK_Y + 3.2, cz - Math.sign(cz) * (d / 2 + 0.06));
        this.group.add(band);
      }
    }

    if (frontage) this.addPosters(cx, cz, w, d, h);

    const box = aabbFromCenter(cx, cz, w / 2, d / 2);
    this.buildings.push({ box, height: h });
    this.colliders.push(box);
  }

  /** Street posters on the faces that front a road, above the storefront band. */
  private addPosters(cx: number, cz: number, w: number, d: number, h: number): void {
    const r = this.posterRng;
    const y = SIDEWALK_Y + 4.1 + POSTER_HEIGHT / 2; // bottom edge sits above the neon band
    if (h < y + POSTER_HEIGHT / 2 - SIDEWALK_Y + 0.8) return; // building too low for a poster

    const place = (x: number, z: number, rotY: number) => {
      const poster = new THREE.Mesh(new THREE.PlaneGeometry(POSTER_WIDTH, POSTER_HEIGHT), posterMaterial(r.int(0, POSTER_VARIANTS - 1)));
      poster.position.set(x, y, z);
      poster.rotation.y = rotY;
      poster.receiveShadow = true;
      this.group.add(poster);
      this.posters.push({ x, z, nx: Math.round(Math.sin(rotY)), nz: Math.round(Math.cos(rotY)) }); // plane faces +Z, rotated
    };

    if (Math.abs(cx) - w / 2 <= BUILD_EDGE + 1 && d > POSTER_WIDTH + 2 && r.chance(0.7)) {
      const s = Math.sign(cx);
      place(cx - s * (w / 2 + 0.04), cz + r.range(-d * 0.25, d * 0.25), -s * Math.PI / 2);
    }
    if (Math.abs(cz) - d / 2 <= BUILD_EDGE + 1 && w > POSTER_WIDTH + 2 && r.chance(0.7)) {
      const s = Math.sign(cz);
      place(cx + r.range(-w * 0.25, w * 0.25), cz - s * (d / 2 + 0.04), s > 0 ? Math.PI : 0);
    }
  }

  /** Scale box UVs to world meters so windows keep a constant size on every building. */
  private remapFacadeUVs(geo: THREE.BoxGeometry, w: number, h: number, d: number): void {
    const uv = geo.attributes.uv as THREE.BufferAttribute;
    const cell = 1 / 8;
    const offU = this.rng.int(0, 7) * cell;
    const offV = this.rng.int(0, 7) * cell;
    for (let face = 0; face < 6; face++) {
      if (face === 2) {
        // Roof: one tile per ROOF_TILE_M meters, random offset so neighbours don't match.
        const ru = this.rng.next();
        const rv = this.rng.next();
        for (let k = 0; k < 4; k++) {
          const i = face * 4 + k;
          uv.setXY(i, uv.getX(i) * (w / ROOF_TILE_M) + ru, uv.getY(i) * (d / ROOF_TILE_M) + rv);
        }
        continue;
      }
      if (face === 3) continue; // floor
      const span = face < 2 ? d : w;
      for (let k = 0; k < 4; k++) {
        const i = face * 4 + k;
        uv.setXY(i, uv.getX(i) * (span / FACADE_TILE_M) + offU, uv.getY(i) * (h / FACADE_TILE_M) + offV);
      }
    }
    uv.needsUpdate = true;
  }

  // ---------------------------------------------------------------------------------------------
  // Street lamps

  private buildLamps(): void {
    const poleMat = new THREE.MeshStandardMaterial({ color: '#2b2f38', roughness: 0.5, metalness: 0.6 });
    const bulbMat = new THREE.MeshBasicMaterial({ color: LAMP_COLOR.clone().multiplyScalar(4) });
    this.bulbMat = bulbMat;
    const poleGeo = new THREE.CylinderGeometry(0.09, 0.13, 6.4, 8);
    const armGeo = new THREE.BoxGeometry(0.08, 0.08, 1.8);
    const bulbGeo = new THREE.BoxGeometry(0.5, 0.12, 0.3);

    for (const [x, z, roadAxis] of LAMP_SPOTS) {
      const lamp = new THREE.Group();
      lamp.position.set(x, SIDEWALK_Y, z);
      // Arm points toward the road the lamp lights.
      const toRoad = roadAxis === 'z' ? new THREE.Vector3(-Math.sign(x), 0, 0) : new THREE.Vector3(0, 0, -Math.sign(z));
      lamp.rotation.y = Math.atan2(toRoad.x, toRoad.z);

      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 3.2;
      pole.castShadow = true;
      const arm = new THREE.Mesh(armGeo, poleMat);
      arm.position.set(0, 6.3, 0.85);
      arm.castShadow = true;
      const bulb = new THREE.Mesh(bulbGeo, bulbMat);
      bulb.position.set(0, 6.2, 1.6);
      lamp.add(pole, arm, bulb);
      this.group.add(lamp);
      this.lampPosts.push({ group: lamp, x, z, rotY: lamp.rotation.y });

      const light = new THREE.PointLight(LAMP_COLOR, 70, 26, 1.6);
      light.position.set(x + toRoad.x * 1.6, SIDEWALK_Y + 5.8, z + toRoad.z * 1.6);
      this.group.add(light);
      this.lamps.push({ light, baseIntensity: light.intensity, bulb });
      const footprint = aabbFromCenter(x, z, 0.2, 0.2);
      this.colliders.push(footprint);
      this.poles.push(footprint);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Runtime effects

  /** Hook extra emissive materials into the night / grid-pulse lighting: neon brightens after dark,
   *  lamp glows switch on with the street lamps. */
  registerGlow(mat: THREE.MeshBasicMaterial, base: THREE.Color, kind: 'neon' | 'lamp'): void {
    if (kind === 'neon') this.neonMats.push({ mat, base });
    else this.lampGlows.push({ mat, base });
    this.applyLights();
  }

  /** Night level 0..1: windows light up, neon brightens and street lamps switch on as it grows. */
  setNight(k: number): void {
    this.nightK = k;
    this.applyLights();
  }

  /**
   * Grid pulse used by the gridlock exploit: 0 = normal, 1 = full red surge through
   * windows, neon and lamps. `flicker` adds a strobe.
   */
  setGridPulse(k: number, flicker: number): void {
    this.pulseK = k;
    this.pulseFlicker = flicker;
    this.applyLights();
  }

  /** Combine the time-of-day level with the grid pulse into window / neon / lamp output. */
  private applyLights(): void {
    const k = this.pulseK;
    const flicker = this.pulseFlicker;
    const night = this.nightK;
    const windows = 0.06 + 0.94 * smoothstep(0.25, 0.85, night); // a few lit offices even by day
    const neon = 0.3 + 0.7 * smoothstep(0.1, 0.8, night);
    const lamps = smoothstep(0.2, 0.8, night);

    const intensity = 1.5 * windows + k * 1.6 * flicker;
    for (const m of this.facadeMats) {
      m.emissive.copy(this.white).lerp(this.pulseColor, k);
      m.emissiveIntensity = intensity;
    }
    for (const n of this.neonMats) {
      n.mat.color.copy(n.base).multiplyScalar(neon).lerp(this.pulseColor, k).multiplyScalar(1 + k * flicker);
    }
    for (const l of this.lamps) {
      l.light.intensity = l.baseIntensity * lamps * (1 - k * 0.6 + k * 0.6 * flicker);
      l.light.color.copy(LAMP_COLOR).lerp(this.pulseColor, k * 0.6);
    }
    this.bulbMat?.color.copy(LAMP_COLOR).multiplyScalar(0.4 + 3.6 * lamps);
    for (const g of this.lampGlows) g.mat.color.copy(g.base).multiplyScalar(0.1 + 0.9 * lamps).lerp(this.pulseColor, k * 0.5);
  }
}

const smoothstep = (e0: number, e1: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
