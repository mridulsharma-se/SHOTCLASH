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
