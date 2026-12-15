import { ARENA, MOVEMENT, clamp } from "./gameConfig.js";
import { isPlayerPositionBlocked, type ArenaAabb } from "./arenaGeometry.js";

export interface MovementInput {
  sequence: number;
  forward: number;
  strafe: number;
  jump: boolean;
  sprint: boolean;
  yaw: number;
}

export interface MovementModifiers {
  speedMultiplier?: number;
  gravityMultiplier?: number;
}

export interface PlayerMovementState {
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  yaw: number;
  grounded: boolean;
  jumpWasDown: boolean;
}

export function neutralMovementInput(sequence = 0, yaw = 0): MovementInput {
  return { sequence, forward: 0, strafe: 0, jump: false, sprint: false, yaw };
}

/** Strictly parse untrusted network input. Positions and velocities are never accepted. */
export function parseMovementInput(value: unknown): MovementInput | null {
  if (!value || typeof value !== "object") return null;
  const payload = value as Record<string, unknown>;
  if (!Number.isSafeInteger(payload.sequence) || (payload.sequence as number) < 1) return null;
  if (!Number.isFinite(payload.forward) || !Number.isFinite(payload.strafe) || !Number.isFinite(payload.yaw)) return null;
  if (typeof payload.jump !== "boolean" || typeof payload.sprint !== "boolean") return null;
  let forward = clamp(payload.forward as number, -1, 1);
  let strafe = clamp(payload.strafe as number, -1, 1);
  const magnitude = Math.hypot(forward, strafe);
  if (magnitude > 1) { forward /= magnitude; strafe /= magnitude; }
  return {
    sequence: payload.sequence as number, forward, strafe,
    jump: payload.jump, sprint: payload.sprint,
    yaw: normalizeYaw(payload.yaw as number)
  };
}

export function normalizeYaw(yaw: number): number {
  const wrapped = ((yaw + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return Number.isFinite(wrapped) ? wrapped : 0;
}

function horizontallyOverlaps(x: number, z: number, blocker: ArenaAabb): boolean {
  const nearestX = clamp(x, blocker.min.x, blocker.max.x);
  const nearestZ = clamp(z, blocker.min.z, blocker.max.z);
  const dx = x - nearestX, dz = z - nearestZ;
  return dx * dx + dz * dz < ARENA.playerRadius * ARENA.playerRadius;
}

function approach(current: number, target: number, maxDelta: number): number {
  const difference = target - current;
  return Math.abs(difference) <= maxDelta ? target : current + Math.sign(difference) * maxDelta;
}

/** Deterministic fixed-step movement shared by local prediction and the authoritative room. */
export function simulateMovementStep(
  current: PlayerMovementState,
  rawInput: MovementInput,
  blockers: readonly ArenaAabb[],
  deltaSeconds = MOVEMENT.fixedDeltaSeconds,
  modifiers: MovementModifiers = {}
): PlayerMovementState {
  const dt = clamp(deltaSeconds, 0, MOVEMENT.fixedDeltaSeconds * 2);
  if (dt <= 0) return current;
  const input = parseMovementInput(rawInput) ?? neutralMovementInput(0, current.yaw);
  const forwardX = -Math.sin(input.yaw), forwardZ = -Math.cos(input.yaw);
  const rightX = Math.cos(input.yaw), rightZ = -Math.sin(input.yaw);
  let directionX = forwardX * input.forward + rightX * input.strafe;
  let directionZ = forwardZ * input.forward + rightZ * input.strafe;
  const directionLength = Math.hypot(directionX, directionZ);
  if (directionLength > 1) { directionX /= directionLength; directionZ /= directionLength; }

  const hasMovement = directionLength > 0.0001;
  const speedMultiplier = clamp(
    typeof modifiers.speedMultiplier === "number" && Number.isFinite(modifiers.speedMultiplier) ? modifiers.speedMultiplier : 1,
    0.5, 1.5
  );
  const gravityMultiplier = clamp(
    typeof modifiers.gravityMultiplier === "number" && Number.isFinite(modifiers.gravityMultiplier) ? modifiers.gravityMultiplier : 1,
    0.25, 1.5
  );
  const targetSpeed = (input.sprint ? MOVEMENT.sprintSpeed : MOVEMENT.walkSpeed) * speedMultiplier;
  const targetVx = hasMovement ? directionX * targetSpeed : 0;
  const targetVz = hasMovement ? directionZ * targetSpeed : 0;
  const acceleration = hasMovement
    ? (current.grounded ? MOVEMENT.acceleration : MOVEMENT.airAcceleration)
    : MOVEMENT.deceleration;
  const maxVelocityChange = acceleration * dt;
  let vx = approach(current.vx, targetVx, maxVelocityChange);
  let vz = approach(current.vz, targetVz, maxVelocityChange);

  let vy = current.vy, y = current.y, grounded = current.grounded;
  if (input.jump && !current.jumpWasDown && grounded) { vy = MOVEMENT.jumpVelocity; grounded = false; }
  vy -= MOVEMENT.gravity * gravityMultiplier * dt;
  let proposedY = y + vy * dt;
  const halfHeight = ARENA.playerHeight / 2;

  if (vy > 0) {
    for (const blocker of blockers) {
      if (!horizontallyOverlaps(current.x, current.z, blocker)) continue;
      if (y + halfHeight <= blocker.min.y + 0.0001 && proposedY + halfHeight > blocker.min.y) {
        proposedY = blocker.min.y - halfHeight; vy = 0; break;
      }
    }
  } else if (vy < 0) {
    for (const blocker of blockers) {
      if (!horizontallyOverlaps(current.x, current.z, blocker)) continue;
      if (y - halfHeight >= blocker.max.y - 0.0001 && proposedY - halfHeight < blocker.max.y) {
        proposedY = blocker.max.y + halfHeight; vy = 0; grounded = true; break;
      }
    }
  }

  if (proposedY <= MOVEMENT.groundY) {
    proposedY = MOVEMENT.groundY; vy = 0; grounded = true;
  } else if (Math.abs(vy) > 0.0001) grounded = false;
  if (isPlayerPositionBlocked({ x: current.x, y: proposedY, z: current.z }, blockers)) {
    proposedY = y; vy = 0;
  }
  y = proposedY;

  let x = current.x, z = current.z;
  const candidateX = x + vx * dt;
  if (!isPlayerPositionBlocked({ x: candidateX, y, z }, blockers)) x = candidateX;
  else vx = 0;
  const candidateZ = z + vz * dt;
  if (!isPlayerPositionBlocked({ x, y, z: candidateZ }, blockers)) z = candidateZ;
  else vz = 0;

  return { x, y, z, vx, vy, vz, yaw: input.yaw, grounded, jumpWasDown: input.jump };
}
