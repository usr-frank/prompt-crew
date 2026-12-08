import type * as THREE from 'three';
import type { CameraRig } from '../engine/CameraRig';
import type { Input } from '../engine/Input';
import type { City } from '../world/City';
import type { Signals } from '../world/Signals';
import type { PropSystem } from '../world/Props';
import type { Traffic } from '../vehicles/Traffic';
import type { Player } from '../player/Player';
import type { Pedestrians } from '../peds/Pedestrians';
import type { Police } from '../police/Police';
import type { Projectiles } from '../combat/Projectiles';
import type { Effects } from '../fx/Effects';
import type { TimeOfDay } from '../world/TimeOfDay';
import type { Driving } from '../vehicles/Driving';
import type { GameAudio } from '../audio/GameAudio';
import type { Heat } from './Heat';

export interface ChaosStats {
  propsWrecked: number;
  carsWrecked: number;
  exploitsFired: number;
  pedsStunned: number;
  cruisersWrecked: number;
  score: number;
}

/**
 * Shared handle every gameplay system receives. Import with `import type` only, so modules
 * never depend on each other at runtime through this file.
 */
export interface GameContext {
  scene: THREE.Scene;
  input: Input;
  cameraRig: CameraRig;
  city: City;
  signals: Signals;
  props: PropSystem;
  traffic: Traffic;
  peds: Pedestrians;
  police: Police;
  player: Player;
  projectiles: Projectiles;
  fx: Effects;
  heat: Heat;
  clock: TimeOfDay;
  driving: Driving;
  audio: GameAudio;
  stats: ChaosStats;
  /** Seconds since the session started (simulation time). */
  time: number;
}
