import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { ArenaMapId } from "../../../shared/gameConfig.js";
import {
  getMinimapMapData,
  type MinimapEnemyContact,
  type MinimapMapData,
  type MinimapPlayerState,
  type MinimapRadarPing,
  type MinimapRotationMode,
  type MinimapTeammateContact,
  type MinimapWorldPoint
} from "./minimapMapData.js";
import {
  clampMinimapOpacity,
  clampMinimapSize,
  getActiveMinimapPings,
  getMinimapHeading,
  isMinimapEnemyRevealed,
  projectWorldToMinimap
} from "./minimapMath.js";
import "./Minimap.css";

export interface MinimapProps {
  mapId?: ArenaMapId;
  /** Supply custom data to support a future map before adding it to the built-in registry. */
  mapData?: MinimapMapData;
  player: MinimapPlayerState;
  teammates?: readonly MinimapTeammateContact[];
  /**
   * Pass only server-approved contacts revealed by radar, spotting or another
   * legitimate reveal mechanic. Never pass every enemy player to this prop.
   */
  revealedEnemies?: readonly MinimapEnemyContact[];
  radarPings?: readonly MinimapRadarPing[];
  /** Defaults to player-up. "north" keeps the map fixed with north at the top. */
  rotationMode?: MinimapRotationMode;
  onRotationModeChange?: (mode: MinimapRotationMode) => void;
  /** Canvas edge length in CSS pixels; clamped to 144–280. */
  size?: number;
  /** Canvas opacity from 0.35–1. */
  opacity?: number;
  className?: string;
}

interface MinimapFrameState {
  mapData: MinimapMapData;
  player: MinimapPlayerState;
  teammates: readonly MinimapTeammateContact[];
  revealedEnemies: readonly MinimapEnemyContact[];
  radarPings: readonly MinimapRadarPing[];
  rotationMode: MinimapRotationMode;
}

interface StructurePalette {
  fill: string;
  stroke: string;
  detail: string;
}

const STRUCTURE_PALETTE: Record<string, StructurePalette> = {
  neutral: { fill: "#34434b", stroke: "#70828a", detail: "rgba(197, 215, 220, 0.28)" },
  orange: { fill: "#58382e", stroke: "#c47b50", detail: "rgba(255, 184, 135, 0.32)" },
  blue: { fill: "#294653", stroke: "#5d9bb1", detail: "rgba(150, 216, 235, 0.28)" },
  olive: { fill: "#414b36", stroke: "#8a986b", detail: "rgba(203, 218, 153, 0.25)" }
};

function traceRoundedRect(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number
): void {
  const r = Math.min(radius, width / 2, height / 2);
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

function drawProjectedLine(
  context: CanvasRenderingContext2D,
  from: MinimapWorldPoint,
  to: MinimapWorldPoint,
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  const a = project(from);
  const b = project(to);
  context.beginPath();
  context.moveTo(a.x, a.y);
  context.lineTo(b.x, b.y);
  context.stroke();
}

function drawMapGrid(
  context: CanvasRenderingContext2D,
  mapData: MinimapMapData,
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  for (let x = Math.ceil(minX / 5) * 5; x <= maxX; x += 5) {
    context.strokeStyle = x === 0 ? "rgba(132, 169, 181, 0.16)" : "rgba(132, 169, 181, 0.075)";
    context.lineWidth = x === 0 ? 1 : 0.65;
    drawProjectedLine(context, { x, z: minZ }, { x, z: maxZ }, project);
  }
  for (let z = Math.ceil(minZ / 5) * 5; z <= maxZ; z += 5) {
    context.strokeStyle = z === 0 ? "rgba(132, 169, 181, 0.16)" : "rgba(132, 169, 181, 0.075)";
    context.lineWidth = z === 0 ? 1 : 0.65;
    drawProjectedLine(context, { x: minX, z }, { x: maxX, z }, project);
  }
}

function drawMapBoundary(
  context: CanvasRenderingContext2D,
  mapData: MinimapMapData,
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  const { minX, maxX, minZ, maxZ } = mapData.bounds;
  const corners = [
    project({ x: minX, z: minZ }),
    project({ x: maxX, z: minZ }),
    project({ x: maxX, z: maxZ }),
    project({ x: minX, z: maxZ })
  ];
  context.beginPath();
  context.moveTo(corners[0]!.x, corners[0]!.y);
  for (let index = 1; index < corners.length; index += 1) {
    context.lineTo(corners[index]!.x, corners[index]!.y);
  }
  context.closePath();
  context.strokeStyle = "rgba(142, 190, 205, 0.7)";
  context.lineWidth = 1.35;
  context.stroke();
}

function drawStructures(
  context: CanvasRenderingContext2D,
  mapData: MinimapMapData,
  project: (point: MinimapWorldPoint) => { x: number; y: number },
  scale: number
): void {
  for (const structure of mapData.structures) {
    const halfWidth = structure.width / 2;
    const halfDepth = structure.depth / 2;
    const corners = [
      project({ x: structure.x - halfWidth, z: structure.z - halfDepth }),
      project({ x: structure.x + halfWidth, z: structure.z - halfDepth }),
      project({ x: structure.x + halfWidth, z: structure.z + halfDepth }),
      project({ x: structure.x - halfWidth, z: structure.z + halfDepth })
    ];
    const palette = STRUCTURE_PALETTE[structure.tone ?? "neutral"] ?? STRUCTURE_PALETTE.neutral!;

    context.beginPath();
    context.moveTo(corners[0]!.x, corners[0]!.y);
    for (let index = 1; index < corners.length; index += 1) {
      context.lineTo(corners[index]!.x, corners[index]!.y);
    }
    context.closePath();
    context.fillStyle = structure.kind === "landmark" ? "#3c4b52" : palette.fill;
    context.strokeStyle = palette.stroke;
    context.lineWidth = structure.kind === "landmark" ? 0.8 : 1;
    context.fill();
    context.stroke();

    if (structure.kind === "container") {
      const grooveCount = Math.max(2, Math.floor(structure.width / 1.8));
      context.save();
      context.strokeStyle = palette.detail;
      context.lineWidth = 0.55;
      for (let groove = 1; groove < grooveCount; groove += 1) {
        const x = structure.x - halfWidth + (structure.width * groove) / grooveCount;
        drawProjectedLine(
          context,
          { x, z: structure.z - halfDepth + 0.3 },
          { x, z: structure.z + halfDepth - 0.3 },
          project
        );
      }
      context.restore();
    }

    if (structure.label && structure.width * scale > 24 && structure.depth * scale > 9) {
      const center = project({ x: structure.x, z: structure.z });
      context.save();
      context.font = "700 6px Inter, ui-sans-serif, sans-serif";
      context.textAlign = "center";
      context.textBaseline = "middle";
      context.fillStyle = "rgba(226, 237, 239, 0.78)";
      context.fillText(structure.label, center.x, center.y);
      context.restore();
    }
  }
}

function drawRadarPings(
  context: CanvasRenderingContext2D,
  pings: readonly MinimapRadarPing[],
  now: number,
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  for (const ping of getActiveMinimapPings(pings, now)) {
    const center = project(ping);
    const lifetime = Math.max(1, ping.expiresAt - ping.startedAt);
    const progress = Math.min(1, Math.max(0, (now - ping.startedAt) / lifetime));
    const phase = ((now - ping.startedAt) % 850) / 850;
    const radius = 5 + phase * 13;
    const tint = ping.kind === "objective" ? "255, 164, 91"
      : ping.kind === "sound" ? "240, 210, 120" : "88, 205, 225";

    context.save();
    context.globalAlpha = Math.max(0.08, 1 - progress);
    context.strokeStyle = "rgba(" + tint + ", 0.9)";
    context.lineWidth = 1.3;
    context.beginPath();
    context.arc(center.x, center.y, radius, 0, Math.PI * 2);
    context.stroke();
    context.globalAlpha = Math.max(0.12, (1 - progress) * 0.7);
    context.beginPath();
    context.arc(center.x, center.y, 3.2, 0, Math.PI * 2);
    context.fillStyle = "rgba(" + tint + ", 1)";
    context.fill();
    context.restore();
  }
}

function drawTeammates(
  context: CanvasRenderingContext2D,
  teammates: readonly MinimapTeammateContact[],
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  for (const teammate of teammates) {
    if (teammate.alive === false || !Number.isFinite(teammate.x) || !Number.isFinite(teammate.z)) continue;
    const point = project(teammate);
    context.save();
    context.fillStyle = "rgba(65, 169, 220, 0.18)";
    context.beginPath();
    context.arc(point.x, point.y, 7, 0, Math.PI * 2);
    context.fill();
    context.fillStyle = "#66c9f4";
    context.strokeStyle = "#e5f7ff";
    context.lineWidth = 1;
    context.beginPath();
    context.arc(point.x, point.y, 3.2, 0, Math.PI * 2);
    context.fill();
    context.stroke();
    if (teammate.name) {
      context.font = "650 7px Inter, ui-sans-serif, sans-serif";
      context.textAlign = "left";
      context.textBaseline = "middle";
      context.fillStyle = "rgba(218, 241, 248, 0.94)";
      context.shadowColor = "rgba(0, 0, 0, 0.9)";
      context.shadowBlur = 3;
      context.fillText(teammate.name.slice(0, 12), point.x + 7, point.y - 6);
    }
    context.restore();
  }
}

function drawRevealedEnemies(
  context: CanvasRenderingContext2D,
  enemies: readonly MinimapEnemyContact[],
  now: number,
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  for (const enemy of enemies) {
    if (!isMinimapEnemyRevealed(enemy, now)) continue;
    const point = project(enemy);
    const pulse = 7 + ((now % 700) / 700) * 2.5;
    context.save();
    context.strokeStyle = "rgba(255, 92, 83, 0.8)";
    context.lineWidth = 1;
    context.beginPath();
    context.arc(point.x, point.y, pulse, 0, Math.PI * 2);
    context.stroke();
    context.translate(point.x, point.y);
    context.rotate(Math.PI / 4);
    context.fillStyle = "#f05c55";
    context.strokeStyle = "#ffe2dc";
    context.lineWidth = 0.9;
    context.fillRect(-3.7, -3.7, 7.4, 7.4);
    context.strokeRect(-3.7, -3.7, 7.4, 7.4);
    context.restore();
  }
}

function drawPlayer(
  context: CanvasRenderingContext2D,
  player: MinimapPlayerState,
  rotationMode: MinimapRotationMode,
  project: (point: MinimapWorldPoint) => { x: number; y: number }
): void {
  const point = project(player);
  const heading = getMinimapHeading(player.yaw, rotationMode);
  context.save();
  context.translate(point.x, point.y);
  context.rotate(heading);

  context.beginPath();
  context.moveTo(0, 0);
  context.arc(0, 0, 23, -0.34, 0.34);
  context.closePath();
  context.fillStyle = "rgba(240, 120, 53, 0.13)";
  context.fill();

  context.beginPath();
  context.moveTo(10, 0);
  context.lineTo(-5.5, -5.5);
  context.lineTo(-3, 0);
  context.lineTo(-5.5, 5.5);
  context.closePath();
  context.fillStyle = "#ff9a5e";
  context.strokeStyle = "#fff1e7";
  context.lineWidth = 1.1;
  context.fill();
  context.stroke();

  context.beginPath();
  context.arc(0, 0, 2.1, 0, Math.PI * 2);
  context.fillStyle = "#fff7f1";
  context.fill();
  context.restore();
}

function drawMinimap(
  context: CanvasRenderingContext2D,
  state: MinimapFrameState,
  size: number,
  now: number
): void {
  const { mapData, player, rotationMode } = state;
  const padding = 8;
  const bounds = mapData.bounds;
  const scale = Math.min(
    (size - padding * 2) / Math.max(1, bounds.maxX - bounds.minX),
    (size - padding * 2) / Math.max(1, bounds.maxZ - bounds.minZ)
  );
  const project = (point: MinimapWorldPoint) =>
    projectWorldToMinimap(point, mapData, size, rotationMode, player, padding);

  context.clearRect(0, 0, size, size);
  const background = context.createLinearGradient(0, 0, size, size);
  background.addColorStop(0, "#18262d");
  background.addColorStop(1, "#0d171d");
  context.fillStyle = background;
  context.fillRect(0, 0, size, size);

  context.save();
  traceRoundedRect(context, 3, 3, size - 6, size - 6, 11);
  context.clip();
  context.fillStyle = "rgba(7, 15, 20, 0.3)";
  context.fillRect(0, 0, size, size);

  drawMapGrid(context, mapData, project);
  drawMapBoundary(context, mapData, project);
  drawStructures(context, mapData, project, scale);
  drawRadarPings(context, state.radarPings, now, project);
  drawTeammates(context, state.teammates, project);
  drawRevealedEnemies(context, state.revealedEnemies, now, project);
  drawPlayer(context, player, rotationMode, project);
  context.restore();

  traceRoundedRect(context, 3, 3, size - 6, size - 6, 11);
  context.strokeStyle = "rgba(172, 205, 216, 0.24)";
  context.lineWidth = 1;
  context.stroke();
}

export function Minimap(props: MinimapProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [localRotationMode, setLocalRotationMode] = useState<MinimapRotationMode>(props.rotationMode ?? "player");
  const safeSize = clampMinimapSize(props.size ?? 192);
  const safeOpacity = clampMinimapOpacity(props.opacity ?? 0.92);
  const rotationMode = props.onRotationModeChange
    ? props.rotationMode ?? localRotationMode
    : localRotationMode;
  const mapData = props.mapData ?? getMinimapMapData(props.mapId ?? "industrial");

  const frameRef = useRef<MinimapFrameState>({
    mapData,
    player: props.player,
    teammates: props.teammates ?? [],
    revealedEnemies: props.revealedEnemies ?? [],
    radarPings: props.radarPings ?? [],
    rotationMode
  });
  frameRef.current = {
    mapData,
    player: props.player,
    teammates: props.teammates ?? [],
    revealedEnemies: props.revealedEnemies ?? [],
    radarPings: props.radarPings ?? [],
    rotationMode
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d", { alpha: true });
    if (!canvas || !context) return;

    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.round(safeSize * pixelRatio);
    canvas.height = Math.round(safeSize * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.imageSmoothingEnabled = true;

    let animationFrame = 0;
    let lastDraw = 0;
    const draw = (timestamp: number) => {
      if (timestamp - lastDraw >= 1000 / 30) {
        drawMinimap(context, frameRef.current, safeSize, Date.now());
        lastDraw = timestamp;
      }
      animationFrame = window.requestAnimationFrame(draw);
    };

    animationFrame = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(animationFrame);
  }, [safeSize]);

  const handleRotationToggle = () => {
    const nextMode: MinimapRotationMode = rotationMode === "player" ? "north" : "player";
    setLocalRotationMode(nextMode);
    props.onRotationModeChange?.(nextMode);
  };

  const compassRotation = rotationMode === "player" ? props.player.yaw : 0;
  const style = {
    "--sc-minimap-size": safeSize + "px",
    "--sc-minimap-opacity": String(safeOpacity),
    "--sc-minimap-compass-rotation": compassRotation + "rad"
  } as CSSProperties;
  const visibleEnemyCount = (props.revealedEnemies ?? []).filter((enemy) =>
    isMinimapEnemyRevealed(enemy, Date.now())
  ).length;

  return (
    <section
      className={"sc-minimap " + (props.className ?? "")}
      style={style}
      aria-label={mapData.title + " tactical minimap"}
      data-rotation={rotationMode}
    >
      <div className="sc-minimap-shell">
        <header className="sc-minimap-header">
          <div className="sc-minimap-heading">
            <span className="sc-minimap-live-dot" />
            <span>TACTICAL MAP</span>
          </div>
          <button
            className="sc-minimap-mode"
            type="button"
            onClick={handleRotationToggle}
            aria-label={rotationMode === "player" ? "Switch minimap to north-up mode" : "Switch minimap to player-up mode"}
            aria-pressed={rotationMode === "north"}
            title="Toggle map orientation"
          >
            <span className="sc-minimap-mode-icon">↑</span>
            {rotationMode === "player" ? "PLAYER UP" : "NORTH UP"}
          </button>
        </header>

        <div className="sc-minimap-stage">
          <canvas
            ref={canvasRef}
            className="sc-minimap-canvas"
            aria-label={
              mapData.title + ". " + (props.teammates?.length ?? 0) +
              " teammate markers and " + visibleEnemyCount + " revealed enemy contacts."
            }
            role="img"
          />
          <div className="sc-minimap-compass" aria-label={rotationMode === "north" ? "North is up" : "Compass rotates with player"}>
            <span className="sc-minimap-compass-n">N</span>
            <span className="sc-minimap-compass-needle">▲</span>
          </div>
          <span className="sc-minimap-map-code">{mapData.code}</span>
        </div>

        <footer className="sc-minimap-footer">
          <span><i className="sc-minimap-key-player" /> YOU</span>
          <span><i className="sc-minimap-key-team" /> SQUAD</span>
          <span><i className="sc-minimap-key-enemy" /> REVEALED</span>
        </footer>
      </div>
    </section>
  );
}

export default Minimap;
