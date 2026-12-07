import { clamp } from '../engine/collision';
import { ROAD_HALF } from './layout';

/** A goal counts as on a road strip when this far inside its half width. */
const STRIP = ROAD_HALF - 1;
/** A vehicle counts as in a strip a little further in (it must be properly on the road). */
const VEHICLE_STRIP = ROAD_HALF - 1.2;

export interface Point2 {
  x: number;
  z: number;
}

/** Nearest point on the road network to (x, z): on a road already, else clamped onto the closest strip. */
export function nearestRoadPoint(x: number, z: number, out: Point2): Point2 {
  const onZ = Math.abs(x) < STRIP;
  const onX = Math.abs(z) < STRIP;
  if (onZ || onX) {
    out.x = x;
    out.z = z;
  } else if (Math.abs(x) < Math.abs(z)) {
    out.x = clamp(x, -4.5, 4.5);
    out.z = z;
  } else {
    out.x = x;
    out.z = clamp(z, -4.5, 4.5);
  }
  return out;
}

/**
 * Next waypoint for a vehicle at (px, pz) driving to a road-network goal: head straight for it when
 * both are on the same road, otherwise through the intersection centre first.
 */
export function roadWaypoint(px: number, pz: number, goal: Point2, out: Point2): Point2 {
  const inZ = Math.abs(px) < VEHICLE_STRIP;
  const inX = Math.abs(pz) < VEHICLE_STRIP;
  const goalZ = Math.abs(goal.x) < STRIP;
  const goalX = Math.abs(goal.z) < STRIP;
  if ((inZ && goalZ) || (inX && goalX)) {
    out.x = goal.x;
    out.z = goal.z;
  } else {
    out.x = 0;
    out.z = 0;
  }
  return out;
}

/** Waypoint that follows the current road out to the city edge (for leaving the scene). */
export function roadExitWaypoint(px: number, pz: number, out: Point2): Point2 {
  const alongZ = Math.abs(px) < VEHICLE_STRIP;
  const sign = alongZ ? (pz >= 0 ? 1 : -1) : px >= 0 ? 1 : -1;
  out.x = alongZ ? px * 0.5 : sign * 90;
  out.z = alongZ ? sign * 90 : pz * 0.5;
  return out;
}
