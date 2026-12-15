import { describe, expect, it } from "vitest";
import {
  clampTouchLookDelta,
  normalizeJoystickVector
} from "../client/src/game/MobileInputController.js";

describe("mobile touch input helpers", () => {
  it("keeps joystick movement inside the dead zone at rest", () => {
    expect(normalizeJoystickVector(2, -3, 50)).toEqual({ x: 0, y: 0 });
  });

  it("maps horizontal and vertical joystick movement to normalized axes", () => {
    const right = normalizeJoystickVector(50, 0, 50);
    const up = normalizeJoystickVector(0, -50, 50);
    expect(right.x).toBeCloseTo(1);
    expect(right.y).toBeCloseTo(0);
    expect(up.x).toBeCloseTo(0);
    expect(up.y).toBeCloseTo(-1);
  });

  it("normalizes diagonal input without exceeding unit magnitude", () => {
    const diagonal = normalizeJoystickVector(80, -80, 50);
    expect(Math.hypot(diagonal.x, diagonal.y)).toBeCloseTo(1);
  });

  it("handles invalid joystick dimensions safely", () => {
    expect(normalizeJoystickVector(20, 20, 0)).toEqual({ x: 0, y: 0 });
    expect(normalizeJoystickVector(Number.NaN, 20, 50)).toEqual({ x: 0, y: 0 });
  });

  it("clamps camera deltas and ignores non-finite values", () => {
    expect(clampTouchLookDelta(400)).toBe(120);
    expect(clampTouchLookDelta(-400)).toBe(-120);
    expect(clampTouchLookDelta(Number.NaN)).toBe(0);
  });
});
