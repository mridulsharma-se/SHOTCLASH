export interface MovementAxes { forward: number; strafe: number; }
export function applyGamepadDeadZone(value: number, deadZone: number): number {
  const safeValue = Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
  const safeDeadZone = Number.isFinite(deadZone) ? Math.max(0, Math.min(0.9, deadZone)) : 0.16;
  const magnitude = Math.abs(safeValue);
  if (magnitude <= safeDeadZone) return 0;
  return Math.sign(safeValue) * ((magnitude - safeDeadZone) / (1 - safeDeadZone));
}
export function normalizeMovementAxes(forward: number, strafe: number): MovementAxes {
  let safeForward = Number.isFinite(forward) ? Math.max(-1, Math.min(1, forward)) : 0;
  let safeStrafe = Number.isFinite(strafe) ? Math.max(-1, Math.min(1, strafe)) : 0;
  const magnitude = Math.hypot(safeForward, safeStrafe);
  if (magnitude > 1) { safeForward /= magnitude; safeStrafe /= magnitude; }
  return { forward: safeForward, strafe: safeStrafe };
}
export function readGamepadTrigger(button?: Pick<GamepadButton, "pressed" | "value">): number {
  if (!button) return 0;
  const value = Number.isFinite(button.value) ? Math.max(0, Math.min(1, button.value)) : 0;
  return Math.max(value, button.pressed ? 1 : 0);
}
