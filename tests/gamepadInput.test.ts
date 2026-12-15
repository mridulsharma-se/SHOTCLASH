import { describe, expect, it } from "vitest";
import { applyGamepadDeadZone, normalizeMovementAxes, readGamepadTrigger } from "../client/src/game/gamepadInput.js";
describe("standard gamepad input helpers", () => {
  it("filters stick drift and rescales values outside the configurable dead zone", () => {
    expect(applyGamepadDeadZone(0.1, 0.15)).toBe(0);
    expect(applyGamepadDeadZone(0.575, 0.15)).toBeCloseTo(0.5);
    expect(applyGamepadDeadZone(-0.575, 0.15)).toBeCloseTo(-0.5);
    expect(applyGamepadDeadZone(Number.NaN, 0.15)).toBe(0);
  });
  it("normalizes combined keyboard and stick movement", () => {
    const diagonal=normalizeMovementAxes(1,1);
    expect(diagonal.forward).toBeCloseTo(Math.SQRT1_2);
    expect(diagonal.strafe).toBeCloseTo(Math.SQRT1_2);
    expect(normalizeMovementAxes(0.4,0.2)).toEqual({forward:0.4,strafe:0.2});
    expect(normalizeMovementAxes(Number.NaN,0)).toEqual({forward:0,strafe:0});
  });
  it("reads analog and digital trigger values", () => {
    expect(readGamepadTrigger({pressed:false,value:0.63})).toBeCloseTo(0.63);
    expect(readGamepadTrigger({pressed:true,value:0})).toBe(1);
    expect(readGamepadTrigger(undefined)).toBe(0);
  });
});
