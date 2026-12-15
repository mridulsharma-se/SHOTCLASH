import { describe, expect, it } from "vitest";
import { MOVEMENT } from "../shared/gameConfig.js";
import { ARENA_BLOCKERS, CARGO_BLOCKERS, isPlayerPositionBlocked } from "../shared/arenaGeometry.js";
import {
  neutralMovementInput, parseMovementInput, simulateMovementStep,
  type MovementInput, type PlayerMovementState
} from "../shared/movement.js";

function spawn(x = -24, z = 24): PlayerMovementState {
  return { x, y: MOVEMENT.groundY, z, vx: 0, vy: 0, vz: 0, yaw: 0, grounded: true, jumpWasDown: false };
}

function run(initial: PlayerMovementState, input: MovementInput, blockers = ARENA_BLOCKERS, ticks = 120, modifiers = {}): PlayerMovementState {
  let state = initial;
  for (let tick = 0; tick < ticks; tick += 1) {
    state = simulateMovementStep(state, input, blockers, MOVEMENT.fixedDeltaSeconds, modifiers);
  }
  return state;
}

describe("shared authoritative movement simulation", () => {
  it("normalizes diagonal movement and supports forward, backward, and strafing", () => {
    const diagonal = run(spawn(), { sequence: 1, forward: 1, strafe: 1, jump: false, sprint: false, yaw: 0 });
    expect(diagonal.x).toBeGreaterThan(-24);
    expect(diagonal.z).toBeLessThan(24);
    expect(Math.hypot(diagonal.vx, diagonal.vz)).toBeLessThanOrEqual(MOVEMENT.walkSpeed + 0.01);
    const backward = run(spawn(), { sequence: 1, forward: -1, strafe: 0, jump: false, sprint: false, yaw: 0 });
    expect(backward.z).toBeGreaterThan(24);
    const strafe = run(spawn(), { sequence: 1, forward: 0, strafe: 1, jump: false, sprint: false, yaw: 0 });
    expect(strafe.x).toBeGreaterThan(-24);
  });

  it("caps sprint speed and decelerates after input release", () => {
    const sprint = run(spawn(-24, 15), { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: true, yaw: 0 });
    expect(Math.hypot(sprint.vx, sprint.vz)).toBeCloseTo(MOVEMENT.sprintSpeed, 1);
    const stopped = run(sprint, neutralMovementInput(2, 0), ARENA_BLOCKERS, 60);
    expect(Math.hypot(stopped.vx, stopped.vz)).toBeLessThan(0.02);
  });

  it("enforces a single jump envelope and requires jump release before another jump", () => {
    let state = spawn();
    let peak = state.y;
    for (let tick = 0; tick < 120; tick += 1) {
      state = simulateMovementStep(state, {
        sequence: tick + 1, forward: 0, strafe: 0, jump: true, sprint: false, yaw: 0
      }, ARENA_BLOCKERS, MOVEMENT.fixedDeltaSeconds);
      peak = Math.max(peak, state.y);
    }
    expect(peak).toBeGreaterThan(MOVEMENT.groundY + 0.8);
    expect(peak).toBeLessThan(MOVEMENT.groundY + 1.3);
    expect(state.grounded).toBe(true);
    expect(state.y).toBeCloseTo(MOVEMENT.groundY, 5);
    expect(state.jumpWasDown).toBe(true);
  });

  it("slides to a stop at solid INDUSTRIAL-01 cover", () => {
    const initial = spawn(-5.5, 0);
    const state = run(initial, { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: true, yaw: -Math.PI / 2 });
    expect(state.x).toBeGreaterThan(initial.x);
    expect(state.x).toBeLessThan(-4.2);
    expect(isPlayerPositionBlocked({ x: state.x, y: state.y, z: state.z }, ARENA_BLOCKERS)).toBe(false);
  });

  it("collides with CARGO-02's central container wall using its own blocker set", () => {
    const initial = spawn(-4.5, -2);
    const state = run(initial, { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: true, yaw: -Math.PI / 2 }, CARGO_BLOCKERS);
    expect(state.x).toBeGreaterThan(initial.x);
    expect(state.x).toBeLessThan(-2.3);
    expect(isPlayerPositionBlocked({ x: state.x, y: state.y, z: state.z }, CARGO_BLOCKERS)).toBe(false);
  });

  it("applies private-room movement speed and low-gravity modifiers deterministically", () => {
    const input = { sequence: 1, forward: 1, strafe: 0, jump: false, sprint: false, yaw: 0 };
    const standard = run(spawn(-24, 15), input);
    const boosted = run(spawn(-24, 15), input, ARENA_BLOCKERS, 120, { speedMultiplier: 1.5, gravityMultiplier: 0.45 });
    expect(Math.hypot(standard.vx, standard.vz)).toBeCloseTo(MOVEMENT.walkSpeed, 1);
    expect(Math.hypot(boosted.vx, boosted.vz)).toBeCloseTo(MOVEMENT.walkSpeed * 1.5, 1);

    let normalJump = spawn();
    let lowGravityJump = spawn();
    for (let tick = 0; tick < 24; tick += 1) {
      const jump = tick === 0;
      const jumpInput = { sequence: tick + 1, forward: 0, strafe: 0, jump, sprint: false, yaw: 0 };
      normalJump = simulateMovementStep(normalJump, jumpInput, ARENA_BLOCKERS, MOVEMENT.fixedDeltaSeconds);
      lowGravityJump = simulateMovementStep(
        lowGravityJump, jumpInput, ARENA_BLOCKERS, MOVEMENT.fixedDeltaSeconds, { gravityMultiplier: 0.45 }
      );
    }
    expect(lowGravityJump.y).toBeGreaterThan(normalJump.y);
  });

  it("rejects malformed movement payloads and clamps diagonal input", () => {
    expect(parseMovementInput({
      sequence: 1, forward: 0, strafe: 0, jump: false, sprint: false, yaw: Number.NaN
    })).toBeNull();
    const parsed = parseMovementInput({
      sequence: 2, forward: 10, strafe: 10, jump: true, sprint: true, yaw: 0
    });
    expect(parsed).not.toBeNull();
    expect(Math.hypot(parsed!.forward, parsed!.strafe)).toBeCloseTo(1, 6);
  });
});
