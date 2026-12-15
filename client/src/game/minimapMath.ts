import type {
  MinimapEnemyContact,
  MinimapMapData,
  MinimapPlayerState,
  MinimapRadarPing,
  MinimapRotationMode,
  MinimapWorldPoint
} from "./minimapMapData.js";

export interface MinimapCanvasPoint {
  x: number;
  y: number;
}

export const MINIMAP_MIN_SIZE = 144;
export const MINIMAP_MAX_SIZE = 280;
export const MINIMAP_DEFAULT_SIZE = 192;

export function clampMinimapSize(value: number): number {
  if (!Number.isFinite(value)) return MINIMAP_DEFAULT_SIZE;
  return Math.round(Math.min(MINIMAP_MAX_SIZE, Math.max(MINIMAP_MIN_SIZE, value)));
}

export function clampMinimapOpacity(value: number): number {
  if (!Number.isFinite(value)) return 0.92;
  return Math.min(1, Math.max(0.35, value));
}

/**
 * Convert an arena X/Z coordinate to canvas coordinates.
 * North-up displays the full map; player-up keeps the local player centered
 * and rotates the world so the player's forward direction remains upward.
 */
export function projectWorldToMinimap(
  point: MinimapWorldPoint,
  map: MinimapMapData,
  size: number,
  rotationMode: MinimapRotationMode,
  player: MinimapPlayerState,
  padding = 8
): MinimapCanvasPoint {
  const bounds = map.bounds;
  const worldWidth = Math.max(1, bounds.maxX - bounds.minX);
  const worldDepth = Math.max(1, bounds.maxZ - bounds.minZ);
  const available = Math.max(1, size - padding * 2);
  const scale = Math.min(available / worldWidth, available / worldDepth);

  if (rotationMode === "north") {
    const mapWidth = worldWidth * scale;
    const mapDepth = worldDepth * scale;
    const offsetX = (size - mapWidth) / 2;
    const offsetY = (size - mapDepth) / 2;
    return {
      x: offsetX + (point.x - bounds.minX) * scale,
      y: offsetY + (point.z - bounds.minZ) * scale
    };
  }

  const dx = point.x - player.x;
  const dz = point.z - player.z;
  const cosine = Math.cos(player.yaw);
  const sine = Math.sin(player.yaw);

  return {
    x: size / 2 + (cosine * dx - sine * dz) * scale,
    y: size / 2 + (sine * dx + cosine * dz) * scale
  };
}

/** Canvas angle measured from +X; the marker shape points along +X by default. */
export function getMinimapHeading(yaw: number, rotationMode: MinimapRotationMode): number {
  return rotationMode === "player" ? -Math.PI / 2 : yaw - Math.PI / 2;
}

const VALID_REVEAL_SOURCES = new Set(["radar", "spotting", "recon", "team-intel"]);

/**
 * Defense-in-depth only: the caller must already have received this contact
 * through a server-approved reveal channel. Expired or malformed contacts are
 * never drawn, and the component never accepts an unfiltered enemy roster.
 */
export function isMinimapEnemyRevealed(contact: MinimapEnemyContact, now: number): boolean {
  return Number.isFinite(contact.x)
    && Number.isFinite(contact.z)
    && Number.isFinite(contact.revealedUntil)
    && contact.revealedUntil > now
    && VALID_REVEAL_SOURCES.has(contact.revealSource);
}

export function getActiveMinimapPings(
  pings: readonly MinimapRadarPing[],
  now: number
): readonly MinimapRadarPing[] {
  return pings.filter((ping) =>
    Number.isFinite(ping.x)
    && Number.isFinite(ping.z)
    && Number.isFinite(ping.startedAt)
    && Number.isFinite(ping.expiresAt)
    && ping.startedAt <= now
    && ping.expiresAt > now
  );
}
