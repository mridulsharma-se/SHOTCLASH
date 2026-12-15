import type { GameModeContext, GameModeId, ServerGameMode } from "../../../shared/gameModes.js";
import { CaptureTheFlagMode } from "./CaptureTheFlagMode.js";
import { GunGameMode } from "./GunGameMode.js";
import { HardpointMode } from "./HardpointMode.js";

export function createServerGameMode(
  mode: GameModeId,
  context: GameModeContext,
  scoreLimit: number
): ServerGameMode | null {
  switch (mode) {
    case "gungame":
      return new GunGameMode(context);
    case "ctf":
      return new CaptureTheFlagMode(context, scoreLimit);
    case "hardpoint":
      return new HardpointMode(context, scoreLimit);
    default:
      return null;
  }
}
