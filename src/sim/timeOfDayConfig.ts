/**
 * Time-of-day tuning: the clock, the lighting keyframes and how busy the streets are by the hour.
 * Colors are hex strings; hours are 0..24 (wrapping).
 */

export const TIME = {
  /** Real seconds for one full 24 h cycle. */
  dayLengthSeconds: 360,
  /** The game opens at dusk, matching the original look. */
  startHour: 18.5,
  /** Pressing T jumps the clock forward by this many hours. */
  skipHours: 3,
  /** Re-apply lights this often (seconds); the clock itself advances every step. */
  applyInterval: 0.1,
} as const;

export interface TimeKey {
  hour: number;
  /** Sky / fog color (the camera mostly sees the city, but the edges show it). */
  sky: string;
  keyColor: string;
  keyIntensity: number;
  hemiSky: string;
  hemiGround: string;
  hemiIntensity: number;
  exposure: number;
  bloom: number;
  /** 0 = broad daylight, 1 = full night: drives windows, neon, street lamps and headlights. */
  night: number;
}

export const TIME_KEYS: readonly TimeKey[] = [
  { hour: 0, sky: '#05070e', keyColor: '#7f98ff', keyIntensity: 0.6, hemiSky: '#2c3a66', hemiGround: '#0a0810', hemiIntensity: 0.55, exposure: 1.0, bloom: 0.55, night: 1 },
  { hour: 5, sky: '#121a30', keyColor: '#8aa0e8', keyIntensity: 0.6, hemiSky: '#34457a', hemiGround: '#0c0a14', hemiIntensity: 0.55, exposure: 1.0, bloom: 0.55, night: 1 },
  { hour: 6.5, sky: '#b87a68', keyColor: '#ff9a66', keyIntensity: 1.6, hemiSky: '#7f8fc0', hemiGround: '#2a2028', hemiIntensity: 0.8, exposure: 1.1, bloom: 0.45, night: 0.45 },
  { hour: 8.5, sky: '#7da6d8', keyColor: '#ffe8cc', keyIntensity: 2.9, hemiSky: '#9ab8ea', hemiGround: '#383c48', hemiIntensity: 1.4, exposure: 1.12, bloom: 0.3, night: 0.05 },
  { hour: 12.5, sky: '#8fb8e8', keyColor: '#ffffff', keyIntensity: 3.2, hemiSky: '#a9c6f0', hemiGround: '#3d414c', hemiIntensity: 1.6, exposure: 1.12, bloom: 0.25, night: 0 },
  { hour: 16.5, sky: '#8aa8d0', keyColor: '#ffe0b0', keyIntensity: 2.9, hemiSky: '#9bb4e0', hemiGround: '#38343c', hemiIntensity: 1.4, exposure: 1.12, bloom: 0.3, night: 0.05 },
  // The original dusk look.
  { hour: 18.5, sky: '#0b0f1a', keyColor: '#ffb27a', keyIntensity: 2.1, hemiSky: '#6f84c9', hemiGround: '#1a1420', hemiIntensity: 0.9, exposure: 1.1, bloom: 0.5, night: 0.8 },
  { hour: 20, sky: '#070a14', keyColor: '#6f8cff', keyIntensity: 0.9, hemiSky: '#2f3d72', hemiGround: '#0c0a14', hemiIntensity: 0.65, exposure: 1.05, bloom: 0.55, night: 1 },
];

export interface Density {
  /** Fraction of the maximum pedestrians out and about. */
  ped: number;
  /** Fraction of the ambient vehicle pool on the road. */
  traffic: number;
}

/** Streets empty out at night and fill for the morning and evening commutes. */
export const DENSITY_KEYS: readonly { hour: number; ped: number; traffic: number }[] = [
  { hour: 0, ped: 0.3, traffic: 0.35 },
  { hour: 5, ped: 0.25, traffic: 0.3 },
  { hour: 7, ped: 0.7, traffic: 0.9 },
  { hour: 9, ped: 1, traffic: 1 },
  { hour: 12, ped: 1, traffic: 0.85 },
  { hour: 17, ped: 1, traffic: 1 },
  { hour: 19, ped: 0.95, traffic: 0.85 },
  { hour: 21, ped: 0.7, traffic: 0.6 },
  { hour: 24, ped: 0.3, traffic: 0.35 },
];

export function phaseLabel(hour: number): string {
  if (hour >= 5 && hour < 7) return 'Dawn';
  if (hour >= 7 && hour < 11) return 'Morning';
  if (hour >= 11 && hour < 16) return 'Midday';
  if (hour >= 16 && hour < 18) return 'Afternoon';
  if (hour >= 18 && hour < 20) return 'Dusk';
  return 'Night';
}
