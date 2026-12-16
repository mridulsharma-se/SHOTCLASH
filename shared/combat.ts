import type { ArenaAabb } from "./arenaGeometry.js";

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export function directionFromYawPitch(yaw: number, pitch: number): Vec3 {
  const horizontal = Math.cos(pitch);
  return {
    x: -Math.sin(yaw) * horizontal,
    y: Math.sin(pitch),
    z: -Math.cos(yaw) * horizontal
  };
}

/**
 * Returns the nearest non-negative ray/sphere intersection distance.
 * The direction vector is expected to be normalized.
 */
export function raySphereIntersection(
  origin: Vec3,
  direction: Vec3,
  center: Vec3,
  radius: number,
  maxDistance: number
): number | null {
  const ox = origin.x - center.x;
  const oy = origin.y - center.y;
  const oz = origin.z - center.z;
  const b = ox * direction.x + oy * direction.y + oz * direction.z;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const discriminant = b * b - c;

  if (discriminant < 0) return null;

  const root = Math.sqrt(discriminant);
  let distance = -b - root;
  if (distance < 0) distance = -b + root;

  if (distance < 0 || distance > maxDistance) return null;
  return distance;
}

/** Returns the first ray/AABB intersection, or null when there is no hit. */
export function rayAabbIntersection(
  origin: Vec3,
  direction: Vec3,
  bounds: ArenaAabb,
  maxDistance: number
): number | null {
  let near = Number.NEGATIVE_INFINITY;
  let far = Number.POSITIVE_INFINITY;

  const axes: Array<keyof Vec3> = ["x", "y", "z"];
  for (const axis of axes) {
    const originValue = origin[axis];
    const directionValue = direction[axis];
    const min = bounds.min[axis];
    const max = bounds.max[axis];

    if (Math.abs(directionValue) < 1e-8) {
      if (originValue < min || originValue > max) return null;
      continue;
    }

    let first = (min - originValue) / directionValue;
    let second = (max - originValue) / directionValue;
    if (first > second) [first, second] = [second, first];

    near = Math.max(near, first);
    far = Math.min(far, second);
    if (far < near) return null;
  }

  const distance = near >= 0 ? near : far;
  if (distance < 0 || distance > maxDistance) return null;
  return distance;
}
