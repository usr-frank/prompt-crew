/**
 * Single source of truth for traffic tuning: vehicle archetypes, spawn weights, driver
 * personalities and AI timing. Gameplay code reads these; nothing here touches the scene.
 * Distances are meters, speeds m/s, times seconds.
 */

export type ArchetypeId =
  | 'sedan'
  | 'coupe'
  | 'police'
  | 'ambulance'
  | 'firetruck'
  | 'bus'
  | 'schoolbus'
  | 'motorbike'
  | 'bicycle'
  | 'scooter';

export type PersonalityId = 'cautious' | 'aggressive' | 'panicky';

/** Where in the road cross-section a vehicle class travels. */
export type LaneKind = 'main' | 'edge';

export interface BusStopRule {
  /** Distance along the lane (in travel direction, 0 = intersection) where the vehicle halts. */
  s: number;
  dwell: readonly [number, number];
  /** School buses deploy a stop arm and hold cars in both lanes. */
  stopArm: boolean;
}

export interface Archetype {
  id: ArchetypeId;
  label: string;
  /** Half length / half width of the footprint (also the hit box). */
  halfLen: number;
  halfWid: number;
  /** Relative mass: scales ram damage and how much speed survives an impact. */
  mass: number;
  /** Cruise speed before personality multipliers. */
  cruise: number;
  accel: number;
  brake: number;
  /** Max lateral speed while changing lane or pulling over; lower = wider turning radius. */
  lateralRate: number;
  hp: number;
  /** Civilian spawn weight within its lane kind. 0 = never spawned as ambient traffic. */
  weight: number;
  laneKind: LaneKind;
  outerLaneOnly?: boolean;
  twoWheel?: boolean;
  /** Radius multiplier for gunshot/blast panic; riders bail at any alert within it. */
  panicSensitivity: number;
  /** Carries lights and a siren that civilians yield to (when active). */
  emergency?: boolean;
  /** Patrol cruiser: sirens come on at Heat >= 1. */
  patrol?: boolean;
  stop?: BusStopRule;
  /** Personality mix override for this class. */
  personalityWeights?: Partial<Record<PersonalityId, number>>;
}

export const ARCHETYPES: Record<ArchetypeId, Archetype> = {
  sedan: {
    id: 'sedan', label: 'Sedan', halfLen: 2.15, halfWid: 1.0, mass: 1, cruise: 11, accel: 7, brake: 22,
    lateralRate: 2.6, hp: 100, weight: 0.42, laneKind: 'main', panicSensitivity: 1,
  },
  coupe: {
    id: 'coupe', label: 'Sports coupe', halfLen: 2.05, halfWid: 0.98, mass: 0.9, cruise: 14.5, accel: 11, brake: 26,
    lateralRate: 3.6, hp: 85, weight: 0.14, laneKind: 'main', panicSensitivity: 1,
    personalityWeights: { cautious: 0.1, aggressive: 0.65, panicky: 0.25 },
  },
  police: {
    id: 'police', label: 'Patrol cruiser', halfLen: 2.15, halfWid: 1.0, mass: 1.05, cruise: 12.5, accel: 9, brake: 26,
    lateralRate: 3, hp: 110, weight: 0.06, laneKind: 'main', panicSensitivity: 0.4, emergency: true, patrol: true,
    personalityWeights: { cautious: 1 },
  },
  ambulance: {
    id: 'ambulance', label: 'Ambulance', halfLen: 2.7, halfWid: 1.05, mass: 1.7, cruise: 17, accel: 8, brake: 24,
    lateralRate: 2.2, hp: 130, weight: 0, laneKind: 'main', panicSensitivity: 0, emergency: true,
    personalityWeights: { cautious: 1 },
  },
  firetruck: {
    id: 'firetruck', label: 'Fire truck', halfLen: 4.2, halfWid: 1.25, mass: 4.5, cruise: 14, accel: 5, brake: 20,
    lateralRate: 1.5, hp: 260, weight: 0, laneKind: 'main', panicSensitivity: 0, emergency: true,
    personalityWeights: { cautious: 1 },
  },
  bus: {
    id: 'bus', label: 'City bus', halfLen: 5.6, halfWid: 1.3, mass: 3.6, cruise: 8.5, accel: 3.4, brake: 14,
    lateralRate: 1.1, hp: 220, weight: 0.1, laneKind: 'main', outerLaneOnly: true, panicSensitivity: 0.6,
    stop: { s: -40, dwell: [2.5, 4], stopArm: false },
    personalityWeights: { cautious: 0.8, aggressive: 0.05, panicky: 0.15 },
  },
  schoolbus: {
    id: 'schoolbus', label: 'School bus', halfLen: 4.8, halfWid: 1.25, mass: 3, cruise: 7, accel: 3, brake: 13,
    lateralRate: 1.1, hp: 200, weight: 0.05, laneKind: 'main', outerLaneOnly: true, panicSensitivity: 0.6,
    stop: { s: -24, dwell: [2.8, 3.6], stopArm: true },
    personalityWeights: { cautious: 1 },
  },
  motorbike: {
    id: 'motorbike', label: 'Motorbike', halfLen: 1.0, halfWid: 0.36, mass: 0.35, cruise: 15, accel: 13, brake: 24,
    lateralRate: 4.5, hp: 30, weight: 0.12, laneKind: 'main', twoWheel: true, panicSensitivity: 1.1,
    personalityWeights: { cautious: 0.25, aggressive: 0.55, panicky: 0.2 },
  },
  bicycle: {
    id: 'bicycle', label: 'Bicycle', halfLen: 0.85, halfWid: 0.3, mass: 0.12, cruise: 4.6, accel: 2.5, brake: 10,
    lateralRate: 2, hp: 12, weight: 0.55, laneKind: 'edge', twoWheel: true, panicSensitivity: 1.7,
  },
  scooter: {
    id: 'scooter', label: 'E-scooter', halfLen: 0.7, halfWid: 0.28, mass: 0.15, cruise: 8, accel: 6, brake: 16,
    lateralRate: 3.2, hp: 14, weight: 0.45, laneKind: 'edge', twoWheel: true, panicSensitivity: 1.5,
  },
};

export interface Personality {
  id: PersonalityId;
  weight: number;
  /** Cruise speed multiplier. */
  speedMul: number;
  /** Scales the following gap (smaller = tailgates). */
  gapMul: number;
  /** On amber, keep going if the stop line is closer than this many meters. */
  yellowCommit: number;
  /** Horn presses per second while blocked or tailgating (visual only: no audio yet). */
  hornRate: number;
  /** How far ahead (x base range) a siren is noticed. */
  sirenAwareness: number;
  /** Cruise multiplier while panicking (>1 floors it). */
  panicSpeedMul: number;
  /** Panic lasts this long after a scare. */
  panicTime: number;
  /** Reaction to a nearby gunshot/blast. */
  scare: 'brake' | 'honk' | 'panic';
  /** Willing to pull out and pass slower vehicles. */
  overtakes: boolean;
}

export const PERSONALITIES: Record<PersonalityId, Personality> = {
  cautious: {
    id: 'cautious', weight: 0.45, speedMul: 0.92, gapMul: 1.6, yellowCommit: 1.5, hornRate: 0.03,
    sirenAwareness: 1.5, panicSpeedMul: 1, panicTime: 0, scare: 'brake', overtakes: false,
  },
  aggressive: {
    id: 'aggressive', weight: 0.3, speedMul: 1.2, gapMul: 0.55, yellowCommit: 9, hornRate: 1.1,
    sirenAwareness: 0.8, panicSpeedMul: 1, panicTime: 0, scare: 'honk', overtakes: true,
  },
  panicky: {
    id: 'panicky', weight: 0.25, speedMul: 1, gapMul: 1, yellowCommit: 5, hornRate: 0.4,
    sirenAwareness: 1, panicSpeedMul: 1.5, panicTime: 5, scare: 'panic', overtakes: false,
  },
};

export const TRAFFIC = {
  /** Heavy AI queries (obstacle scan, yielding, lane choice) per vehicle per second. */
  aiHz: 25,
  /** Cars per two-way lane / per edge lane. Total ambient traffic is fixed (no allocation at runtime). */
  carsPerMainLane: 3,
  carsPerEdgeLane: 2,
  /** Lanes wrap from +laneSpan back to -laneSpan: that ring is far outside the 16:9 camera. */
  laneSpan: 100,
  minGap: 1.6,
  /** Cross offset of the bike shoulder (the road edge is at 7). */
  edgeLaneCross: 6.4,
  /** Gap kept when stopping behind something. */
  stopMargin: 1.4,
  /** Pull-over distance toward the curb when yielding to a siren. */
  yieldShift: 0.75,
  /** Siren yield cone: distance ahead of the siren and half-width. */
  yieldRange: 38,
  yieldHalfWidth: 4.2,
  /** Lane changes / overtakes. */
  overtakeGap: 13,
  overtakeCooldown: 5,
  noChangeRadius: 18, // no lane changes near the intersection
  /** Motorbike filtering between queued cars. */
  filterQueueGap: 6,
  filterQueueSpeed: 2,
  /** Cyclist / scooter flee after being ejected. */
  riderFleeSpeed: 4.6,
  riderFleeTime: 3.6,
  /** Alerts: base radius by kind (meters). */
  alertRadius: { gunshot: 22, blast: 30 },
  panicSteer: 1.3, // erratic swerve amplitude while panicking
  wreckTime: 9,
  toppleTime: 4,
} as const;

export const EMERGENCY = {
  /** Cooldown between dispatches of the same kind. */
  cooldown: 18,
  dispatchDelay: 2.5,
  spawnDist: 66,
  minSpawnFromPlayer: 45,
  despawnDist: 80,
  /** A unit that sits still this long while it should be driving is recycled. */
  stuckTime: 5,
  cruiseBoost: 1.2,
  /** Park this close to the incident. */
  holdDist: { ambulance: 6, firetruck: 9 },
  dwell: { ambulance: 6, firetruck: 8 },
} as const;

/** Handling when the crew drives a vehicle (arcade model: speed, steering and grip per class). */
export interface DriveSpec {
  /** Top forward speed. */
  top: number;
  accel: number;
  brake: number;
  /** Top reverse speed. */
  reverse: number;
  /** Max yaw rate (rad/s) at crawling-to-moderate speed; it tightens up at speed. */
  steerRate: number;
  /** How hard sideways slip is killed: low = drifty, high = on rails. */
  grip: number;
}

export const DRIVE: Record<ArchetypeId, DriveSpec> = {
  sedan: { top: 22, accel: 11, brake: 28, reverse: 7, steerRate: 2.1, grip: 7 },
  coupe: { top: 28, accel: 15, brake: 32, reverse: 8, steerRate: 2.4, grip: 4.5 },
  police: { top: 25, accel: 13, brake: 30, reverse: 7, steerRate: 2.2, grip: 6.5 },
  ambulance: { top: 22, accel: 8, brake: 24, reverse: 6, steerRate: 1.8, grip: 6 },
  firetruck: { top: 18, accel: 5.5, brake: 20, reverse: 5, steerRate: 1.25, grip: 7 },
  bus: { top: 15, accel: 3.8, brake: 16, reverse: 4, steerRate: 0.95, grip: 8 },
  schoolbus: { top: 14, accel: 3.5, brake: 15, reverse: 4, steerRate: 0.95, grip: 8 },
  motorbike: { top: 30, accel: 18, brake: 30, reverse: 6, steerRate: 3, grip: 9 },
  bicycle: { top: 8, accel: 4, brake: 10, reverse: 3, steerRate: 2.6, grip: 10 },
  scooter: { top: 12, accel: 7, brake: 14, reverse: 4, steerRate: 2.8, grip: 9 },
};

export const DRIVING = {
  /** Max distance from the crew to the vehicle's hull to hijack it. */
  hijackRange: 3.4,
  /** Heat added by a carjacking (more for emergency vehicles). */
  hijackHeat: 6,
  hijackHeatEmergency: 12,
  hijackScore: 120,
  /** Handbrake grip while drifting. */
  handbrakeGrip: 1.1,
  rollingDrag: 3,
  /** Wall hits below this closing speed (m/s) do no damage. */
  crashSpeed: 5,
  /** Vehicle HP lost per m/s over `crashSpeed` (scaled down by mass). */
  crashDamage: 3.4,
  /** Two-wheelers throw their rider above this wall-impact speed. */
  throwSpeed: 11,
  /** Damage to the crew when thrown out or the vehicle blows up. */
  ejectDamage: 25,
  /** An abandoned vehicle lingers this long, then drives off the map's memory (returns to the pool). */
  parkedTime: 25,
  reclaimDist: 50,
  bumpCooldown: 0.4,
} as const;
