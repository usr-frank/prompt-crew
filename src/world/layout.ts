/**
 * City block layout constants (meters). The prototype is a single four-way intersection
 * centred on the origin: one road along X, one along Z, four city blocks in the quadrants.
 */
export const ROAD_HALF = 7; // road spans -7..7 across its axis
export const LANE_WIDTH = 3.5; // two lanes per direction
export const SIDEWALK_Y = 0.2; // curb height
export const BUILD_EDGE = 11.5; // buildings start this far from the road centre line
export const WORLD_HALF = 68; // playable bounds
export const CITY_HALF = 72; // extent of generated blocks
export const STOP_LINE = 11.2; // cars stop with their front bumper here (distance from centre)

/** Lane centre offsets from the road centre line (positive side). */
export const LANE_OFFSETS = [LANE_WIDTH * 0.5, LANE_WIDTH * 1.5] as const;

export function isOnSidewalk(x: number, z: number): boolean {
  return Math.abs(x) > ROAD_HALF && Math.abs(z) > ROAD_HALF;
}
