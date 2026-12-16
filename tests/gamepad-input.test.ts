import { describe, expect, it } from "vitest";
import {
  applyGamepadDeadZone,
  normalizeMovementAxes,
  readGamepadTrigger
} from "../client/src/game/gamepadInput.js";

describe("gamepad input compatibility", () => {
  it("filters stick drift and rescales values outside the dead zone", () => {
    expect(applyGamepadDeadZone(0.1, 0.16)).toBe(0);
    expect(applyGamepadDeadZone(-0.16, 0.16)).toBe(0);
    expect(applyGamepadDeadZone(1, 0.2)).toBe(1);
    expect(applyGamepadDeadZone(-0.6, 0.2)).toBeCloseTo(-0.5);
  });

  it("clamps malformed axis values and normalizes diagonal movement", () => {
    const diagonal = normalizeMovementAxes(1, 1);
    expect(diagonal.forward).toBeCloseTo(Math.SQRT1_2);
    expect(diagonal.strafe).toBeCloseTo(Math.SQRT1_2);
    expect(normalizeMovementAxes(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({
      forward: 0,
      strafe: 0
    });
    expect(normalizeMovementAxes(-2, 0)).toEqual({ forward: -1, strafe: 0 });
  });

  it("supports analog and digital trigger reports", () => {
    expect(readGamepadTrigger({ pressed: false, value: 0.72 })).toBe(0.72);
    expect(readGamepadTrigger({ pressed: true, value: 0.1 })).toBe(1);
    expect(readGamepadTrigger(undefined)).toBe(0);
    expect(readGamepadTrigger({ pressed: false, value: Number.NaN })).toBe(0);
  });
});
