/** Heat needed per level; 5 levels → 0..100. */
const PER_LEVEL = 20;
const COOLDOWN_DELAY = 4; // seconds of calm before heat starts decaying
const DECAY_PER_SEC = 3.5;

export const HEAT_LABELS = [
  'Off the grid',
  'Noticed',
  'Patrols alerted',
  'Tactical units inbound',
  'Drone net locked on',
  'Citywide lockdown',
] as const;

/**
 * Heat escalation: crimes and exploits add heat, laying low lets it decay.
 * Police dispatch keys off `level`; tactical units and drone nets are still to come.
 */
export class Heat {
  value = 0;
  private calm = 0;

  get level(): number {
    return Math.min(5, Math.floor(this.value / PER_LEVEL));
  }

  get label(): string {
    return HEAT_LABELS[this.level]!;
  }

  /** Progress within the current level, 0..1. */
  get levelProgress(): number {
    return this.level >= 5 ? 1 : (this.value % PER_LEVEL) / PER_LEVEL;
  }

  add(amount: number): void {
    this.value = Math.min(100, this.value + amount);
    this.calm = 0;
  }

  /** Keep heat from cooling this step (someone still has eyes on the crew). */
  hold(): void {
    this.calm = 0;
  }

  /** Wipe the wanted level (busted / reset). */
  clear(): void {
    this.value = 0;
    this.calm = 0;
  }

  update(dt: number): void {
    this.calm += dt;
    if (this.calm > COOLDOWN_DELAY) this.value = Math.max(0, this.value - DECAY_PER_SEC * dt);
  }
}
