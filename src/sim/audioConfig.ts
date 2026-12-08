/**
 * Audio tuning. Everything is synthesized with Web Audio (no sample files): clean, modern, no
 * retro chip sounds. Distances in meters, levels are linear gains.
 */

export type SoundId =
  | 'shot'
  | 'overShot'
  | 'copShot'
  | 'explosion'
  | 'crash'
  | 'hit'
  | 'ricochet'
  | 'horn'
  | 'dash'
  | 'hijack'
  | 'pedHit'
  | 'heatUp'
  | 'bust'
  | 'gridlock'
  | 'overcharge'
  | 'droneSpawn'
  | 'pulse'
  | 'thud';

export const AUDIO = {
  master: 0.85,
  /** Per-bus levels. */
  bus: { sfx: 0.9, vehicles: 0.65, sirens: 0.36, ambience: 0.6, ui: 0.7 },
  /** Positional falloff: full volume inside `ref`, fading to silence at `max`. */
  ref: 8,
  max: 70,
  rolloff: 1.3,
  /** Pan width: this many meters to the side = hard pan. */
  panRange: 22,
  /** Cap on simultaneously sounding one-shots; quieter ones are dropped first. */
  maxOneShots: 26,
  /** Minimum seconds between two plays of the same sound (stops machine-gun stacking). */
  cooldown: {
    shot: 0.04, overShot: 0.03, copShot: 0.06, explosion: 0.05, crash: 0.12, hit: 0.05, ricochet: 0.06,
    horn: 0.3, dash: 0.15, hijack: 0.3, pedHit: 0.08, heatUp: 0.5, bust: 1, gridlock: 0.5, overcharge: 0.5,
    droneSpawn: 0.5, pulse: 0.3, thud: 0.08,
  } satisfies Record<SoundId, number>,
  /** How many sirens are heard at once (the nearest ones). */
  sirenVoices: 3,
  /** Sirens fade out beyond this distance. */
  sirenRange: 90,
  /** Persisted mute flag. */
  storageKey: 'prompt-crew.muted',
} as const;
