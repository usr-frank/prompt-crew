import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';

/** Fixed simulation step (seconds). 120 Hz keeps motion smooth on both 60 Hz and 120 Hz displays. */
export const SIM_STEP = 1 / 120;
const MAX_STEPS_PER_FRAME = 12;

export const SKY_COLOR = 0x0b0f1a;

/**
 * Desktop-first framing: the camera is tuned for a 16:9 widescreen viewport. Narrower windows
 * (16:10, 4:3) widen the vertical FOV so the horizontal playfield matches 16:9; wider windows
 * (21:9 ultrawide) keep the 16:9 vertical FOV and simply reveal more of the street.
 */
export const DESIGN_ASPECT = 16 / 9;
const DESIGN_VFOV = 36;
const DESIGN_HFOV_TAN = Math.tan(THREE.MathUtils.degToRad(DESIGN_VFOV) / 2) * DESIGN_ASPECT;

/**
 * Owns the WebGL renderer, scene, camera, post-processing chain and the main loop.
 * Gameplay code never touches requestAnimationFrame directly.
 */
export class Engine {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera: THREE.PerspectiveCamera;
  private readonly composer: EffectComposer;
  private readonly bloom: UnrealBloomPass;
  private running = false;

  constructor(private readonly container: HTMLElement) {
    this.renderer = new THREE.WebGLRenderer({ antialias: false, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(container.clientWidth, container.clientHeight);
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.1;
    container.appendChild(this.renderer.domElement);

    this.scene.background = new THREE.Color(SKY_COLOR);
    this.scene.fog = new THREE.Fog(SKY_COLOR, 60, 140);

    this.camera = new THREE.PerspectiveCamera(DESIGN_VFOV, this.aspect, 0.5, 400);

    // HDR multisampled target so emissive values > 1 drive the bloom and edges stay crisp.
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    this.composer = new EffectComposer(this.renderer, target);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.bloom = new UnrealBloomPass(new THREE.Vector2(1, 1), 0.5, 0.15, 0.9);
    this.composer.addPass(this.bloom);
    this.composer.addPass(new OutputPass());

    this.resize();
    window.addEventListener('resize', () => this.resize());
  }

  /** Tone-mapping exposure and bloom strength (driven by the time of day). */
  setLook(exposure: number, bloom: number): void {
    this.renderer.toneMappingExposure = exposure;
    this.bloom.strength = bloom;
  }

  get aspect(): number {
    return this.container.clientWidth / Math.max(1, this.container.clientHeight);
  }

  get canvas(): HTMLCanvasElement {
    return this.renderer.domElement;
  }

  private resize(): void {
    const w = this.container.clientWidth;
    const h = this.container.clientHeight;
    this.renderer.setSize(w, h);
    this.composer.setPixelRatio(this.renderer.getPixelRatio());
    this.composer.setSize(w, h);
    this.bloom.resolution.set(w, h);
    const aspect = this.aspect;
    this.camera.aspect = aspect;
    this.camera.fov = aspect >= DESIGN_ASPECT
      ? DESIGN_VFOV
      : THREE.MathUtils.radToDeg(2 * Math.atan(DESIGN_HFOV_TAN / aspect));
    this.camera.updateProjectionMatrix();
  }

  /**
   * Start the loop. `step` runs at a fixed SIM_STEP; `frame` runs once per rendered frame
   * with the real (clamped) frame delta, right before rendering.
   */
  start(step: (dt: number) => void, frame: (dt: number) => void): void {
    if (this.running) return;
    this.running = true;
    let last = performance.now();
    let acc = 0;

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.1);
      last = now;
      acc += dt;
      let steps = 0;
      while (acc >= SIM_STEP && steps < MAX_STEPS_PER_FRAME) {
        step(SIM_STEP);
        acc -= SIM_STEP;
        steps++;
      }
      if (steps === MAX_STEPS_PER_FRAME) acc = 0; // drop time rather than spiral
      frame(dt);
      this.composer.render();
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}
