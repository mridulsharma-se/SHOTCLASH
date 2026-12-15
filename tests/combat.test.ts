import { describe, expect, it } from "vitest";
import { directionFromYawPitch, raySphereIntersection } from "../shared/combat.js";

describe("FPS combat math", () => {
  it("points down the negative Z axis at zero yaw and pitch", () => {
    expect(directionFromYawPitch(0, 0)).toEqual({ x: -0, y: 0, z: -1 });
  });

  it("finds a sphere directly in front of the shooter", () => {
    const distance = raySphereIntersection(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 0, z: -10 },
      1,
      100
    );
    expect(distance).toBe(9);
  });

  it("rejects a target outside the ray", () => {
    const distance = raySphereIntersection(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 4, y: 0, z: -10 },
      1,
      100
    );
    expect(distance).toBeNull();
  });

  it("rejects targets beyond weapon range", () => {
    const distance = raySphereIntersection(
      { x: 0, y: 0, z: 0 },
      { x: 0, y: 0, z: -1 },
      { x: 0, y: 0, z: -30 },
      1,
      20
    );
    expect(distance).toBeNull();
  });
});
