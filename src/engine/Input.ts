import * as THREE from 'three';

/** Keys whose default browser behaviour (scrolling etc.) we suppress. */
const GAME_KEYS = new Set([
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space', 'ShiftLeft', 'ShiftRight',
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  // Prompt Exploit hotkeys: number row and numpad.
  ...Array.from({ length: 9 }, (_, i) => [`Digit${i + 1}`, `Numpad${i + 1}`]).flat(),
]);

/**
 * Polled keyboard + mouse state. `wasPressed` is edge-triggered and stays true until
 * `endStep()` is called after a simulation step has consumed it.
 */
export class Input {
  private readonly down = new Set<string>();
  private readonly pressed = new Set<string>();
  /** Pointer position in normalized device coordinates (-1..1). */
  readonly pointer = new THREE.Vector2();
  hasPointer = false;
  firing = false;

  constructor(target: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (GAME_KEYS.has(e.code)) e.preventDefault();
      if (!this.down.has(e.code)) this.pressed.add(e.code);
      this.down.add(e.code);
    });
    window.addEventListener('keyup', (e) => this.down.delete(e.code));
    window.addEventListener('blur', () => {
      this.down.clear();
      this.firing = false;
    });

    target.addEventListener('pointermove', (e) => {
      const r = target.getBoundingClientRect();
      this.pointer.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      this.hasPointer = true;
    });
    target.addEventListener('pointerleave', () => {
      this.hasPointer = false;
      this.firing = false;
    });
    target.addEventListener('pointerdown', (e) => {
      if (e.button === 0) this.firing = true;
      target.setPointerCapture(e.pointerId);
    });
    target.addEventListener('pointerup', (e) => {
      if (e.button === 0) this.firing = false;
    });
    target.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  isDown(...codes: string[]): boolean {
    return codes.some((c) => this.down.has(c));
  }

  wasPressed(...codes: string[]): boolean {
    return codes.some((c) => this.pressed.has(c));
  }

  anyPressed(): boolean {
    return this.pressed.size > 0 || this.firing;
  }

  endStep(): void {
    this.pressed.clear();
  }
}
