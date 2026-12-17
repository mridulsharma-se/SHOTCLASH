import * as THREE from "three";
import { GameAudio } from "./GameAudio.js";
import type { TrainingTelemetryEvent } from "../training/academyTypes.js";
import RAPIER from "@dimforge/rapier3d-compat";
import { MOVEMENT, WEAPONS, type ArenaMapId, type WeaponId } from "../../../shared/gameConfig.js";
import { neutralMovementInput, simulateMovementStep, type MovementInput, type PlayerMovementState } from "../../../shared/movement.js";
import { applyGamepadDeadZone, normalizeMovementAxes, readGamepadTrigger } from "./gamepadInput.js";
import { getArenaBlockers, type ArenaAabb } from "../../../shared/arenaGeometry.js";
import { rayAabbIntersection } from "../../../shared/combat.js";
import { getWeaponAdsPosition, WEAPON_VIEWMODELS } from "../../../shared/weaponViewmodels.js";
import { loadWeaponModel } from "./WeaponAssetLoader.js";
import { WeaponAnimationController } from "./WeaponAnimationController.js";
import {
  TRAINING_RANGE_CAMERA_HEIGHT,
  TRAINING_RANGE_PITCH,
  TRAINING_RANGE_SPAWN,
  TRAINING_RANGE_TARGETS,
  TRAINING_RANGE_TARGET_Z,
  TRAINING_RANGE_TARGET_Y,
  getTrainingTargetX,
  calculateTrainingAccuracy
} from "../../../shared/trainingRange.js";
import {
  angleDifference, chooseSafeSpawn, createNavigationGrid, findPath, getBotDifficultyProfile,
  getBotHitChance, getWeaponForDistance, hasLineOfSight, isAttackReady, isPointWalkable, isRespawnReady,
  nextBotRandom, rotateAngleToward, type BotBehaviorState, type BotDifficulty, type BotPoint,
  type NavigationGrid
} from "./BotAI.js";
import { addIndustrialDressing, createIndustrialMaterials } from "./IndustrialDressing.js";
import { CharacterAssets, type CharacterInstance } from "./CharacterAssets.js";
import type { ReplayPlaybackPlayer } from "./ReplayPlayer.js";
import { PerformanceOverlay } from "./PerformanceOverlay.js";

export interface PlayerSnapshot {
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  team: number;
  vx: number;
  vy: number;
  vz: number;
  grounded: boolean;
  jumpHeld: boolean;
  lastProcessedInput: number;
  serverTick: number;
}

export interface NetworkHandlers {
  onInput?: (input: MovementInput) => void;
  onShoot?: (aim: { yaw: number; pitch: number; sequence: number; clientTimestamp: number }) => void;
  onReload?: () => void;
  onEquip?: (weaponId: WeaponId) => void;
}

export type GraphicsQuality = "LOW" | "MEDIUM" | "HIGH";
export type ShadowQuality = "OFF" | GraphicsQuality;
export interface GraphicsSettings { renderScale: number; shadowQuality: ShadowQuality; textureQuality: GraphicsQuality; effectsQuality: GraphicsQuality; fieldOfView: number; }
export interface GamepadSettings { deadZone: number; lookSensitivity: number; }
export interface RuntimeStatus { kind: "info" | "warning" | "error"; message: string; }
const DEFAULT_GRAPHICS_SETTINGS: GraphicsSettings = { renderScale: 1, shadowQuality: "MEDIUM", textureQuality: "MEDIUM", effectsQuality: "MEDIUM", fieldOfView: 90 };

type PracticeEvent = "hit" | "kill" | "damage" | "respawn";

export interface TrainingStats {
  score: number; hits: number; shots: number; accuracy: number;
  ammo: number; magazine: number; weaponId: WeaponId;
  reloading: boolean; lastShotHit: boolean;
  health: number; botKills: number; deaths: number; botsAlive: number;
  lastEvent: PracticeEvent | null; eventId: number;
}

interface PracticeTarget {
  group: THREE.Group; hitMesh: THREE.Mesh; baseX: number;
  amplitude: number; speed: number; phase: number;
  active: boolean; respawnAt: number; activatedAt: number;
}

interface PracticeBot {
  id: number;
  group: THREE.Group;
  fallbackGroup: THREE.Group | null;
  character: CharacterInstance | null;
  hitMeshes: THREE.Mesh[];
  muzzleFlash: THREE.Mesh;
  health: number;
  alive: boolean;
  respawnAt: number;
  deathVisibleUntil: number;
  nextShotAt: number;
  patrolIndex: number;
  strafeSign: number;
  walkPhase: number;
  state: BotBehaviorState;
  stateUntil: number;
  nextDecisionAt: number;
  destinationX: number;
  destinationZ: number;
  coverX: number;
  coverZ: number;
  coverCooldownUntil: number;
  coverHoldUntil: number;
  hasVisualContact: boolean;
  reactionReadyAt: number;
  lastSeenAt: number;
  lastSeenX: number;
  lastSeenZ: number;
  weaponId: WeaponId;
  ammo: number;
  ammoByWeapon: Record<WeaponId, number>;
  reloadingUntil: number;
  burstShotsRemaining: number;
  burstPauseUntil: number;
  path: Float32Array;
  pathIndex: number;
  pathTargetX: number;
  pathTargetZ: number;
  nextPathAt: number;
  lastProgressAt: number;
  lastWaypointDistance: number;
  rngState: number;
  muzzleFlashUntil: number;
  damageFlashUntil: number;
}

interface ShellCasing {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  expiresAt: number;
}

interface ImpactParticle {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
}

interface ImpactEffect {
  particles: ImpactParticle[];
  expiresAt: number;
}

interface RemoteSnapshot {
  x: number;
  y: number;
  z: number;
  yaw: number;
  serverTick: number;
  receivedAt: number;
}

interface RemotePlayer {
  group: THREE.Group;
  target: THREE.Vector3;
  targetYaw: number;
  team: number;
  snapshots: RemoteSnapshot[];
  lastServerTick: number;
  fallbackGroup: THREE.Group | null;
  character: CharacterInstance | null;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  walkPhase: number;
  movementSpeed: number;
  teamMarker: THREE.Mesh;
  muzzleFlash: THREE.Mesh;
  muzzleFlashUntil: number;
}

const PRACTICE_BOT_SPAWNS: readonly BotPoint[] = [
  { x: -25, z: -25 }, { x: 25, z: -25 }, { x: 25, z: 25 }, { x: -25, z: 25 },
  { x: -25, z: 0 }, { x: 25, z: 0 }, { x: 0, z: -25 }, { x: 0, z: 25 }
];
const PRACTICE_PLAYER_SPAWNS: readonly BotPoint[] = [
  { x: 0, z: 18 }, { x: 0, z: -25 }, { x: -25, z: 0 }, { x: 25, z: 0 },
  { x: 0, z: 25 }, { x: -25, z: -25 }, { x: 25, z: -25 }, { x: 25, z: 25 }
];

interface ObjectResourceDisposal {
  geometries: Set<THREE.BufferGeometry>;
  materials: Set<THREE.Material>;
  textures: Set<THREE.Texture>;
  skeletons: Set<THREE.Skeleton>;
}

function createObjectResourceDisposal(): ObjectResourceDisposal {
  return {
    geometries: new Set<THREE.BufferGeometry>(),
    materials: new Set<THREE.Material>(),
    textures: new Set<THREE.Texture>(),
    skeletons: new Set<THREE.Skeleton>()
  };
}

function disposeObject3DResources(
  root: THREE.Object3D,
  disposed: ObjectResourceDisposal = createObjectResourceDisposal()
): void {
  root.traverse((object) => {
    const renderable = object as THREE.Object3D & {
      geometry?: THREE.BufferGeometry;
      material?: THREE.Material | THREE.Material[];
    };
    const geometry = renderable.geometry;
    if (geometry && !disposed.geometries.has(geometry)) {
      disposed.geometries.add(geometry);
      geometry.dispose();
    }

    if (object instanceof THREE.SkinnedMesh && !disposed.skeletons.has(object.skeleton)) {
      disposed.skeletons.add(object.skeleton);
      object.skeleton.dispose();
    }

    const objectMaterials = renderable.material
      ? Array.isArray(renderable.material) ? renderable.material : [renderable.material]
      : [];
    for (const material of objectMaterials) {
      if (disposed.materials.has(material)) continue;
      disposed.materials.add(material);
      for (const value of Object.values(material) as unknown[]) {
        if (value instanceof THREE.Texture && !disposed.textures.has(value)) {
          disposed.textures.add(value);
          value.dispose();
        }
      }
      material.dispose();
    }
  });
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly mapId: ArenaMapId;
  private readonly arenaBlockers: readonly ArenaAabb[];
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(90, 1, 0.08, 180);
  private keyLight: THREE.DirectionalLight | null = null;
  private readonly clock = new THREE.Clock();
  private readonly audio = new GameAudio();
  private renderer!: THREE.WebGLRenderer;
  private performanceOverlay: PerformanceOverlay | null = null;
  private world!: RAPIER.World;
  private playerBody!: RAPIER.RigidBody;
  private weaponGroup!: THREE.Group;
  private weaponFallbackRoot: THREE.Group | null = null;
  private weaponModelRoot: THREE.Group | null = null;
  private weaponHandsRoot: THREE.Group | null = null;
  private weaponEffectsRoot: THREE.Group | null = null;
  private weaponAdsMarker: [number, number, number] | null = null;
  private weaponMuzzleMarker: THREE.Object3D | null = null;
  private weaponEjectMarker: THREE.Object3D | null = null;
  private readonly scratchMuzzleWorldPosition = new THREE.Vector3();
  private readonly scratchMuzzleLocalPosition = new THREE.Vector3();
  private readonly scratchEjectWorldPosition = new THREE.Vector3();
  private weaponAnimationController: WeaponAnimationController | null = null;
  private weaponLoadGeneration = 0;
  private sniperZoomFov = 38;
  private muzzleFlash!: THREE.Mesh;
  private muzzleLight!: THREE.PointLight;
  private readonly keys = new Set<string>();
  private readonly remotes = new Map<string, RemotePlayer>();
  private replaySyntheticTick = 0;
  private focused = true;
  private contextLost = false;
  private animationRunning = false;
  private eventsBound = false;
  private started = false;
  private mouseFiring = false;
  private mouseAiming = false;
  private gamepadFiring = false;
  private gamepadAiming = false;
  private gamepadJump = false;
  private gamepadNeedsNeutral = false;
  private gamepadConnected = false;
  private gamepadIndex: number | null = null;
  private readonly gamepadMove = new THREE.Vector2();
  private readonly gamepadPreviousButtons = new Set<number>();
  private gamepadSettings: GamepadSettings = { deadZone: 0.16, lookSensitivity: 2.2 };
  private graphicsSettings: GraphicsSettings = { ...DEFAULT_GRAPHICS_SETTINGS };
  private runtimeStatusHandler: ((status: RuntimeStatus | null) => void) | null = null;
  private gamepadStatusHandler: ((connected: boolean, id?: string) => void) | null = null;
  private readonly characterAssets = new CharacterAssets();
  private readonly shellCasings: ShellCasing[] = [];
  private readonly shellCasingGeometries = new Map<WeaponId, THREE.CylinderGeometry>();
  private shellCasingMaterial: THREE.MeshStandardMaterial | null = null;
  private readonly impactEffects: ImpactEffect[] = [];
  private yaw = 0;
  private pitch = 0;
  private sensitivity = 0.0021;
  private weaponId: WeaponId = "assaultRifle";
  private accumulator = 0;
  private networked = false;
  private movementState: PlayerMovementState = {
    x: 0, y: MOVEMENT.groundY, z: 18,
    vx: 0, vy: 0, vz: 0, yaw: 0,
    grounded: true, jumpWasDown: false
  };
  private readonly inputHistory: MovementInput[] = [];
  private nextInputSequence = 0;
  private lastAckedInput = 0;
  private lastServerTick = -1;
  private shootFlashUntil = 0;
  private lastLocalShotAt = Number.NEGATIVE_INFINITY;
  private shotSequence = 0;
  private lastFootstepAt = 0;
  private firing = false;
  private aiming = false;
  private disposed = false;
  private paused = false;
  private pointerLockObserved = false;
  private onPauseChange?: (paused: boolean) => void;
  private onDamageDirection?: (angle: number) => void;
  private handlers: NetworkHandlers = {};
  private animationFrame = 0;
  private trainingMode = false;
  private readonly practiceTargets: PracticeTarget[] = [];
  private readonly practiceBots: PracticeBot[] = [];
  private readonly practiceNavigationGrid: NavigationGrid;
  private botDifficulty: BotDifficulty = "NORMAL";
  private practiceEventId = 0;
  private practiceLastEvent: PracticeEvent | null = null;
  private botMode = false;
  private practiceHealth = 100;
  private practiceBotKills = 0;
  private practiceDeaths = 0;
  private practicePlayerRespawnAt = 0;
  private readonly practicePatrolPoints = [
    new THREE.Vector3(-25, 0, -25), new THREE.Vector3(0, 0, -25),
    new THREE.Vector3(25, 0, -25), new THREE.Vector3(25, 0, 0),
    new THREE.Vector3(25, 0, 25), new THREE.Vector3(0, 0, 25),
    new THREE.Vector3(-25, 0, 25), new THREE.Vector3(-25, 0, 0)
  ];
  private readonly practiceRaycaster = new THREE.Raycaster();
  private readonly practiceNdc = new THREE.Vector2();
  private readonly practiceAmmoByWeapon = new Map<WeaponId, number>();
  private practiceAmmo = WEAPONS.assaultRifle.magazine;
  private practiceReloading = false;
  private practiceReloadTimer: number | null = null;
  private practiceScore = 0;
  private practiceHits = 0;
  private practiceShots = 0;
  private lastPracticeTelemetryShotAt = 0;
  private onPracticeUpdate?: (stats: TrainingStats) => void;
  private onTrainingTelemetry?: (event: TrainingTelemetryEvent) => void;
  private practiceCoverActive = false;
  private practiceCoverStartedAt = 0;
  private weaponRecoil = 0;
  private cameraRecoil = 0;
  private reloadAnimationStart = 0;
  private reloadAnimationDuration = 0;
  private reloadAnimationActive = false;

  constructor(canvas: HTMLCanvasElement, mapId: ArenaMapId = "industrial") {
    this.canvas = canvas;
    this.mapId = mapId;
    this.arenaBlockers = getArenaBlockers(mapId);
    this.practiceNavigationGrid = createNavigationGrid(this.arenaBlockers);
  }

  async start(): Promise<void> {
    if (this.started || this.disposed) return;
    this.started = true;
    await RAPIER.init();
    if (this.disposed) return;
    try {
      this.focused = !document.hidden && document.hasFocus();
      this.world = new RAPIER.World({ x: 0, y: -19.5, z: 0 });
      this.buildArena();
      this.buildPhysics();
      this.buildWeapon();
      // WeaponAssetLoader fetches only the active weapon. Other GLBs load on
      // first selection and remain cached for subsequent switches.
      void this.characterAssets.preload().then(() => this.applyGraphicsSettings()).catch(() => undefined);
      this.bindEvents();
      this.setupRenderer();
      this.canvas.dataset.weaponId = this.weaponId;
      this.canvas.dataset.aiming = "false";
      this.canvas.dataset.firing = "false";
      this.canvas.dataset.remoteCharacterCount = String(this.remotes.size);
      this.resetFrameTiming();
      this.detectConnectedGamepad();
      if (!this.focused) {
        this.setPaused(true);
        this.reportRuntimeStatus({ kind: "info", message: "The game is paused while this tab is inactive. Return here and press Resume to continue." });
      }
      this.startAnimationLoop();
      this.canvas.dataset.engineReady = "true";
    } catch (error) {
      this.stopAnimationLoop();
      this.unbindEvents();
      try { this.renderer?.dispose(); } catch { /* WebGL may already be unavailable. */ }
      this.renderer = undefined as unknown as THREE.WebGLRenderer;
      this.reportRuntimeStatus({ kind: "error", message: "SHOTCLASH could not initialize its renderer. " + (error instanceof Error ? error.message : "Unknown graphics error.") });
      throw error;
    }
  }

  setNetworkHandlers(handlers: NetworkHandlers): void {
    this.handlers = handlers;
    this.networked = typeof handlers.onInput === "function";
    if (this.paused) this.sendNeutralMovementInput();
  }
  setRuntimeStatusHandler(handler: (status: RuntimeStatus | null) => void): void { this.runtimeStatusHandler = handler; }
  setGamepadStatusHandler(handler: (connected: boolean, id?: string) => void): void {
    this.gamepadStatusHandler = handler;
    if (this.gamepadConnected && this.gamepadIndex !== null && typeof navigator !== "undefined") {
      const pad = navigator.getGamepads?.()[this.gamepadIndex];
      handler(true, pad?.id);
    }
  }
  setGraphicsSettings(settings: GraphicsSettings): void {
    this.graphicsSettings = {
      renderScale: THREE.MathUtils.clamp(settings.renderScale, 0.5, 1.5),
      shadowQuality: settings.shadowQuality, textureQuality: settings.textureQuality,
      effectsQuality: settings.effectsQuality, fieldOfView: THREE.MathUtils.clamp(settings.fieldOfView, 70, 110)
    };
    this.applyGraphicsSettings();
  }
  setGamepadSettings(settings: GamepadSettings): void {
    this.gamepadSettings = { deadZone: THREE.MathUtils.clamp(settings.deadZone, 0.05, 0.4), lookSensitivity: THREE.MathUtils.clamp(settings.lookSensitivity, 0.5, 5) };
  }

  setPauseHandler(handler?: (paused: boolean) => void): void {
    this.onPauseChange = handler;
  }

  setDamageDirectionHandler(handler?: (angle: number) => void): void {
    this.onDamageDirection = handler;
  }

  setTrainingTelemetryHandler(handler?: (event: TrainingTelemetryEvent) => void): void {
    this.onTrainingTelemetry = handler;
  }

  setPaused(paused: boolean): void {
    if (this.disposed) return;
    if (!paused) {
      if (this.paused && this.focused && !this.contextLost && !document.hidden) {
        this.paused = false;
        this.resetFrameTiming();
        this.onPauseChange?.(false);
      }
      return;
    }
    const pauseChanged = !this.paused;
    this.paused = true;
    if (pauseChanged) this.onPauseChange?.(true);
    // Run cleanup even when already paused: blur, visibility and pointer-lock
    // events can arrive in different orders across browsers.
    this.keys.clear();
    this.mouseFiring = this.mouseAiming = false;
    this.gamepadFiring = this.gamepadAiming = this.gamepadJump = false;
    this.gamepadMove.set(0, 0);
    this.gamepadNeedsNeutral = true;
    this.gamepadPreviousButtons.clear();
    this.firing = this.aiming = false;
    this.canvas.dataset.firing = "false";
    this.canvas.dataset.aiming = "false";
    this.movementState = { ...this.movementState, vx: 0, vy: 0, vz: 0, jumpWasDown: false };
    if (this.playerBody) this.playerBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    if (this.networked) this.sendNeutralMovementInput();
    this.audio.suspendForFocusLoss();
    this.resetFrameTiming();
    if (document.pointerLockElement === this.canvas) { try { document.exitPointerLock(); } catch { /* Already unlocked. */ } }
  }
  resume(): void {
    if (this.disposed || this.contextLost || document.hidden) return;
    this.audio.resumeFromUserGesture();
    this.resetFrameTiming();
    if (document.pointerLockElement === this.canvas) { this.setPaused(false); return; }
    try {
      const request = this.canvas.requestPointerLock();
      void Promise.resolve(request).catch(() => this.showPointerLockFailure());
    } catch { this.showPointerLockFailure(); }
  }

  getDamageDirection(origin: { x: number; z: number }): number {
    const dx = origin.x - this.movementState.x;
    const dz = origin.z - this.movementState.z;
    const forwardX = -Math.sin(this.yaw);
    const forwardZ = -Math.cos(this.yaw);
    const rightX = Math.cos(this.yaw);
    const rightZ = -Math.sin(this.yaw);
    return Math.atan2(dx * rightX + dz * rightZ, dx * forwardX + dz * forwardZ) * 180 / Math.PI;
  }

  setBotDifficulty(difficulty: BotDifficulty): void {
    this.botDifficulty = difficulty;
  }

  setTrainingMode(enabled: boolean, onUpdate?: (stats: TrainingStats) => void, options: { bots?: boolean } = {}): void {
    this.trainingMode = enabled;
    this.botMode = enabled && options.bots === true;
    this.onPracticeUpdate = onUpdate;
    if (!enabled) return;
    this.practiceAmmoByWeapon.clear();
    for (const weaponId of Object.keys(WEAPONS) as WeaponId[]) {
      this.practiceAmmoByWeapon.set(weaponId, WEAPONS[weaponId].magazine);
    }
    this.practiceAmmo = WEAPONS[this.weaponId].magazine;
    this.practiceReloading = false;
    this.practiceScore = 0;
    this.practiceHits = 0;
    this.practiceShots = 0;
    this.lastPracticeTelemetryShotAt = 0;
    this.practiceCoverActive = false;
    this.practiceCoverStartedAt = 0;
    this.practiceHealth = 100;
    this.practiceBotKills = 0;
    this.practiceDeaths = 0;
    this.practicePlayerRespawnAt = 0;
    this.practiceEventId = 0;
    this.practiceLastEvent = null;
    if (this.botMode) {
      this.buildPracticeBots();
    } else {
      // Offline target practice uses a dedicated lane, independent of either live map's spawn layout.
      const spawn = TRAINING_RANGE_SPAWN;
      this.movementState = {
        x: spawn.x, y: spawn.y, z: spawn.z,
        vx: 0, vy: 0, vz: 0, yaw: spawn.yaw,
        grounded: true, jumpWasDown: false
      };
      this.inputHistory.length = 0;
      this.lastAckedInput = 0;
      this.nextInputSequence = 0;
      this.lastServerTick = -1;
      this.playerBody.setTranslation({ x: spawn.x, y: spawn.y, z: spawn.z }, true);
      this.yaw = spawn.yaw;
      this.pitch = TRAINING_RANGE_PITCH;
      this.keys.clear();
      this.firing = false;
      this.aiming = false;
      this.weaponRecoil = 0;
      this.cameraRecoil = 0;
      this.lastLocalShotAt = Number.NEGATIVE_INFINITY;
      this.camera.rotation.order = "YXZ";
      this.camera.rotation.set(this.pitch, this.yaw, 0);
      this.camera.position.set(spawn.x, spawn.y + TRAINING_RANGE_CAMERA_HEIGHT, spawn.z);
      this.camera.updateMatrixWorld(true);

      this.buildPracticeTargets();
      const now = performance.now();
      for (const target of this.practiceTargets) {
        target.active = true;
        target.group.visible = true;
        target.respawnAt = 0;
        target.activatedAt = now;
        target.group.position.x = getTrainingTargetX(target, now);
      }
    }
    this.emitPracticeStats();
  }

  reconcileMovement(snapshot: PlayerSnapshot): void {
    if (!this.playerBody || snapshot.serverTick <= this.lastServerTick) return;
    this.lastServerTick = snapshot.serverTick;
    this.lastAckedInput = Math.max(this.lastAckedInput, snapshot.lastProcessedInput);
    while (this.inputHistory.length > 0 && this.inputHistory[0]!.sequence <= this.lastAckedInput) {
      this.inputHistory.shift();
    }

    this.movementState = {
      x: snapshot.x, y: snapshot.y, z: snapshot.z,
      vx: snapshot.vx, vy: snapshot.vy, vz: snapshot.vz,
      yaw: snapshot.yaw, grounded: snapshot.grounded,
      jumpWasDown: snapshot.jumpHeld
    };
    for (const input of this.inputHistory) {
      this.movementState = simulateMovementStep(
        this.movementState, input, this.arenaBlockers, MOVEMENT.fixedDeltaSeconds
      );
    }
    this.playerBody.setTranslation({
      x: this.movementState.x, y: this.movementState.y, z: this.movementState.z
    }, true);
  }

  setLocalPosition(position: {
    x: number; y: number; z: number; yaw?: number;
    vx?: number; vy?: number; vz?: number; grounded?: boolean; jumpHeld?: boolean;
    lastProcessedInput?: number; serverTick?: number;
  }): void {
    if (!this.playerBody) return;
    this.lastAckedInput = Math.max(this.lastAckedInput, position.lastProcessedInput ?? 0);
    this.nextInputSequence = Math.max(this.nextInputSequence, this.lastAckedInput);
    this.inputHistory.length = 0;
    if (typeof position.serverTick === "number") this.lastServerTick = position.serverTick;
    if (typeof position.yaw === "number") this.yaw = position.yaw;
    this.movementState = {
      x: position.x, y: position.y, z: position.z,
      vx: position.vx ?? 0, vy: position.vy ?? 0, vz: position.vz ?? 0,
      yaw: position.yaw ?? this.yaw,
      grounded: position.grounded ?? true,
      jumpWasDown: position.jumpHeld ?? false
    };
    this.playerBody.setTranslation({ x: position.x, y: position.y, z: position.z }, true);
  }

  setWeaponVisual(weaponId: WeaponId): void {
    if (this.weaponId === weaponId) return;
    this.buildWeapon(weaponId);
  }

  getAim(): { yaw: number; pitch: number } {
    return { yaw: this.yaw, pitch: this.pitch };
  }

  playReloadAnimation(durationMs = WEAPONS[this.weaponId].reloadMs): void {
    this.audio.playReload(this.weaponId);
    this.reloadAnimationStart = performance.now();
    this.reloadAnimationDuration = Math.max(350, durationMs);
    // Prefer the authored GLTF animation. Keep the legacy procedural swing as
    // a fallback for weapons whose current GLB does not yet contain SC_Reload.
    const started = this.weaponAnimationController?.playReload() ?? false;
    this.canvas.dataset.lastAnimationRequest = `SC_Reload:${started ? "started" : "unavailable"}`;
    this.reloadAnimationActive = !started;
  }

  /** Play the optional first-person inspection animation when the active GLB provides it. */
  playInspectAnimation(): boolean {
    if (this.disposed) return false;
    const started = this.weaponAnimationController?.playInspect() ?? false;
    this.canvas.dataset.lastAnimationRequest = `SC_Inspect:${started ? "started" : "unavailable"}`;
    return started;
  }

  playHitConfirm(): void { this.audio.playHitConfirm(); }

  playRemoteShot(sessionId: string, weaponId: WeaponId, source: { x: number; y: number; z: number }): void {
    const remote = this.remotes.get(sessionId);
    if (remote) {
      remote.muzzleFlashUntil = performance.now() + 68;
      remote.muzzleFlash.visible = true;
    }
    const listener = this.playerBody.translation();
    this.audio.playSpatialShot(
      weaponId,
      { x: source.x, y: source.y + 1.25, z: source.z },
      { x: listener.x, y: listener.y + 0.55, z: listener.z }
    );
  }

  playReplayShot(sessionId: string, weaponId: WeaponId, source: { x: number; y: number; z: number }, perspectiveId: string, viewMode: "first" | "third"): void {
    const now = performance.now();
    const remote = this.remotes.get(sessionId);
    if (remote) { remote.muzzleFlashUntil = now + 68; remote.muzzleFlash.visible = true; }
    if (sessionId === perspectiveId && viewMode === "first") {
      this.setWeaponVisual(weaponId);
      this.weaponAnimationController?.playFire();
      this.shootFlashUntil = now + 68;
      this.muzzleFlash.visible = true;
      this.muzzleLight.intensity = WEAPON_VIEWMODELS[weaponId].muzzleLightIntensity;
      this.weaponRecoil = Math.max(this.weaponRecoil, 0.12);
      this.cameraRecoil = Math.max(this.cameraRecoil, 0.025);
    }
    this.audio.playSpatialShot(weaponId,{x:source.x,y:source.y+1.25,z:source.z},{x:this.camera.position.x,y:this.camera.position.y,z:this.camera.position.z});
  }

  upsertRemotePlayer(sessionId: string, snapshot: PlayerSnapshot): void {
    let remote = this.remotes.get(sessionId);
    if (!remote) {
      const group = new THREE.Group();
      const fallbackGroup = new THREE.Group();
      group.add(fallbackGroup);
      const isRed = snapshot.team === 0;
      const teamColor = isRed ? 0xb94b36 : 0x287eae;
      const accentColor = isRed ? 0xf07835 : 0x45c4f3;
      const armorMaterial = new THREE.MeshStandardMaterial({ color: teamColor, roughness: 0.66, metalness: 0.22 });
      const darkMaterial = new THREE.MeshStandardMaterial({ color: 0x17232b, roughness: 0.82, metalness: 0.18 });
      const steelMaterial = new THREE.MeshStandardMaterial({ color: 0x53656d, roughness: 0.38, metalness: 0.72 });
      const visorMaterial = new THREE.MeshStandardMaterial({ color: 0x9fe8f4, emissive: 0x174b5c, emissiveIntensity: 0.6, metalness: 0.62 });
      const accentMaterial = new THREE.MeshStandardMaterial({ color: accentColor, emissive: accentColor, emissiveIntensity: 0.16, metalness: 0.38 });
      const addBox = (parent: THREE.Group, size: [number, number, number], position: [number, number, number], material: THREE.Material): THREE.Mesh => {
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
        mesh.position.set(...position);
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        parent.add(mesh);
        return mesh;
      };
      const addSphere = (parent: THREE.Group, radius: number, position: [number, number, number], material: THREE.Material): THREE.Mesh => {
        const mesh = new THREE.Mesh(new THREE.SphereGeometry(radius, 12, 10), material);
        mesh.position.set(...position);
        mesh.castShadow = true;
        parent.add(mesh);
        return mesh;
      };

      addBox(fallbackGroup, [0.52, 0.7, 0.32], [0, 1.13, 0], armorMaterial);
      addBox(fallbackGroup, [0.43, 0.28, 0.055], [0, 1.23, -0.19], steelMaterial);
      addBox(fallbackGroup, [0.055, 0.22, 0.025], [0, 1.23, -0.226], accentMaterial);
      addBox(fallbackGroup, [0.5, 0.1, 0.34], [0, 0.76, 0], darkMaterial);
      addBox(fallbackGroup, [0.34, 0.42, 0.18], [0, 1.24, 0.22], darkMaterial);
      addSphere(fallbackGroup, 0.2, [0, 1.7, 0], armorMaterial);
      const helmet = addSphere(fallbackGroup, 0.225, [0, 1.82, 0.025], darkMaterial);
      helmet.scale.set(1.08, 0.72, 1.08);
      addBox(fallbackGroup, [0.36, 0.11, 0.065], [0, 1.72, -0.185], visorMaterial);
      addSphere(fallbackGroup, 0.16, [0, 2.12, 0], accentMaterial);
      const leftShoulder = addSphere(fallbackGroup, 0.17, [-0.34, 1.38, 0], armorMaterial);
      leftShoulder.scale.set(1.1, 0.82, 0.9);
      const rightShoulder = addSphere(fallbackGroup, 0.17, [0.34, 1.38, 0], armorMaterial);
      rightShoulder.scale.set(1.1, 0.82, 0.9);

      const leftArm = new THREE.Group();
      leftArm.position.set(-0.34, 1.34, 0);
      fallbackGroup.add(leftArm);
      const leftArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.38, 4, 8), darkMaterial);
      leftArmMesh.position.y = -0.22;
      leftArmMesh.rotation.z = 0.08;
      leftArm.add(leftArmMesh);
      addSphere(leftArm, 0.09, [0, -0.44, -0.06], steelMaterial);
      const rightArm = new THREE.Group();
      rightArm.position.set(0.34, 1.34, 0);
      fallbackGroup.add(rightArm);
      const rightArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.38, 4, 8), darkMaterial);
      rightArmMesh.position.y = -0.22;
      rightArmMesh.rotation.z = -0.08;
      rightArm.add(rightArmMesh);
      addSphere(rightArm, 0.09, [0, -0.44, -0.06], steelMaterial);
      addBox(rightArm, [0.12, 0.11, 0.36], [0.015, -0.31, -0.28], darkMaterial);
      const carriedBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.38, 10), steelMaterial);
      carriedBarrel.rotation.x = -Math.PI / 2;
      carriedBarrel.position.set(0.015, -0.28, -0.62);
      rightArm.add(carriedBarrel);

      const leftLeg = new THREE.Group();
      leftLeg.position.set(-0.14, 0.72, 0);
      fallbackGroup.add(leftLeg);
      const leftLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.48, 4, 8), darkMaterial);
      leftLegMesh.position.y = -0.24;
      leftLeg.add(leftLegMesh);
      addBox(leftLeg, [0.2, 0.13, 0.3], [0, -0.48, -0.045], steelMaterial);
      const rightLeg = new THREE.Group();
      rightLeg.position.set(0.14, 0.72, 0);
      fallbackGroup.add(rightLeg);
      const rightLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.48, 4, 8), darkMaterial);
      rightLegMesh.position.y = -0.24;
      rightLeg.add(rightLegMesh);
      addBox(rightLeg, [0.2, 0.13, 0.3], [0, -0.48, -0.045], steelMaterial);

      const teamMarker = new THREE.Mesh(
        new THREE.SphereGeometry(0.065, 8, 8),
        new THREE.MeshBasicMaterial({ color: isRed ? 0xffa35a : 0x55c7ff })
      );
      teamMarker.position.set(0, 2.34, 0);
      group.add(teamMarker);
      const muzzleFlash = new THREE.Mesh(
        new THREE.SphereGeometry(0.095, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xffb36b, toneMapped: false })
      );
      muzzleFlash.position.set(0.05, 1.0, -1.12);
      muzzleFlash.visible = false;
      group.add(muzzleFlash);

      remote = {
        group,
        target: new THREE.Vector3(snapshot.x, snapshot.y - MOVEMENT.groundY, snapshot.z),
        targetYaw: snapshot.yaw,
        team: snapshot.team,
        snapshots: [],
        lastServerTick: -1,
        fallbackGroup,
        character: null,
        leftArm,
        rightArm,
        leftLeg,
        rightLeg,
        walkPhase: 0,
        movementSpeed: 0,
        teamMarker,
        muzzleFlash,
        muzzleFlashUntil: 0
      };
      group.position.copy(remote.target);
      group.rotation.y = snapshot.yaw;
      this.scene.add(group);
      this.remotes.set(sessionId, remote);
      this.canvas.dataset.remoteCharacterCount = String(this.remotes.size);
      this.loadRemoteCharacter(sessionId, remote, snapshot.team);
    }
    if (snapshot.serverTick <= remote.lastServerTick) return;
    if (remote.team !== snapshot.team) {
      remote.team = snapshot.team;
      const markerMaterial = remote.teamMarker.material;
      if (markerMaterial instanceof THREE.MeshBasicMaterial) {
        markerMaterial.color.setHex(snapshot.team === 0 ? 0xffa35a : 0x55c7ff);
      }
      this.loadRemoteCharacter(sessionId, remote, snapshot.team);
    }
    remote.target.set(snapshot.x, snapshot.y - MOVEMENT.groundY, snapshot.z);
    remote.targetYaw = snapshot.yaw;
    remote.snapshots.push({
      x: snapshot.x, y: snapshot.y, z: snapshot.z, yaw: snapshot.yaw,
      serverTick: snapshot.serverTick, receivedAt: performance.now()
    });
    if (remote.snapshots.length > 12) remote.snapshots.shift();
    remote.lastServerTick = snapshot.serverTick;
  }

  /** Applies a deterministic replay sample to the existing arena scene. */
  applyReplayFrame(players: readonly ReplayPlaybackPlayer[], perspectiveId: string, viewMode: "first" | "third"): void {
    const visibleIds = new Set<string>();
    const connectedPlayers = players.filter((player) => player.connected);
    const followed = connectedPlayers.find((p) => p.id === perspectiveId) ?? connectedPlayers[0];
    for (const player of connectedPlayers) {
      visibleIds.add(player.id);
      this.upsertRemotePlayer(player.id, {
        name: player.name, x: player.x, y: player.y, z: player.z, yaw: player.yaw, team: player.team,
        vx: player.vx, vy: 0, vz: player.vz, grounded: true, jumpHeld: false,
        lastProcessedInput: 0, serverTick: ++this.replaySyntheticTick
      });
      const remote = this.remotes.get(player.id);
      if (!remote) continue;
      remote.group.position.set(player.x, player.y - MOVEMENT.groundY, player.z);
      remote.group.rotation.y = player.yaw;
      remote.target.set(player.x, player.y - MOVEMENT.groundY, player.z);
      remote.targetYaw = player.yaw;
      remote.snapshots.length = 0;
      remote.group.visible = !(player.id === followed?.id && viewMode === "first");
      const speed = Math.hypot(player.vx, player.vz);
      remote.character?.setLocomotion(speed);
      remote.character?.setDead(!player.alive);
      remote.character?.update(1 / 60);
      const stride = Math.min(0.48, speed * 0.11);
      remote.leftLeg.rotation.x = stride;
      remote.rightLeg.rotation.x = -stride;
      remote.leftArm.rotation.x = -stride * 0.55;
      remote.rightArm.rotation.x = stride * 0.55;
    }
    for (const id of Array.from(this.remotes.keys())) if (!visibleIds.has(id)) this.removeRemotePlayer(id);
    if (!followed) return;
    this.setWeaponVisual(followed.weaponId);
    this.weaponGroup.visible = viewMode === "first";
    this.camera.fov = 76;
    this.camera.updateProjectionMatrix();
    if (viewMode === "first") {
      this.camera.position.set(followed.x, followed.y + 0.55, followed.z);
      this.camera.rotation.order = "YXZ";
      this.camera.rotation.set(followed.pitch, followed.yaw, 0);
    } else {
      this.camera.position.set(followed.x + Math.sin(followed.yaw) * 4.2, followed.y + 2.35, followed.z + Math.cos(followed.yaw) * 4.2);
      this.camera.lookAt(followed.x, followed.y + 1.15, followed.z);
    }
    this.camera.updateMatrixWorld(true);
  }

  private loadRemoteCharacter(sessionId: string, remote: RemotePlayer, team: number): void {
    const characterTeam = team === 0 ? "red" : "blue";
    void this.characterAssets.create(characterTeam).then((character) => {
      if (!character) return;
      if (this.disposed || this.remotes.get(sessionId) !== remote || remote.team !== team) {
        character.dispose();
        return;
      }
      if (remote.character) {
        remote.group.remove(remote.character.root);
        remote.character.dispose();
      }
      if (remote.fallbackGroup) {
        remote.group.remove(remote.fallbackGroup);
        disposeObject3DResources(remote.fallbackGroup);
        remote.fallbackGroup = null;
      }
      remote.character = character;
      remote.group.add(character.root);
      character.setLocomotion(remote.movementSpeed);
      this.applyGraphicsSettings();
    });
  }

  removeRemotePlayer(sessionId: string, disposed?: ObjectResourceDisposal): void {
    const remote = this.remotes.get(sessionId);
    if (!remote) return;
    if (remote.character) {
      remote.group.remove(remote.character.root);
      remote.character.dispose();
      remote.character = null;
    }
    this.scene.remove(remote.group);
    disposeObject3DResources(remote.group, disposed);
    this.remotes.delete(sessionId);
    this.canvas.dataset.remoteCharacterCount = String(this.remotes.size);
  }

  setSensitivity(value: number): void {
    this.sensitivity = THREE.MathUtils.clamp(value, 0.0005, 0.01);
  }

  setAudioVolume(value: number): void {
    this.audio.setVolume(value);
  }

  private setupRenderer(): void {
    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: true, powerPreference: "high-performance" });
      this.renderer = renderer;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      this.applyGraphicsSettings();
      if (import.meta.env.DEV && !this.performanceOverlay) this.performanceOverlay = new PerformanceOverlay();
    } catch (error) {
      try { renderer?.dispose(); } catch { /* WebGL context creation failed. */ }
      this.renderer = undefined as unknown as THREE.WebGLRenderer;
      this.reportRuntimeStatus({ kind: "error", message: "WebGL initialization failed. Enable hardware acceleration or try another browser. " + (error instanceof Error ? error.message : "") });
      throw error;
    }
  }
  private applyGraphicsSettings(): void {
    const renderer = this.renderer;
    if (this.disposed || !renderer) return;
    const resolution = this.graphicsSettings.shadowQuality === "OFF" ? 0 : this.graphicsSettings.shadowQuality === "LOW" ? 512 : this.graphicsSettings.shadowQuality === "MEDIUM" ? 1024 : 2048;
    renderer.shadowMap.enabled = resolution > 0;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    if (this.keyLight) {
      this.keyLight.castShadow = resolution > 0;
      if (resolution > 0) this.keyLight.shadow.mapSize.set(resolution, resolution);
      if (this.keyLight.shadow.map) { this.keyLight.shadow.map.dispose(); this.keyLight.shadow.map = null; }
      this.keyLight.shadow.needsUpdate = true;
    }
    const maxAnisotropy = renderer.capabilities.getMaxAnisotropy();
    const anisotropy = this.graphicsSettings.textureQuality === "LOW" ? 1 : this.graphicsSettings.textureQuality === "MEDIUM" ? Math.min(4, maxAnisotropy) : maxAnisotropy;
    this.scene.traverse(object => {
      const material = (object as THREE.Mesh).material;
      if (!material) return;
      for (const item of Array.isArray(material) ? material : [material]) {
        for (const value of Object.values(item)) if (value instanceof THREE.Texture && value.anisotropy !== anisotropy) { value.anisotropy = anisotropy; value.needsUpdate = true; }
      }
    });
    renderer.setPixelRatio(Math.min((window.devicePixelRatio || 1) * this.graphicsSettings.renderScale, 2));
    this.camera.fov = this.graphicsSettings.fieldOfView;
    this.camera.updateProjectionMatrix();
    this.resize();
  }

  private buildArena(): void {
    this.scene.background = new THREE.Color(0x0b1118);
    this.scene.fog = new THREE.Fog(0x0b1118, 38, 92);

    const hemisphere = new THREE.HemisphereLight(0xaac8db, 0x20252a, 2.0);
    this.scene.add(hemisphere);

    const keyLight = new THREE.DirectionalLight(0xffe0bd, 3.2);
    this.keyLight = keyLight;
    keyLight.position.set(-16, 28, 12);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.left = -36;
    keyLight.shadow.camera.right = 36;
    keyLight.shadow.camera.top = 36;
    keyLight.shadow.camera.bottom = -36;
    keyLight.shadow.bias = -0.00025;
    this.scene.add(keyLight);

    const coolFill = new THREE.PointLight(0x2e9ac4, 95, 34, 2);
    coolFill.position.set(0, 7, -7);
    this.scene.add(coolFill);

    const warmFill = new THREE.PointLight(0xe77937, 65, 28, 2);
    warmFill.position.set(17, 5, 13);
    this.scene.add(warmFill);

    const surfaceMaterials = createIndustrialMaterials();
    const floorMaterial = surfaceMaterials.floor;
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(60, 60), floorMaterial);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    this.scene.add(floor);

    const grid = new THREE.GridHelper(60, 60, 0x426071, 0x31414b);
    grid.position.y = 0.018;
    const gridMaterial = grid.material as THREE.Material;
    gridMaterial.transparent = true;
    gridMaterial.opacity = 0.22;
    this.scene.add(grid);

    const concrete = surfaceMaterials.concrete;
    const darkConcrete = surfaceMaterials.darkConcrete;
    const orange = new THREE.MeshStandardMaterial({
      color: 0xf07835,
      emissive: 0x5c2108,
      emissiveIntensity: 0.42,
      roughness: 0.55,
      metalness: 0.28
    });
    const blue = new THREE.MeshStandardMaterial({
      color: 0x3e9dc4,
      emissive: 0x10384c,
      emissiveIntensity: 0.38,
      roughness: 0.58,
      metalness: 0.28
    });

    const addBlock = (
      x: number, y: number, z: number,
      width: number, height: number, depth: number,
      material: THREE.Material,
      collision = true
    ): void => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(width, height, depth), material);
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      if (collision) {
        const body = this.world.createRigidBody(
          RAPIER.RigidBodyDesc.fixed().setTranslation(x, y, z)
        );
        this.world.createCollider(RAPIER.ColliderDesc.cuboid(width / 2, height / 2, depth / 2), body);
      }
    };

    addBlock(0, 3.8, -30, 60, 7.6, 1.2, darkConcrete);
    addBlock(0, 3.8, 30, 60, 7.6, 1.2, darkConcrete);
    addBlock(-30, 3.8, 0, 1.2, 7.6, 60, darkConcrete);
    addBlock(30, 3.8, 0, 1.2, 7.6, 60, darkConcrete);

    if (this.mapId === "cargo") {
      const redContainer = new THREE.MeshStandardMaterial({ color: 0x8f4634, roughness: 0.72, metalness: 0.34 });
      const blueContainer = new THREE.MeshStandardMaterial({ color: 0x315b70, roughness: 0.72, metalness: 0.34 });
      const oliveContainer = new THREE.MeshStandardMaterial({ color: 0x596344, roughness: 0.78, metalness: 0.28 });
      addBlock(-16, 1.2, -14, 12, 2.4, 4, redContainer);
      addBlock(16, 1.2, -14, 12, 2.4, 4, blueContainer);
      addBlock(0, 1.4, -2, 4.4, 2.8, 18, darkConcrete);
      addBlock(-14, 1.2, 12, 10, 2.4, 4, oliveContainer);
      addBlock(14, 1.2, 12, 10, 2.4, 4, redContainer);

      // Symmetric second tiers turn the four low cargo stacks into believable
      // double-stacked freight rows. These are intentional solid cover and are
      // mirrored in shared/arenaGeometry.ts for player and hitscan collision.
      const upperRedContainer = new THREE.MeshStandardMaterial({ color: 0x713b30, roughness: 0.82, metalness: 0.28 });
      const upperBlueContainer = new THREE.MeshStandardMaterial({ color: 0x294c5e, roughness: 0.82, metalness: 0.3 });
      const upperOliveContainer = new THREE.MeshStandardMaterial({ color: 0x48543d, roughness: 0.84, metalness: 0.26 });
      addBlock(-16, 3.6, -14, 12, 2.4, 4, upperRedContainer);
      addBlock(16, 3.6, -14, 12, 2.4, 4, upperBlueContainer);
      addBlock(-14, 3.6, 12, 10, 2.4, 4, upperOliveContainer);
      addBlock(14, 3.6, 12, 10, 2.4, 4, upperRedContainer);

      addBlock(-8, 2, -22, 2.4, 4, 2.4, blueContainer);
      addBlock(8, 2, 22, 2.4, 4, 2.4, oliveContainer);
      addBlock(-22, 1, 0, 4, 2, 10, blueContainer);
      addBlock(22, 1, 0, 4, 2, 10, redContainer);
      const warning = new THREE.MeshStandardMaterial({ color: 0xe3a64e, emissive: 0x5b3109, emissiveIntensity: 0.24 });
      for (const x of [-22, 22]) {
        for (const z of [-3.5, 3.5]) addBlock(x, 2.08, z, 0.16, 0.08, 0.22, warning, false);
      }
      for (const z of [-14, 12]) {
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(58, 0.035, 0.18), warning);
        stripe.position.set(0, 0.04, z);
        this.scene.add(stripe);
      }
      const gantry = new THREE.MeshStandardMaterial({ color: 0x4b5960, metalness: 0.72, roughness: 0.38 });
      addBlock(0, 7.1, -24, 22, 0.35, 0.45, gantry, false);
      addBlock(0, 7.1, 24, 22, 0.35, 0.45, gantry, false);
      addIndustrialDressing(this.scene, this.mapId);
      return;
    }

    addBlock(-17, 1.15, -10, 8, 2.3, 2.4, concrete);
    addBlock(17, 1.15, 10, 8, 2.3, 2.4, concrete);
    addBlock(-17, 1.15, 10, 7, 2.3, 2.4, darkConcrete);
    addBlock(17, 1.15, -10, 7, 2.3, 2.4, darkConcrete);
    addBlock(0, 0.7, 0, 8, 1.4, 8, darkConcrete);
    addBlock(0, 1.46, 0, 6.8, 0.12, 6.8, orange, false);

    addBlock(-7, 2.4, -7, 2.2, 4.8, 2.2, concrete);
    addBlock(7, 2.4, 7, 2.2, 4.8, 2.2, concrete);
    addBlock(7, 2.4, -7, 2.2, 4.8, 2.2, concrete);
    addBlock(-7, 2.4, 7, 2.2, 4.8, 2.2, concrete);

    addBlock(-10, 0.85, 0, 5.5, 1.7, 2.2, blue);
    addBlock(10, 0.85, 0, 5.5, 1.7, 2.2, orange);
    addBlock(0, 0.7, -14, 3.2, 1.4, 3.2, concrete);
    addBlock(0, 0.7, 14, 3.2, 1.4, 3.2, concrete);
    addBlock(-22, 0.65, -21, 3.5, 1.3, 3.5, concrete);
    addBlock(22, 0.65, 21, 3.5, 1.3, 3.5, concrete);
    addBlock(22, 0.65, -21, 3.5, 1.3, 3.5, concrete);
    addBlock(-22, 0.65, 21, 3.5, 1.3, 3.5, concrete);

    for (const x of [-24, 24]) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.035, 14), orange);
      stripe.position.set(x, 0.035, 0);
      this.scene.add(stripe);
    }
    for (const z of [-24, 24]) {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(14, 0.035, 0.22), blue);
      stripe.position.set(0, 0.04, z);
      this.scene.add(stripe);
    }

    const gantryMaterial = new THREE.MeshStandardMaterial({ color: 0x4b5960, metalness: 0.72, roughness: 0.38 });
    addBlock(0, 7.1, -24, 22, 0.35, 0.45, gantryMaterial, false);
    addBlock(0, 7.1, 24, 22, 0.35, 0.45, gantryMaterial, false);
    addIndustrialDressing(this.scene, this.mapId);
  }

  private spawnShellCasing(now: number): void {
    const usesAssetMarker = Boolean(this.weaponModelRoot && this.weaponEjectMarker);
    this.canvas.dataset.casingSpawnSource = usesAssetMarker ? "SC_EJECT" : "PROCEDURAL";
    if (this.graphicsSettings.effectsQuality === "LOW") return;

    const dimensions: Record<WeaponId, { radius: number; length: number }> = {
      assaultRifle: { radius: 0.01, length: 0.055 },
      sniper: { radius: 0.012, length: 0.08 },
      shotgun: { radius: 0.016, length: 0.065 },
      smg: { radius: 0.008, length: 0.045 },
      pistol: { radius: 0.008, length: 0.045 }
    };
    let geometry = this.shellCasingGeometries.get(this.weaponId);
    if (!geometry) {
      const size = dimensions[this.weaponId];
      geometry = new THREE.CylinderGeometry(size.radius, size.radius, size.length, 10);
      this.shellCasingGeometries.set(this.weaponId, geometry);
    }
    this.shellCasingMaterial ??= new THREE.MeshStandardMaterial({ color: 0xd7a34e, metalness: 0.82, roughness: 0.26 });
    const mesh = new THREE.Mesh(geometry, this.shellCasingMaterial);
    this.camera.updateMatrixWorld(true);
    if (this.weaponGroup && this.weaponModelRoot && this.weaponEjectMarker) {
      this.weaponGroup.updateWorldMatrix(true, false);
      this.weaponEjectMarker.getWorldPosition(this.scratchEjectWorldPosition);
    } else {
      this.scratchEjectWorldPosition.set(0.22, -0.15, -0.62);
      this.camera.localToWorld(this.scratchEjectWorldPosition);
    }
    mesh.position.copy(this.scratchEjectWorldPosition);
    mesh.rotation.set(Math.random() * 2, Math.random() * 2, Math.random() * 2);
    mesh.castShadow = true;
    this.scene.add(mesh);
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(this.camera.quaternion);
    const velocity = right.multiplyScalar(1.5 + Math.random() * 0.8)
      .addScaledVector(up, 1.0 + Math.random() * 0.7)
      .addScaledVector(forward, 0.25 + Math.random() * 0.35);
    this.shellCasings.push({ mesh, velocity, expiresAt: now + 3200 });
  }

  private spawnImpact(point: THREE.Vector3, color: number): void {
    if (this.graphicsSettings.effectsQuality === "LOW") return;
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 });
    const particles: ImpactParticle[] = [];
    const particleCount = this.graphicsSettings.effectsQuality === "HIGH" ? 5 : 3;
    for (let index = 0; index < particleCount; index += 1) {
      const mesh = new THREE.Mesh(new THREE.TetrahedronGeometry(0.035 + Math.random() * 0.025), material);
      mesh.position.copy(point);
      this.scene.add(mesh);
      const velocity = new THREE.Vector3(
        (Math.random() - 0.5) * 3.2,
        0.5 + Math.random() * 2.4,
        (Math.random() - 0.5) * 3.2
      );
      particles.push({ mesh, velocity });
    }
    this.impactEffects.push({ particles, expiresAt: performance.now() + 420 });
  }

  private updateVisualEffects(delta: number, now: number): void {
    for (let index = this.shellCasings.length - 1; index >= 0; index -= 1) {
      const casing = this.shellCasings[index]!;
      casing.velocity.y -= 9.8 * delta;
      casing.mesh.position.addScaledVector(casing.velocity, delta);
      casing.mesh.rotation.x += delta * 9;
      casing.mesh.rotation.z += delta * 7;
      if (casing.mesh.position.y < 0.055) {
        casing.mesh.position.y = 0.055;
        if (Math.abs(casing.velocity.y) > 0.45) casing.velocity.y = Math.abs(casing.velocity.y) * 0.28;
        else casing.velocity.y = 0;
        casing.velocity.x *= 0.72;
        casing.velocity.z *= 0.72;
      }
      if (now >= casing.expiresAt) {
        this.scene.remove(casing.mesh);
        this.shellCasings.splice(index, 1);
      }
    }

    for (let index = this.impactEffects.length - 1; index >= 0; index -= 1) {
      const effect = this.impactEffects[index]!;
      const life = Math.max(0, (effect.expiresAt - now) / 420);
      for (const particle of effect.particles) {
        particle.velocity.y -= 7.5 * delta;
        particle.mesh.position.addScaledVector(particle.velocity, delta);
        particle.mesh.rotation.x += delta * 10;
        particle.mesh.rotation.y += delta * 13;
        (particle.mesh.material as THREE.MeshBasicMaterial).opacity = life;
      }
      if (now >= effect.expiresAt) {
        for (const particle of effect.particles) {
          this.scene.remove(particle.mesh);
          particle.mesh.geometry.dispose();
        }
        (effect.particles[0]?.mesh.material as THREE.Material | undefined)?.dispose();
        this.impactEffects.splice(index, 1);
      }
    }
  }

  private buildPracticeTargets(): void {
    if (this.practiceTargets.length > 0) return;
    this.buildPracticeRangeMarkings();

    const frameMaterial = new THREE.MeshStandardMaterial({
      color: 0x26343c, metalness: 0.76, roughness: 0.34
    });
    const steelMaterial = new THREE.MeshStandardMaterial({
      color: 0x71838a, metalness: 0.82, roughness: 0.28
    });
    const plateMaterial = new THREE.MeshStandardMaterial({
      color: 0xdce5e7, metalness: 0.34, roughness: 0.4, side: THREE.DoubleSide
    });
    const orangeMaterial = new THREE.MeshStandardMaterial({
      color: 0xf07835, emissive: 0x7c2b08, emissiveIntensity: 0.48,
      metalness: 0.34, roughness: 0.38
    });
    const cyanMaterial = new THREE.MeshStandardMaterial({
      color: 0x55c7df, emissive: 0x123e4b, emissiveIntensity: 0.62,
      metalness: 0.48, roughness: 0.3
    });
    const centerMaterial = new THREE.MeshStandardMaterial({
      color: 0x15232b, emissive: 0x102b35, emissiveIntensity: 0.62,
      metalness: 0.58, roughness: 0.28
    });

    TRAINING_RANGE_TARGETS.forEach((layout, index) => {
      const group = new THREE.Group();
      group.position.set(getTrainingTargetX(layout, performance.now()), 0, TRAINING_RANGE_TARGET_Z);

      const base = new THREE.Mesh(new THREE.BoxGeometry(1.05, 0.14, 0.58), frameMaterial);
      base.position.set(0, 0.07, 0.04);
      base.castShadow = true;
      base.receiveShadow = true;
      group.add(base);

      const baseCap = new THREE.Mesh(new THREE.BoxGeometry(0.84, 0.045, 0.42), steelMaterial);
      baseCap.position.set(0, 0.16, 0.04);
      group.add(baseCap);

      const post = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.9, 0.12), frameMaterial);
      post.position.set(0, 0.95, 0.12);
      post.castShadow = true;
      group.add(post);

      for (const side of [-1, 1]) {
        const brace = new THREE.Mesh(new THREE.BoxGeometry(0.075, 1.18, 0.075), steelMaterial);
        brace.position.set(side * 0.23, 0.76, 0.1);
        brace.rotation.z = side * -0.22;
        group.add(brace);
      }

      // The plate's front normal and all scoring details face the player at negative Z.
      const plate = new THREE.Mesh(
        new THREE.CylinderGeometry(0.66, 0.66, 0.12, 40),
        plateMaterial
      );
      plate.rotation.x = -Math.PI / 2;
      plate.position.set(0, TRAINING_RANGE_TARGET_Y, 0);
      plate.castShadow = true;
      plate.receiveShadow = true;
      plate.userData.practiceTargetIndex = index;
      group.add(plate);

      const outerRim = new THREE.Mesh(
        new THREE.TorusGeometry(0.62, 0.045, 10, 40),
        orangeMaterial
      );
      outerRim.position.set(0, TRAINING_RANGE_TARGET_Y, -0.075);
      outerRim.rotation.y = Math.PI;
      group.add(outerRim);

      const innerRing = new THREE.Mesh(
        new THREE.TorusGeometry(0.31, 0.027, 8, 36),
        cyanMaterial
      );
      innerRing.position.set(0, TRAINING_RANGE_TARGET_Y, -0.078);
      innerRing.rotation.y = Math.PI;
      group.add(innerRing);

      const bullseye = new THREE.Mesh(
        new THREE.CylinderGeometry(0.145, 0.145, 0.022, 32),
        centerMaterial
      );
      bullseye.rotation.x = -Math.PI / 2;
      bullseye.position.set(0, TRAINING_RANGE_TARGET_Y, -0.082);
      group.add(bullseye);

      for (const [boltX, boltY] of [[-0.53, 0], [0.53, 0], [0, -0.53], [0, 0.53]] as const) {
        const bolt = new THREE.Mesh(new THREE.SphereGeometry(0.035, 10, 8), steelMaterial);
        bolt.position.set(boltX, TRAINING_RANGE_TARGET_Y + boltY, -0.084);
        group.add(bolt);
      }

      this.scene.add(group);
      this.practiceTargets.push({
        group,
        hitMesh: plate,
        baseX: layout.baseX,
        amplitude: layout.amplitude,
        speed: layout.speed,
        phase: layout.phase,
        active: true,
        respawnAt: 0,
        activatedAt: performance.now()
      });
    });
  }

  private buildPracticeRangeMarkings(): void {
    const orange = new THREE.MeshStandardMaterial({
      color: 0xf07835, emissive: 0x5c2108, emissiveIntensity: 0.34,
      metalness: 0.28, roughness: 0.52
    });
    const cyan = new THREE.MeshStandardMaterial({
      color: 0x3e9dc4, emissive: 0x10384c, emissiveIntensity: 0.32,
      metalness: 0.3, roughness: 0.52
    });
    const addStripe = (
      width: number, depth: number, x: number, z: number, material: THREE.Material
    ): void => {
      const stripe = new THREE.Mesh(new THREE.BoxGeometry(width, 0.035, depth), material);
      stripe.position.set(x, 0.027, z);
      stripe.receiveShadow = true;
      this.scene.add(stripe);
    };

    addStripe(18.2, 0.14, 0, 10.2, orange);
    addStripe(0.09, 16.7, -8.8, 18.4, orange);
    addStripe(0.09, 16.7, 8.8, 18.4, orange);
    for (const z of [13.5, 18.5, 23.5]) {
      addStripe(17.5, 0.045, 0, z, z === 18.5 ? cyan : orange);
    }

    for (let index = 0; index < 13; index += 1) {
      const tick = new THREE.Mesh(
        new THREE.BoxGeometry(0.42, 0.026, 0.075),
        index % 2 === 0 ? orange : cyan
      );
      tick.position.set(-8.05 + index * 1.34, 0.034, 10.2);
      tick.rotation.y = index % 2 === 0 ? -0.42 : 0.42;
      this.scene.add(tick);
    }
  }

  private updatePracticeTargets(now: number): void {
    for (const target of this.practiceTargets) {
      if (!target.active && now >= target.respawnAt) {
        target.active = true;
        target.group.visible = true;
        target.activatedAt = now;
      }
      if (target.active) target.group.position.x = getTrainingTargetX(target, now);
    }
  }

  private emitTrainingTelemetry(event: TrainingTelemetryEvent): void {
    if (this.trainingMode) this.onTrainingTelemetry?.(event);
  }

  private emitPracticeStats(lastShotHit = false, event: PracticeEvent | null = null): void {
    const weapon = WEAPONS[this.weaponId];
    if (event) {
      this.practiceLastEvent = event;
      this.practiceEventId += 1;
    }
    let botsAlive = 0;
    for (const bot of this.practiceBots) if (bot.alive) botsAlive += 1;
    this.onPracticeUpdate?.({
      score: this.practiceScore,
      hits: this.practiceHits,
      shots: this.practiceShots,
      accuracy: calculateTrainingAccuracy(this.practiceHits, this.practiceShots),
      ammo: this.practiceAmmo,
      magazine: weapon.magazine,
      weaponId: this.weaponId,
      reloading: this.practiceReloading,
      lastShotHit,
      health: this.practiceHealth,
      botKills: this.practiceBotKills,
      deaths: this.practiceDeaths,
      botsAlive,
      lastEvent: this.practiceLastEvent,
      eventId: this.practiceEventId
    });
  }

  private buildPracticeBots(): void {
    if (this.practiceBots.length > 0) return;
    const armor = new THREE.MeshStandardMaterial({ color: 0x9c5937, roughness: 0.68, metalness: 0.22 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x17232b, roughness: 0.82, metalness: 0.16 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x68777d, roughness: 0.38, metalness: 0.7 });
    const visor = new THREE.MeshStandardMaterial({ color: 0xffb47b, emissive: 0x7a2c0b, emissiveIntensity: 0.55, metalness: 0.5 });
    const hitMaterial = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false });
    const playerPosition = this.playerBody.translation();
    const occupied: BotPoint[] = [{ x: playerPosition.x, z: playerPosition.z }];
    const now = performance.now();

    for (let id = 0; id < 3; id += 1) {
      const spawn = chooseSafeSpawn(PRACTICE_BOT_SPAWNS, this.arenaBlockers, occupied, 8)
        ?? PRACTICE_BOT_SPAWNS[id]!;
      occupied.push(spawn);

      const group = new THREE.Group();
      const fallbackGroup = new THREE.Group();
      group.add(fallbackGroup);

      const body = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.72, 0.34), armor);
      body.position.y = 1.16;
      body.castShadow = true;
      fallbackGroup.add(body);

      const chest = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.04), steel);
      chest.position.set(0, 1.18, -0.19);
      fallbackGroup.add(chest);

      const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), dark);
      head.position.y = 1.72;
      fallbackGroup.add(head);

      const face = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.045), visor);
      face.position.set(0, 1.73, -0.2);
      fallbackGroup.add(face);

      const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.45, 0.18), dark);
      backpack.position.set(0, 1.22, 0.23);
      fallbackGroup.add(backpack);

      const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.42, 4, 8), dark);
      leftArm.position.set(-0.39, 1.12, -0.02);
      leftArm.rotation.z = 0.12;
      fallbackGroup.add(leftArm);

      const rightArm = leftArm.clone();
      rightArm.position.x = 0.39;
      rightArm.rotation.z = -0.12;
      fallbackGroup.add(rightArm);

      const leftLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.48, 4, 8), dark);
      leftLeg.position.set(-0.15, 0.43, 0);
      fallbackGroup.add(leftLeg);

      const rightLeg = leftLeg.clone();
      rightLeg.position.x = 0.15;
      fallbackGroup.add(rightLeg);

      const weapon = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 0.62), steel);
      weapon.position.set(0.08, 1.08, -0.45);
      fallbackGroup.add(weapon);

      const bodyHit = new THREE.Mesh(new THREE.BoxGeometry(0.62, 1.18, 0.44), hitMaterial);
      bodyHit.position.set(0, 1.08, 0);
      bodyHit.userData.practiceBotId = id;
      group.add(bodyHit);

      const headHit = new THREE.Mesh(new THREE.SphereGeometry(0.25, 10, 8), hitMaterial);
      headHit.position.set(0, 1.72, 0);
      headHit.userData.practiceBotId = id;
      group.add(headHit);

      const muzzleFlash = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), visor);
      muzzleFlash.position.set(0.08, 1.08, -0.82);
      muzzleFlash.visible = false;
      group.add(muzzleFlash);

      group.position.set(spawn.x, 0, spawn.z);
      this.scene.add(group);

      const ammoByWeapon: Record<WeaponId, number> = {
        assaultRifle: WEAPONS.assaultRifle.magazine,
        sniper: WEAPONS.sniper.magazine,
        shotgun: WEAPONS.shotgun.magazine,
        smg: WEAPONS.smg.magazine,
        pistol: WEAPONS.pistol.magazine
      };
      const patrolIndex = (id * 2) % this.practicePatrolPoints.length;
      const patrol = this.practicePatrolPoints[patrolIndex]!;
      const bot: PracticeBot = {
        id,
        group,
        fallbackGroup,
        character: null,
        hitMeshes: [bodyHit, headHit],
        muzzleFlash,
        health: 100,
        alive: true,
        respawnAt: 0,
        deathVisibleUntil: 0,
        nextShotAt: now + 900 + id * 260,
        patrolIndex,
        strafeSign: id % 2 === 0 ? 1 : -1,
        walkPhase: 0,
        state: "PATROL",
        stateUntil: 0,
        nextDecisionAt: 0,
        destinationX: patrol.x,
        destinationZ: patrol.z,
        coverX: spawn.x,
        coverZ: spawn.z,
        coverCooldownUntil: 0,
        coverHoldUntil: 0,
        hasVisualContact: false,
        reactionReadyAt: 0,
        lastSeenAt: 0,
        lastSeenX: spawn.x,
        lastSeenZ: spawn.z,
        weaponId: "assaultRifle",
        ammo: WEAPONS.assaultRifle.magazine,
        ammoByWeapon,
        reloadingUntil: 0,
        burstShotsRemaining: 0,
        burstPauseUntil: 0,
        path: new Float32Array(0),
        pathIndex: 0,
        pathTargetX: Number.POSITIVE_INFINITY,
        pathTargetZ: Number.POSITIVE_INFINITY,
        nextPathAt: 0,
        lastProgressAt: now,
        lastWaypointDistance: Number.POSITIVE_INFINITY,
        rngState: (0x9e3779b9 ^ Math.imul(id + 1, 0x85ebca6b)) >>> 0,
        muzzleFlashUntil: 0,
        damageFlashUntil: 0
      };
      this.practiceBots.push(bot);
      this.loadPracticeBotCharacter(bot);
    }
  }

  private loadPracticeBotCharacter(bot: PracticeBot): void {
    const team = bot.id % 2 === 0 ? "red" : "blue";
    void this.characterAssets.create(team).then((character) => {
      if (!character) return;
      if (this.disposed || !this.practiceBots.includes(bot)) {
        character.dispose();
        return;
      }
      if (bot.fallbackGroup) {
        bot.group.remove(bot.fallbackGroup);
        disposeObject3DResources(bot.fallbackGroup);
        bot.fallbackGroup = null;
      }
      bot.character = character;
      bot.group.add(character.root);
      character.setDead(!bot.alive);
      this.applyGraphicsSettings();
    });
  }

  private botHasLineOfSight(from: THREE.Vector3 | BotPoint, to: THREE.Vector3 | BotPoint): boolean {
    return hasLineOfSight(from, to, this.arenaBlockers, 1.35);
  }

  private findBotCover(bot: PracticeBot, playerX: number, playerZ: number): BotPoint | null {
    let bestX = 0;
    let bestZ = 0;
    let bestDistance = Number.POSITIVE_INFINITY;
    let found = false;

    for (let index = 4; index < this.arenaBlockers.length; index += 1) {
      const blocker = this.arenaBlockers[index]!;
      const middleX = (blocker.min.x + blocker.max.x) * 0.5;
      const middleZ = (blocker.min.z + blocker.max.z) * 0.5;
      for (let side = 0; side < 4; side += 1) {
        let x = middleX;
        let z = middleZ;
        if (side === 0) x = blocker.min.x - 1.05;
        else if (side === 1) x = blocker.max.x + 1.05;
        else if (side === 2) z = blocker.min.z - 1.05;
        else z = blocker.max.z + 1.05;

        if (!isPointWalkable(x, z, this.arenaBlockers, 0.78)) continue;
        const playerDistance = Math.hypot(x - playerX, z - playerZ);
        if (playerDistance < 5 || playerDistance > 17) continue;
        if (this.botHasLineOfSight({ x, z }, { x: playerX, z: playerZ })) continue;
        const botDistance = Math.hypot(x - bot.group.position.x, z - bot.group.position.z);
        if (botDistance < bestDistance) {
          bestDistance = botDistance;
          bestX = x;
          bestZ = z;
          found = true;
        }
      }
    }
    return found ? { x: bestX, z: bestZ } : null;
  }

  private moveBotAlongPath(bot: PracticeBot, destinationX: number, destinationZ: number, delta: number, now: number, speed: number): void {
    const position = bot.group.position;
    const targetShift = Math.hypot(destinationX - bot.pathTargetX, destinationZ - bot.pathTargetZ);
    const routeLength = bot.path.length / 2;
    const routeComplete = routeLength > 0 && bot.pathIndex >= routeLength;
    if (now >= bot.nextPathAt || targetShift > 2.5) {
      bot.path = findPath(this.practiceNavigationGrid, position.x, position.z, destinationX, destinationZ);
      bot.pathIndex = 0;
      bot.pathTargetX = destinationX;
      bot.pathTargetZ = destinationZ;
      bot.nextPathAt = now + 650;
      bot.lastProgressAt = now;
      bot.lastWaypointDistance = Number.POSITIVE_INFINITY;
    } else if (routeComplete) {
      return;
    }

    const count = bot.path.length / 2;
    while (bot.pathIndex < count) {
      const offset = bot.pathIndex * 2;
      const waypointX = bot.path[offset]!;
      const waypointZ = bot.path[offset + 1]!;
      if (Math.hypot(waypointX - position.x, waypointZ - position.z) > 0.88) break;
      bot.pathIndex += 1;
    }
    if (bot.pathIndex >= count) return;

    const offset = bot.pathIndex * 2;
    const waypointX = bot.path[offset]!;
    const waypointZ = bot.path[offset + 1]!;
    const dx = waypointX - position.x;
    const dz = waypointZ - position.z;
    const distance = Math.hypot(dx, dz);
    if (distance <= 0.001) return;

    const step = Math.min(speed * delta, distance);
    const candidateX = position.x + (dx / distance) * step;
    const candidateZ = position.z + (dz / distance) * step;
    if (isPointWalkable(candidateX, candidateZ, this.arenaBlockers, 0.68)) {
      position.x = candidateX;
      position.z = candidateZ;
      bot.walkPhase += delta * 10;
    } else {
      bot.nextPathAt = now;
      return;
    }

    const remaining = Math.hypot(waypointX - position.x, waypointZ - position.z);
    if (remaining < bot.lastWaypointDistance - 0.025) {
      bot.lastWaypointDistance = remaining;
      bot.lastProgressAt = now;
    } else if (now - bot.lastProgressAt > 950) {
      bot.nextPathAt = now;
      bot.pathIndex = count;
      bot.strafeSign *= -1;
      bot.lastProgressAt = now;
    }
  }

  private updatePracticeBots(delta: number, now: number): void {
    const playerPosition = this.playerBody.translation();
    const playerX = playerPosition.x;
    const playerZ = playerPosition.z;
    const playerMoving = Math.hypot(this.movementState.vx, this.movementState.vz) > 1.05;
    const profile = getBotDifficultyProfile(this.botDifficulty);
    const usingCover = this.practiceBots.some((bot) => {
      if (!bot.alive) return false;
      const botPosition = bot.group.position;
      const distance = Math.hypot(botPosition.x - playerX, botPosition.z - playerZ);
      if (distance > profile.maxSightRange || this.botHasLineOfSight(botPosition, playerPosition)) return false;
      return this.arenaBlockers.some((blocker) => {
        if (blocker.max.y < 1.35) return false;
        const nearestX = Math.max(blocker.min.x, Math.min(playerX, blocker.max.x));
        const nearestZ = Math.max(blocker.min.z, Math.min(playerZ, blocker.max.z));
        return Math.hypot(playerX - nearestX, playerZ - nearestZ) < 2.25;
      });
    });
    if (usingCover !== this.practiceCoverActive) {
      this.practiceCoverActive = usingCover;
      if (usingCover) {
        this.practiceCoverStartedAt = now;
        this.emitTrainingTelemetry({ type: "cover-enter", at: now });
      } else {
        this.emitTrainingTelemetry({ type: "cover-exit", durationMs: Math.max(0, now - this.practiceCoverStartedAt) });
        this.practiceCoverStartedAt = 0;
      }
    }

    if (this.practiceHealth <= 0 && this.practicePlayerRespawnAt > 0 && isRespawnReady(now, this.practicePlayerRespawnAt)) {
      const occupied: BotPoint[] = [];
      for (const bot of this.practiceBots) {
        if (bot.alive) occupied.push({ x: bot.group.position.x, z: bot.group.position.z });
      }
      const spawn = chooseSafeSpawn(PRACTICE_PLAYER_SPAWNS, this.arenaBlockers, occupied, 8)
        ?? { x: 0, z: 18 };
      this.setLocalPosition({ x: spawn.x, y: MOVEMENT.groundY, z: spawn.z, yaw: this.yaw });
      this.practiceHealth = 100;
      this.practicePlayerRespawnAt = 0;
      this.emitPracticeStats(false, "respawn");
    }

    for (const bot of this.practiceBots) {
      if (!bot.alive) {
        bot.character?.update(delta);
        if (bot.group.visible && now >= bot.deathVisibleUntil) bot.group.visible = false;
        if (isRespawnReady(now, bot.respawnAt)) {
          const occupied: BotPoint[] = [{ x: playerX, z: playerZ }];
          for (const other of this.practiceBots) {
            if (other !== bot && other.alive) {
              occupied.push({ x: other.group.position.x, z: other.group.position.z });
            }
          }
          const spawn = chooseSafeSpawn(PRACTICE_BOT_SPAWNS, this.arenaBlockers, occupied, 8);
          if (!spawn) {
            bot.respawnAt = now + 500;
            continue;
          }
          bot.group.position.set(spawn.x, 0, spawn.z);
          bot.group.rotation.set(0, 0, 0);
          bot.group.scale.setScalar(1);
          bot.health = 100;
          bot.alive = true;
          bot.group.visible = true;
          bot.character?.setDead(false);
          bot.deathVisibleUntil = 0;
          bot.weaponId = "assaultRifle";
          bot.ammoByWeapon.assaultRifle = WEAPONS.assaultRifle.magazine;
          bot.ammoByWeapon.sniper = WEAPONS.sniper.magazine;
          bot.ammoByWeapon.shotgun = WEAPONS.shotgun.magazine;
          bot.ammoByWeapon.smg = WEAPONS.smg.magazine;
          bot.ammoByWeapon.pistol = WEAPONS.pistol.magazine;
          bot.ammo = WEAPONS.assaultRifle.magazine;
          bot.reloadingUntil = 0;
          bot.burstShotsRemaining = 0;
          bot.burstPauseUntil = 0;
          bot.nextShotAt = now + profile.reactionMs;
          bot.hasVisualContact = false;
          bot.lastSeenAt = 0;
          bot.state = "PATROL";
          bot.nextDecisionAt = 0;
          bot.path = new Float32Array(0);
          bot.pathIndex = 0;
          bot.pathTargetX = Number.POSITIVE_INFINITY;
          bot.pathTargetZ = Number.POSITIVE_INFINITY;
          bot.nextPathAt = 0;
          bot.lastProgressAt = now;
          bot.coverCooldownUntil = 0;
          bot.coverHoldUntil = 0;
          continue;
        }
        continue;
      }

      const botPosition = bot.group.position;
      const dxToPlayer = playerX - botPosition.x;
      const dzToPlayer = playerZ - botPosition.z;
      const distance = Math.hypot(dxToPlayer, dzToPlayer);
      const seesPlayer = this.practiceHealth > 0
        && distance <= profile.maxSightRange
        && this.botHasLineOfSight(botPosition, playerPosition);

      if (seesPlayer) {
        if (!bot.hasVisualContact) bot.reactionReadyAt = now + profile.reactionMs;
        bot.hasVisualContact = true;
        bot.lastSeenAt = now;
        bot.lastSeenX = playerX;
        bot.lastSeenZ = playerZ;
      } else {
        bot.hasVisualContact = false;
      }

      if (bot.reloadingUntil > 0 && now >= bot.reloadingUntil) {
        const reloadedWeapon = WEAPONS[bot.weaponId];
        bot.ammo = reloadedWeapon.magazine;
        bot.ammoByWeapon[bot.weaponId] = bot.ammo;
        bot.reloadingUntil = 0;
        bot.nextShotAt = Math.max(bot.nextShotAt, now + 100);
      }

      if (bot.state === "SEEK_COVER" && now >= bot.stateUntil) {
        bot.state = "INVESTIGATE";
        bot.coverHoldUntil = 0;
        bot.nextDecisionAt = now;
      }

      if (now >= bot.nextDecisionAt) {
        bot.nextDecisionAt = now + 360;
        if (bot.state === "SEEK_COVER" && now < bot.stateUntil) {
          bot.destinationX = bot.coverX;
          bot.destinationZ = bot.coverZ;
        } else if (seesPlayer) {
          if (bot.health <= profile.coverHealthThreshold && now >= bot.coverCooldownUntil) {
            const cover = this.findBotCover(bot, playerX, playerZ);
            bot.coverCooldownUntil = now + 2400;
            if (cover) {
              bot.state = "SEEK_COVER";
              bot.coverX = cover.x;
              bot.coverZ = cover.z;
              bot.stateUntil = now + 4600;
              bot.coverHoldUntil = 0;
              bot.destinationX = cover.x;
              bot.destinationZ = cover.z;
            }
          }

          if (bot.state !== "SEEK_COVER") {
            if (distance < 6.5) {
              bot.state = "RETREAT";
              const inverseDistance = 1 / Math.max(0.001, distance);
              bot.destinationX = botPosition.x - dxToPlayer * inverseDistance * 6;
              bot.destinationZ = botPosition.z - dzToPlayer * inverseDistance * 6;
            } else if (distance < 14) {
              bot.state = "REPOSITION";
              const inverseDistance = 1 / Math.max(0.001, distance);
              const radialX = dxToPlayer * inverseDistance;
              const radialZ = dzToPlayer * inverseDistance;
              bot.destinationX = botPosition.x - radialZ * bot.strafeSign * 5 + radialX * 1.1;
              bot.destinationZ = botPosition.z + radialX * bot.strafeSign * 5 + radialZ * 1.1;
            } else {
              bot.state = "ENGAGE";
              bot.destinationX = playerX;
              bot.destinationZ = playerZ;
            }
          }
        } else if (bot.lastSeenAt > 0 && now - bot.lastSeenAt < 2300) {
          bot.state = "INVESTIGATE";
          bot.destinationX = bot.lastSeenX;
          bot.destinationZ = bot.lastSeenZ;
        } else {
          bot.state = "PATROL";
          const patrol = this.practicePatrolPoints[bot.patrolIndex]!;
          if (Math.hypot(patrol.x - botPosition.x, patrol.z - botPosition.z) < 2.1) {
            bot.patrolIndex = (bot.patrolIndex + 1) % this.practicePatrolPoints.length;
          }
          const nextPatrol = this.practicePatrolPoints[bot.patrolIndex]!;
          bot.destinationX = nextPatrol.x;
          bot.destinationZ = nextPatrol.z;
        }
      }

      if (bot.state === "SEEK_COVER") {
        const coverDistance = Math.hypot(bot.coverX - botPosition.x, bot.coverZ - botPosition.z);
        if (coverDistance < 1.15) {
          if (bot.coverHoldUntil === 0) bot.coverHoldUntil = now + 720;
          else if (now >= bot.coverHoldUntil) {
            bot.state = "INVESTIGATE";
            bot.nextDecisionAt = now;
            bot.coverHoldUntil = 0;
          }
        }
        bot.destinationX = bot.coverX;
        bot.destinationZ = bot.coverZ;
      } else if (bot.state === "ENGAGE" && seesPlayer) {
        bot.destinationX = playerX;
        bot.destinationZ = playerZ;
      } else if (bot.state === "INVESTIGATE") {
        bot.destinationX = bot.lastSeenX;
        bot.destinationZ = bot.lastSeenZ;
        if (!seesPlayer && Math.hypot(bot.destinationX - botPosition.x, bot.destinationZ - botPosition.z) < 1.6) {
          bot.lastSeenAt = 0;
          bot.state = "PATROL";
          bot.nextDecisionAt = now;
        }
      } else if (bot.state === "PATROL") {
        const patrol = this.practicePatrolPoints[bot.patrolIndex]!;
        bot.destinationX = patrol.x;
        bot.destinationZ = patrol.z;
      }

      const movingBefore = Math.hypot(bot.destinationX - botPosition.x, bot.destinationZ - botPosition.z) > 0.8;
      this.moveBotAlongPath(bot, bot.destinationX, bot.destinationZ, delta, now, profile.movementSpeed);
      const moving = Math.hypot(bot.destinationX - botPosition.x, bot.destinationZ - botPosition.z) > 0.8;
      bot.character?.setLocomotion(moving ? profile.movementSpeed : 0);
      bot.character?.update(delta);
      bot.group.position.y = moving ? Math.abs(Math.sin(bot.walkPhase * 2)) * 0.025 : 0;
      bot.group.scale.setScalar(now < bot.damageFlashUntil ? 1.035 : 1);
      bot.muzzleFlash.visible = now < bot.muzzleFlashUntil;

      const hasAimMemory = seesPlayer || (bot.lastSeenAt > 0 && now - bot.lastSeenAt < 2300);
      const aimX = seesPlayer ? playerX : bot.lastSeenX;
      const aimZ = seesPlayer ? playerZ : bot.lastSeenZ;
      if (hasAimMemory) {
        const targetYaw = Math.atan2(-(aimX - botPosition.x), -(aimZ - botPosition.z));
        bot.group.rotation.y = rotateAngleToward(bot.group.rotation.y, targetYaw, profile.aimTurnRate * delta);
      }

      if (seesPlayer && distance <= profile.maxEngageRange && now >= bot.reactionReadyAt && this.practiceHealth > 0) {
        const desiredWeapon = getWeaponForDistance(distance);
        if (desiredWeapon !== bot.weaponId && bot.reloadingUntil === 0) {
          bot.weaponId = desiredWeapon;
          bot.ammo = bot.ammoByWeapon[desiredWeapon];
          bot.burstShotsRemaining = 0;
          bot.burstPauseUntil = now + 90;
        }

        const weapon = WEAPONS[bot.weaponId];
        if (bot.ammo <= 0 && bot.reloadingUntil === 0) {
          bot.reloadingUntil = now + weapon.reloadMs;
          bot.burstShotsRemaining = 0;
        }

        const targetYaw = Math.atan2(-dxToPlayer, -dzToPlayer);
        const aimError = Math.abs(angleDifference(targetYaw, bot.group.rotation.y));
        if (bot.reloadingUntil === 0
          && aimError <= profile.aimTolerance
          && now >= bot.burstPauseUntil
          && isAttackReady(now, bot.nextShotAt, bot.reloadingUntil)) {
          if (bot.burstShotsRemaining <= 0) {
            bot.burstShotsRemaining = profile.burstMin
              + Math.floor(nextBotRandom(bot) * (profile.burstMax - profile.burstMin + 1));
          }
          bot.ammo = Math.max(0, bot.ammo - 1);
          bot.ammoByWeapon[bot.weaponId] = bot.ammo;
          bot.nextShotAt = now + weapon.fireIntervalMs * profile.fireIntervalScale;
          bot.burstShotsRemaining -= 1;
          bot.muzzleFlashUntil = now + 72;
          bot.muzzleFlash.visible = true;

          const hitChance = getBotHitChance(profile, distance, weapon.range, playerMoving, movingBefore);
          if (nextBotRandom(bot) < hitChance) {
            const pelletFactor = weapon.pellets > 1 ? 2 : 1;
            const damage = Math.max(1, Math.round(weapon.damage * pelletFactor * profile.damageScale));
            this.practiceHealth = Math.max(0, this.practiceHealth - damage);
            this.onDamageDirection?.(this.getDamageDirection({ x: botPosition.x, z: botPosition.z }));
            if (this.practiceHealth === 0 && this.practicePlayerRespawnAt === 0) {
              this.practiceDeaths += 1;
              this.practicePlayerRespawnAt = now + 1750;
            }
            this.emitPracticeStats(false, "damage");
            this.emitTrainingTelemetry({ type: "damage", health: this.practiceHealth });
          }

          if (bot.burstShotsRemaining <= 0) {
            bot.burstPauseUntil = now + profile.burstPauseMs * (0.85 + nextBotRandom(bot) * 0.3);
            bot.nextShotAt = Math.max(bot.nextShotAt, bot.burstPauseUntil);
          }
        }
      }
    }
  }

  private handlePracticeShot(): void {
    const weapon = WEAPONS[this.weaponId];
    if (this.practiceReloading || this.practiceAmmo <= 0) return;
    this.practiceAmmo -= 1; this.practiceShots += 1;
    const now = performance.now();
    const shotIntervalMs = this.lastPracticeTelemetryShotAt === 0 ? null : Math.max(0, now - this.lastPracticeTelemetryShotAt);
    this.lastPracticeTelemetryShotAt = now;
    const hitTargets = new Set<number>();
    const targetReactionTimes = new Map<number, number>();
    const botDamage = new Map<number, number>();
    const activeTargets: THREE.Object3D[] = this.practiceTargets.filter((target) => target.active).map((target) => target.hitMesh);
    if (this.botMode) for (const bot of this.practiceBots) if (bot.alive) activeTargets.push(...bot.hitMeshes);
    // Refresh parent transforms so moving target hitboxes and the camera are raycast at their current poses.
    this.scene.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    for (let pellet = 0; pellet < weapon.pellets; pellet += 1) {
      this.practiceNdc.set((Math.random() - 0.5) * weapon.spread * 1.6, (Math.random() - 0.5) * weapon.spread * 1.6);
      this.practiceRaycaster.setFromCamera(this.practiceNdc, this.camera);
      this.practiceRaycaster.far = weapon.range;
      const hit = this.practiceRaycaster.intersectObjects(activeTargets, false)[0];
      if (!hit) continue;

      const rayOrigin = this.practiceRaycaster.ray.origin;
      const rayDirection = this.practiceRaycaster.ray.direction;
      const blockedByCover = this.arenaBlockers.some((blocker) => {
        const blockerDistance = rayAabbIntersection(
          { x: rayOrigin.x, y: rayOrigin.y, z: rayOrigin.z },
          { x: rayDirection.x, y: rayDirection.y, z: rayDirection.z },
          blocker,
          hit.distance
        );
        return blockerDistance !== null && blockerDistance < hit.distance - 1e-3;
      });
      if (blockedByCover) continue;

      this.spawnImpact(hit.point, this.botMode ? 0xffa45c : 0x62c8ee);
      const targetIndex = hit.object.userData.practiceTargetIndex;
      const botIndex = hit.object.userData.practiceBotId;
      if (typeof targetIndex === "number") {
        const target = this.practiceTargets[targetIndex];
        if (target?.active) {
          hitTargets.add(targetIndex);
          targetReactionTimes.set(targetIndex, Math.max(0, now - target.activatedAt));
        }
      }
      if (typeof botIndex === "number") botDamage.set(botIndex, (botDamage.get(botIndex) ?? 0) + weapon.damage);
    }
    for (const targetIndex of hitTargets) {
      const target = this.practiceTargets[targetIndex];
      if (!target?.active) continue;
      target.active = false; target.group.visible = false; target.respawnAt = now + 1100;
      this.practiceScore += 100;
    }
    let didKill = false;
    for (const [botIndex, damage] of botDamage) {
      const bot = this.practiceBots[botIndex];
      if (!bot?.alive) continue;
      bot.health = Math.max(0, bot.health - damage);
      bot.damageFlashUntil = now + 145;
      this.practiceScore += 25;
      if (bot.health === 0) {
        bot.alive = false;
        bot.character?.setDead(true);
        bot.deathVisibleUntil = now + 650;
        bot.group.visible = true;
        bot.respawnAt = now + 3200;
        this.practiceBotKills += 1;
        this.practiceScore += 225;
        didKill = true;
      }
    }
    const didHit = hitTargets.size > 0 || botDamage.size > 0;
    if (didHit) this.practiceHits += 1;
    const movingTargetHit = Array.from(hitTargets).some((targetIndex) => (this.practiceTargets[targetIndex]?.amplitude ?? 0) > 0);
    const reactionValues = Array.from(targetReactionTimes.values());
    const reactionMs = reactionValues.length > 0 ? Math.min(...reactionValues) : null;
    this.emitPracticeStats(didHit, didKill ? "kill" : didHit ? "hit" : null);
    this.emitTrainingTelemetry({
      type: "shot", hit: didHit, movingTargetHit, reactionMs, shotIntervalMs,
      botHit: botDamage.size > 0, weaponId: this.weaponId
    });
    if (didKill) this.emitTrainingTelemetry({ type: "bot-kill", totalKills: this.practiceBotKills });
  }

  private reloadPracticeWeapon(): void {
    const weapon = WEAPONS[this.weaponId];
    if (this.practiceReloading || this.practiceAmmo >= weapon.magazine) return;
    const ammoBefore = this.practiceAmmo;
    const reloadStartedAt = performance.now();
    const reloadingWeaponId = this.weaponId;
    this.practiceReloading = true; this.playReloadAnimation(weapon.reloadMs); this.emitPracticeStats();
    this.emitTrainingTelemetry({ type: "reload-start", weaponId: reloadingWeaponId, ammoBefore, magazine: weapon.magazine });
    if (this.practiceReloadTimer !== null) window.clearTimeout(this.practiceReloadTimer);
    this.practiceReloadTimer = window.setTimeout(() => {
      this.practiceAmmo = weapon.magazine;
      this.practiceAmmoByWeapon.set(this.weaponId, this.practiceAmmo);
      this.practiceReloading = false; this.practiceReloadTimer = null; this.emitPracticeStats();
      this.emitTrainingTelemetry({
        type: "reload-complete", weaponId: reloadingWeaponId, ammoBefore, magazine: weapon.magazine,
        durationMs: performance.now() - reloadStartedAt, reloadMs: weapon.reloadMs
      });
    }, weapon.reloadMs);
  }

  private equipPracticeWeapon(weaponId: WeaponId): void {
    if (this.weaponId === weaponId || this.practiceReloading) return;
    const previousWeaponId = this.weaponId;
    this.practiceAmmoByWeapon.set(this.weaponId, this.practiceAmmo);
    this.buildWeapon(weaponId);
    this.practiceAmmo = this.practiceAmmoByWeapon.get(weaponId) ?? WEAPONS[weaponId].magazine;
    this.emitPracticeStats();
    this.emitTrainingTelemetry({ type: "weapon-switch", previousWeaponId, weaponId });
  }

  private buildPhysics(): void {
    const floorBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.fixed().setTranslation(0, -0.5, 0)
    );
    this.world.createCollider(RAPIER.ColliderDesc.cuboid(30, 0.5, 30).setFriction(0.92), floorBody);

    this.playerBody = this.world.createRigidBody(
      RAPIER.RigidBodyDesc.kinematicPositionBased()
        .setTranslation(0, MOVEMENT.groundY, 18)
        .lockRotations()
    );
    this.movementState = {
      x: 0, y: MOVEMENT.groundY, z: 18,
      vx: 0, vy: 0, vz: 0, yaw: 0,
      grounded: true, jumpWasDown: false
    };
    const capsule = RAPIER.ColliderDesc.capsule(0.48, 0.32)
      .setFriction(0.02)
      .setRestitution(0)
      .setDensity(1.1);
    this.world.createCollider(capsule, this.playerBody);
  }

  private clearWeaponViewmodel(): void {
    this.weaponAnimationController?.dispose();
    this.weaponAnimationController = null;
    this.reloadAnimationActive = false;
    if (this.weaponGroup) this.camera.remove(this.weaponGroup);
    if (this.weaponFallbackRoot) disposeObject3DResources(this.weaponFallbackRoot);
    if (this.weaponHandsRoot) disposeObject3DResources(this.weaponHandsRoot);
    if (this.weaponEffectsRoot) disposeObject3DResources(this.weaponEffectsRoot);
    if (this.weaponModelRoot && this.weaponGroup) this.weaponGroup.remove(this.weaponModelRoot);
    this.weaponGroup?.clear();
    this.weaponFallbackRoot = null;
    this.weaponModelRoot = null;
    this.weaponHandsRoot = null;
    this.weaponEffectsRoot = null;
    this.weaponAdsMarker = null;
    this.weaponMuzzleMarker = null;
    this.weaponEjectMarker = null;
    this.canvas.dataset.muzzleMarker = "PROCEDURAL";
    this.canvas.dataset.ejectionMarker = "PROCEDURAL";
    this.canvas.dataset.gripMarker = "PROCEDURAL";
    this.canvas.dataset.animationClips = "";
    this.canvas.dataset.lastAnimationRequest = "none";
  }

  private createProceduralWeapon(weaponId: WeaponId): THREE.Group {
    const root = new THREE.Group();
    const receiverMat = new THREE.MeshStandardMaterial({ color: 0x202a30, metalness: 0.76, roughness: 0.3 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x68777d, metalness: 0.82, roughness: 0.25 });
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x11191e, metalness: 0.18, roughness: 0.84 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xf07835, emissive: 0x6e2609, emissiveIntensity: 0.35, metalness: 0.38, roughness: 0.4 });

    const addBox = (size: [number, number, number], position: [number, number, number],
      material: THREE.Material, rotation: [number, number, number] = [0, 0, 0]): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      mesh.position.set(...position);
      mesh.rotation.set(...rotation);
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      root.add(mesh);
      return mesh;
    };
    const addBarrel = (x: number, y: number, z: number, length: number, radius: number): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.92, radius, length, 16), steelMat);
      mesh.rotation.x = Math.PI / 2;
      mesh.position.set(x, y, z);
      mesh.castShadow = false;
      root.add(mesh);
      return mesh;
    };
    const addGrip = (x = 0, z = -0.2): void => {
      addBox([0.12, 0.25, 0.14], [x, -0.17, z], gripMat, [-0.18, 0, 0]);
      addBox([0.105, 0.18, 0.12], [x, -0.31, z - 0.015], steelMat, [-0.12, 0, 0]);
    };

    if (weaponId === "assaultRifle") {
      addBox([0.22, 0.17, 0.68], [0, 0, -0.35], receiverMat);
      addBox([0.18, 0.13, 0.43], [0, -0.005, -0.73], steelMat);
      addBarrel(0, 0.015, -0.98, 0.62, 0.035);
      addBox([0.17, 0.14, 0.3], [0, -0.01, 0.12], receiverMat);
      addBox([0.13, 0.28, 0.18], [0, -0.19, -0.4], steelMat, [-0.13, 0, 0]);
      addGrip();
      addBox([0.12, 0.05, 0.2], [0, 0.12, -0.4], receiverMat);
      addBox([0.075, 0.09, 0.1], [0, 0.18, -0.4], accentMat);
      addBox([0.04, 0.035, 0.34], [0, 0.105, -0.76], steelMat);
    } else if (weaponId === "sniper") {
      addBox([0.23, 0.17, 0.82], [0, 0, -0.45], receiverMat);
      addBox([0.17, 0.13, 0.56], [0, -0.005, -0.92], steelMat);
      addBarrel(0, 0.015, -1.35, 1.05, 0.027);
      addBox([0.2, 0.16, 0.48], [0, -0.015, 0.18], receiverMat);
      addBox([0.13, 0.24, 0.16], [0, -0.18, -0.45], steelMat, [-0.1, 0, 0]);
      addGrip();
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.42, 20), steelMat);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.2, -0.62);
      root.add(scope);
      addBox([0.2, 0.06, 0.12], [0, 0.14, -0.62], receiverMat);
      addBox([0.1, 0.07, 0.08], [0, 0.25, -0.62], accentMat);
      addBox([0.045, 0.3, 0.055], [0, -0.22, -0.95], steelMat);
    } else if (weaponId === "shotgun") {
      addBox([0.25, 0.2, 0.58], [0, 0, -0.34], receiverMat);
      addBox([0.28, 0.15, 0.31], [0, -0.005, -0.7], steelMat);
      addBarrel(0, 0.025, -0.96, 0.82, 0.046);
      addBox([0.18, 0.15, 0.36], [0, -0.015, 0.14], receiverMat);
      addBox([0.15, 0.2, 0.2], [0, -0.15, -0.34], steelMat);
      addGrip();
      addBox([0.045, 0.045, 0.58], [0, -0.12, -0.82], gripMat);
      addBox([0.1, 0.06, 0.13], [0, 0.14, -0.34], accentMat);
    } else if (weaponId === "smg") {
      addBox([0.19, 0.15, 0.48], [0, 0, -0.28], receiverMat);
      addBox([0.15, 0.12, 0.27], [0, -0.005, -0.55], steelMat);
      addBarrel(0, 0.015, -0.72, 0.38, 0.03);
      addBox([0.15, 0.12, 0.18], [0, -0.01, 0.035], receiverMat);
      addBox([0.11, 0.25, 0.14], [0.045, -0.18, -0.31], steelMat, [-0.12, 0, -0.05]);
      addGrip();
      addBox([0.12, 0.045, 0.16], [0, 0.115, -0.32], receiverMat);
      addBox([0.045, 0.07, 0.08], [0, 0.17, -0.32], accentMat);
    } else {
      addBox([0.17, 0.13, 0.44], [0, 0.025, -0.31], receiverMat);
      addBox([0.15, 0.055, 0.32], [0, 0.105, -0.34], steelMat);
      addBarrel(0, 0.035, -0.62, 0.34, 0.027);
      addGrip(0, -0.2);
      addBox([0.09, 0.17, 0.1], [0, -0.31, -0.23], steelMat);
      addBox([0.045, 0.025, 0.055], [0, 0.16, -0.47], accentMat);
    }
    return root;
  }

  private createWeaponHands(): THREE.Group {
    const hands = new THREE.Group();
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x344a55, metalness: 0.12, roughness: 0.88 });
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x11191e, metalness: 0.18, roughness: 0.84 });
    const supportSleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.32, 4, 8), sleeveMat);
    supportSleeve.position.set(-0.12, -0.3, -0.32);
    supportSleeve.rotation.set(Math.PI / 2.6, 0, 0.2);
    supportSleeve.castShadow = false;
    hands.add(supportSleeve);
    const supportHand = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.16), gripMat);
    supportHand.position.set(-0.08, -0.19, -0.55);
    supportHand.castShadow = false;
    hands.add(supportHand);
    return hands;
  }

  private buildWeapon(weaponId: WeaponId = this.weaponId): void {
    const generation = ++this.weaponLoadGeneration;
    this.clearWeaponViewmodel();
    this.weaponId = weaponId;
    this.canvas.dataset.weaponId = weaponId;
    const spec = WEAPON_VIEWMODELS[weaponId];
    this.canvas.dataset.muzzleMarker = "PROCEDURAL";
    this.canvas.dataset.ejectionMarker = "PROCEDURAL";
    this.canvas.dataset.gripMarker = "PROCEDURAL";
    this.canvas.dataset.casingSpawnSource = "PROCEDURAL";

    this.weaponGroup = new THREE.Group();
    this.weaponFallbackRoot = this.createProceduralWeapon(weaponId);
    this.weaponGroup.add(this.weaponFallbackRoot);
    this.weaponHandsRoot = this.createWeaponHands();
    this.weaponGroup.add(this.weaponHandsRoot);

    this.weaponEffectsRoot = new THREE.Group();
    this.muzzleFlash = new THREE.Mesh(
      new THREE.SphereGeometry(0.075, 10, 8),
      new THREE.MeshBasicMaterial({ color: 0xffc06a, toneMapped: false })
    );
    this.muzzleFlash.position.set(...spec.fallbackMuzzle);
    this.muzzleFlash.scale.setScalar(spec.muzzleFlashScale);
    this.muzzleFlash.visible = false;
    this.weaponEffectsRoot.add(this.muzzleFlash);
    this.muzzleLight = new THREE.PointLight(0xff8b3d, 0, 3, 2);
    this.muzzleLight.position.copy(this.muzzleFlash.position);
    this.weaponEffectsRoot.add(this.muzzleLight);
    this.weaponGroup.add(this.weaponEffectsRoot);

    this.weaponGroup.position.set(...spec.hipOffset);
    this.camera.add(this.weaponGroup);
    this.scene.add(this.camera);

    void loadWeaponModel(weaponId).then(({ root: model, animations }) => {
      if (this.disposed || generation !== this.weaponLoadGeneration || weaponId !== this.weaponId) return;

      const weaponRoot = model.getObjectByName("SC_ROOT");
      const muzzleAnchor = model.getObjectByName("SC_MUZZLE");
      const adsAnchor = model.getObjectByName("SC_ADS");
      const ejectAnchor = model.getObjectByName("SC_EJECT");
      const gripAnchor = model.getObjectByName("SC_GRIP");
      if (!weaponRoot || !muzzleAnchor || !adsAnchor || !ejectAnchor || !gripAnchor) {
        throw new Error("GLB is missing SC_ROOT or one of SC_MUZZLE, SC_ADS, SC_EJECT and SC_GRIP attachment nodes");
      }
      if ([muzzleAnchor, adsAnchor, ejectAnchor, gripAnchor].some((anchor) => anchor.parent !== weaponRoot)) {
        throw new Error("GLB attachment nodes must be direct children of SC_ROOT");
      }

      model.updateMatrixWorld(true);
      const muzzleWorld = muzzleAnchor.getWorldPosition(new THREE.Vector3());
      const adsWorld = adsAnchor.getWorldPosition(new THREE.Vector3());
      const ejectWorld = ejectAnchor.getWorldPosition(new THREE.Vector3());
      const gripWorld = gripAnchor.getWorldPosition(new THREE.Vector3());
      // Validate the authoring contract in SC_ROOT-local space so intentional
      // per-weapon root scales (notably the compact Sidekick pistol) cannot
      // push correctly placed markers below arbitrary world-space cutoffs.
      const muzzleRootLocal = weaponRoot.worldToLocal(muzzleWorld.clone());
      const adsRootLocal = weaponRoot.worldToLocal(adsWorld.clone());
      const ejectRootLocal = weaponRoot.worldToLocal(ejectWorld.clone());
      const gripRootLocal = weaponRoot.worldToLocal(gripWorld.clone());
      if (gripRootLocal.length() > 0.05) {
        throw new Error("GLB SC_GRIP marker must define the weapon's first-person origin");
      }
      if (muzzleRootLocal.z >= -0.1 || adsRootLocal.y <= 0.1) {
        throw new Error("GLB muzzle/ADS attachment axes are not aligned for the first-person camera");
      }
      if (ejectRootLocal.x <= 0 || ejectRootLocal.y <= 0 || ejectRootLocal.z >= 0) {
        throw new Error("GLB SC_EJECT marker must sit on the right side of the receiver in front-facing weapon space");
      }

      // Runtime attachment offsets remain model-local so SC_ROOT scale is
      // applied exactly once. Shell casings use the same exported eject pivot.
      const muzzleLocal = model.worldToLocal(muzzleWorld.clone());
      const adsLocal = model.worldToLocal(adsWorld.clone());

      model.scale.setScalar(spec.scale);
      model.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.castShadow = false;
          object.receiveShadow = false;
          object.frustumCulled = false;
        }
      });

      this.weaponModelRoot = model;
      this.weaponAdsMarker = [adsLocal.x, adsLocal.y, adsLocal.z];
      this.weaponMuzzleMarker = muzzleAnchor;
      this.weaponEjectMarker = ejectAnchor;
      this.canvas.dataset.muzzleMarker = "SC_MUZZLE";
      this.canvas.dataset.ejectionMarker = "SC_EJECT";
      this.canvas.dataset.gripMarker = "SC_GRIP";
      this.muzzleFlash.position.copy(muzzleLocal.multiplyScalar(spec.scale));
      this.muzzleLight.position.copy(this.muzzleFlash.position);
      this.weaponGroup.add(model);
      this.weaponAnimationController = new WeaponAnimationController(model, animations, weaponId);
      this.canvas.dataset.animationClips = (["SC_Idle", "SC_Fire", "SC_Reload", "SC_Inspect"] as const)
        .filter((name) => this.weaponAnimationController?.hasClip(name))
        .join(",");
      this.weaponAnimationController.playIdle();

      if (this.weaponFallbackRoot) {
        this.weaponGroup.remove(this.weaponFallbackRoot);
        disposeObject3DResources(this.weaponFallbackRoot);
        this.weaponFallbackRoot = null;
      }
    }).catch((error: unknown) => {
      if (!this.disposed && generation === this.weaponLoadGeneration) {
        console.warn(`[SHOTCLASH] ${spec.assetUrl} could not be loaded; retaining procedural fallback.`, error);
      }
    });
  }

  private bindEvents(): void {
    if (this.eventsBound) return;
    this.eventsBound = true;
    this.canvas.addEventListener("click", this.handleCanvasClick);
    this.canvas.addEventListener("mousedown", this.handleMouseDown);
    this.canvas.addEventListener("contextmenu", this.handleContextMenu);
    this.canvas.addEventListener("wheel", this.handleWheel, { passive: false });
    this.canvas.addEventListener("webglcontextlost", this.handleWebGLContextLost);
    this.canvas.addEventListener("webglcontextrestored", this.handleWebGLContextRestored);
    this.canvas.addEventListener("webglcontextcreationerror", this.handleWebGLContextCreationError);
    document.addEventListener("pointerlockchange", this.handlePointerLockChange);
    document.addEventListener("pointerlockerror", this.handlePointerLockError);
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    document.addEventListener("fullscreenchange", this.handleFullscreenChange);
    window.addEventListener("mouseup", this.handleMouseUp);
    window.addEventListener("mousemove", this.handleMouseMove);
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("resize", this.handleResize);
    window.addEventListener("blur", this.handleWindowBlur);
    window.addEventListener("focus", this.handleWindowFocus);
    window.addEventListener("gamepadconnected", this.handleGamepadConnected);
    window.addEventListener("gamepaddisconnected", this.handleGamepadDisconnected);
  }
  private unbindEvents(): void {
    if (!this.eventsBound) return;
    this.eventsBound = false;
    this.canvas.removeEventListener("click", this.handleCanvasClick);
    this.canvas.removeEventListener("mousedown", this.handleMouseDown);
    this.canvas.removeEventListener("contextmenu", this.handleContextMenu);
    this.canvas.removeEventListener("wheel", this.handleWheel);
    this.canvas.removeEventListener("webglcontextlost", this.handleWebGLContextLost);
    this.canvas.removeEventListener("webglcontextrestored", this.handleWebGLContextRestored);
    this.canvas.removeEventListener("webglcontextcreationerror", this.handleWebGLContextCreationError);
    document.removeEventListener("pointerlockchange", this.handlePointerLockChange);
    document.removeEventListener("pointerlockerror", this.handlePointerLockError);
    document.removeEventListener("visibilitychange", this.handleVisibilityChange);
    document.removeEventListener("fullscreenchange", this.handleFullscreenChange);
    window.removeEventListener("mouseup", this.handleMouseUp);
    window.removeEventListener("mousemove", this.handleMouseMove);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("resize", this.handleResize);
    window.removeEventListener("blur", this.handleWindowBlur);
    window.removeEventListener("focus", this.handleWindowFocus);
    window.removeEventListener("gamepadconnected", this.handleGamepadConnected);
    window.removeEventListener("gamepaddisconnected", this.handleGamepadDisconnected);
  }

  private handleCanvasClick = (): void => {
    if (this.paused || this.contextLost || !this.focused || this.disposed) return;
    this.audio.resumeFromUserGesture();
    if (document.pointerLockElement === this.canvas) return;
    try { const request = this.canvas.requestPointerLock(); if (request && typeof (request as Promise<void>).catch === "function") void (request as Promise<void>).catch(() => this.showPointerLockFailure()); }
    catch { this.showPointerLockFailure(); }
  };

  private handleMouseDown = (event: MouseEvent): void => {
    if (this.paused || this.contextLost || !this.focused || document.pointerLockElement !== this.canvas) return;
    if (event.button === 0) { this.mouseFiring = true; this.firing = true; this.fireWeapon(); }
    if (event.button === 2) { this.mouseAiming = true; this.aiming = true; }
  };
  private handleMouseUp = (event: MouseEvent): void => {
    if (event.button === 0) this.mouseFiring = false;
    if (event.button === 2) this.mouseAiming = false;
    this.firing = this.mouseFiring || this.gamepadFiring;
    this.aiming = this.mouseAiming || this.gamepadAiming;
  };

  private fireWeapon(): void {
    if (this.paused || this.contextLost || !this.focused || this.disposed) return;
    const now = performance.now();
    const weapon = WEAPONS[this.weaponId];
    if (now - this.lastLocalShotAt < weapon.fireIntervalMs) return;
    if (this.trainingMode && (this.practiceReloading || this.practiceAmmo <= 0)) return;
    this.lastLocalShotAt = now;
    const fireAnimationStarted = this.weaponAnimationController?.playFire() ?? false;
    this.canvas.dataset.lastAnimationRequest = `SC_Fire:${fireAnimationStarted ? "started" : "unavailable"}`;
    this.audio.playShot(this.weaponId);
    this.spawnShellCasing(now);
    if (this.trainingMode) this.handlePracticeShot();
    else this.handlers.onShoot?.({ yaw: this.yaw, pitch: this.pitch, sequence: ++this.shotSequence, clientTimestamp: Date.now() });
    const weaponViewmodel = WEAPON_VIEWMODELS[this.weaponId];
    const recoil = weaponViewmodel.recoil;
    this.weaponRecoil = Math.min(0.18, this.weaponRecoil + recoil);
    this.cameraRecoil = Math.min(0.12, this.cameraRecoil + recoil * 0.3);
    this.shootFlashUntil = now + weaponViewmodel.muzzleFlashMs;
  }

  private handlePointerLockChange = (): void => {
    if (document.pointerLockElement === this.canvas) {
      this.pointerLockObserved = true;
      this.audio.resumeFromUserGesture();
      if (this.paused && this.focused && !this.contextLost) this.setPaused(false);
      this.reportRuntimeStatus(null);
      return;
    }
    this.mouseFiring = this.mouseAiming = false;
    this.firing = this.gamepadFiring;
    this.aiming = this.gamepadAiming;
    this.keys.clear();
    if (this.pointerLockObserved && !this.paused && !this.disposed) this.setPaused(true);
  };

  private handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private handleWheel = (event: WheelEvent): void => {
    if (!this.aiming || this.weaponId !== "sniper" || event.deltaY === 0) return;
    event.preventDefault();
    this.sniperZoomFov = THREE.MathUtils.clamp(this.sniperZoomFov + Math.sign(event.deltaY) * 2, 30, 56);
  };

  private handleMouseMove = (event: MouseEvent): void => {
    if (this.paused || this.contextLost || !this.focused || document.pointerLockElement !== this.canvas) return;
    const aimScale = this.aiming ? 0.72 : 1;
    const yawDelta = -event.movementX * this.sensitivity * aimScale;
    const pitchDelta = -event.movementY * this.sensitivity * aimScale;
    this.yaw += yawDelta;
    this.pitch += pitchDelta;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.38, 1.38);
    this.emitTrainingTelemetry({ type: "aim", yawDelta, pitchDelta, aiming: this.aiming });
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    if (this.paused || this.contextLost || !this.focused) return;
    if (event.code === "Escape" && !event.repeat) { this.setPaused(true); return; }
    this.audio.resumeFromUserGesture();
    this.keys.add(event.code);
    if (event.code === "Space") event.preventDefault();
    if (event.code === "KeyI" && !event.repeat) {
      event.preventDefault();
      this.playInspectAnimation();
      return;
    }
    if (event.code === "KeyR" && !event.repeat) { if (this.trainingMode) this.reloadPracticeWeapon(); else this.handlers.onReload?.(); }
    const weaponKeys: Record<string, WeaponId> = {
      Digit1: "assaultRifle",
      Digit2: "sniper",
      Digit3: "shotgun",
      Digit4: "smg",
      Digit5: "pistol"
    };
    const selectedWeapon = weaponKeys[event.code];
    if (selectedWeapon && !event.repeat) {
      if (this.trainingMode) this.equipPracticeWeapon(selectedWeapon);
      else this.handlers.onEquip?.(selectedWeapon);
    }
  };

  private handleKeyUp = (event: KeyboardEvent): void => {
    this.keys.delete(event.code);
  };

  private handleResize = (): void => {
    this.resize();
  };

  private resize(): void {
    if (!this.renderer || this.contextLost) return;
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private updateMovement(delta: number): void {
    const locked = this.botMode && this.practiceHealth <= 0;
    const axes = normalizeMovementAxes(
      (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0) + this.gamepadMove.y,
      (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0) + this.gamepadMove.x
    );
    const input: MovementInput = {
      sequence: ++this.nextInputSequence,
      forward: locked ? 0 : axes.forward, strafe: locked ? 0 : axes.strafe,
      jump: !locked && (this.keys.has("Space") || this.gamepadJump),
      sprint: !locked && (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")), yaw: this.yaw, pitch: this.pitch
    };
    if (this.networked) {
      this.inputHistory.push(input);
      if (this.inputHistory.length > MOVEMENT.maxInputHistory) this.inputHistory.shift();
      this.handlers.onInput?.(input);
    }
    const previousX = this.movementState.x;
    const previousZ = this.movementState.z;
    const jumpWasDown = this.movementState.jumpWasDown;
    this.movementState = simulateMovementStep(
      this.movementState, input, this.arenaBlockers, delta
    );
    this.emitTrainingTelemetry({
      type: "movement", deltaMs: delta * 1000,
      distanceDelta: Math.hypot(this.movementState.x - previousX, this.movementState.z - previousZ),
      sprinting: input.sprint && (input.forward !== 0 || input.strafe !== 0),
      jumpPressed: input.jump && !jumpWasDown && this.movementState.vy > 0,
      aiming: this.aiming
    });
    this.playerBody.setTranslation({
      x: this.movementState.x, y: this.movementState.y, z: this.movementState.z
    }, true);
  }

  private reportRuntimeStatus(status: RuntimeStatus | null): void { this.runtimeStatusHandler?.(status); }
  private showPointerLockFailure(): void {
    const ua = typeof navigator === "undefined" ? "" : navigator.userAgent;
    const message = /Firefox/i.test(ua) ? "Firefox blocked mouse capture. Click Resume again and allow pointer lock."
      : /Safari/i.test(ua) && !/Chrome|Chromium/i.test(ua) ? "Safari requires a direct click on Resume to grant pointer lock."
      : /Chrome|Chromium|Edg/i.test(ua) ? "Your browser blocked mouse capture. Click Resume again, then click inside the arena."
      : "Mouse capture was blocked. Click Resume again to retry pointer lock.";
    this.reportRuntimeStatus({ kind: "warning", message });
  }
  private handlePointerLockError = (): void => { this.showPointerLockFailure(); };
  private handleWindowBlur = (): void => {
    if (this.disposed || !this.focused) return;
    this.focused = false; this.gamepadNeedsNeutral = true; this.gamepadPreviousButtons.clear();
    if (!this.paused) this.setPaused(true);
    this.audio.suspendForFocusLoss(); this.resetFrameTiming(); this.stopAnimationLoop();
    this.reportRuntimeStatus({ kind: "info", message: "Game paused because the window lost focus. Return here and press Resume; held inputs were cleared." });
  };
  private handleWindowFocus = (): void => { if (!document.hidden) this.handleFocusReturned(); };
  private handleVisibilityChange = (): void => { if (document.hidden) this.handleWindowBlur(); else if (document.hasFocus()) this.handleFocusReturned(); };
  private handleFocusReturned(): void {
    if (this.disposed || this.contextLost || this.focused || document.hidden) return;
    this.focused = true; this.gamepadNeedsNeutral = true; this.gamepadPreviousButtons.clear(); this.resetFrameTiming();
    this.reportRuntimeStatus({ kind: "info", message: "Focus restored. The match remains paused; press Resume to safely recapture the mouse." });
    this.startAnimationLoop();
  }
  private handleWebGLContextLost = (event: Event): void => {
    event.preventDefault(); if (this.disposed || this.contextLost) return;
    this.contextLost = true; this.stopAnimationLoop(); if (!this.paused) this.setPaused(true);
    this.audio.suspendForFocusLoss();
    this.reportRuntimeStatus({ kind: "warning", message: "Graphics context lost. Rendering is paused while the browser restores WebGL; your match state is preserved." });
  };
  private handleWebGLContextRestored = (): void => {
    if (this.disposed || !this.contextLost) return;
    try {
      // Three.js owns the WebGLRenderer's context-restoration lifecycle. Keep
      // that renderer (and its scene resources) instead of constructing a
      // second renderer against the same canvas/context.
      if (!this.renderer) throw new Error("The original WebGL renderer is unavailable.");
      this.contextLost = false;
      this.renderer.resetState();
      this.applyGraphicsSettings();
      this.resetFrameTiming();
      this.reportRuntimeStatus({ kind: "info", message: "Graphics restored. Your match is preserved; press Resume to continue." });
      this.startAnimationLoop();
    } catch (error) {
      this.contextLost = true;
      this.stopAnimationLoop();
      this.reportRuntimeStatus({ kind: "error", message: "Graphics recovery failed. Reload SHOTCLASH to try again. " + (error instanceof Error ? error.message : "") });
    }
  };
  private handleWebGLContextCreationError = (event: Event): void => {
    const detail = (event as WebGLContextEvent).statusMessage;
    this.reportRuntimeStatus({ kind: "error", message: "The browser could not create WebGL. Enable hardware acceleration or try another browser. " + (detail || "") });
  };
  private handleFullscreenChange = (): void => { this.resize(); };
  private handleGamepadConnected = (event: GamepadEvent): void => {
    this.gamepadIndex = event.gamepad.index; this.gamepadConnected = true; this.gamepadNeedsNeutral = true;
    this.gamepadPreviousButtons.clear(); this.gamepadStatusHandler?.(true, event.gamepad.id);
  };
  private handleGamepadDisconnected = (event: GamepadEvent): void => {
    if (this.gamepadIndex !== event.gamepad.index) return;
    this.gamepadIndex = null; this.gamepadConnected = false; this.gamepadMove.set(0, 0);
    this.gamepadJump = this.gamepadFiring = this.gamepadAiming = false;
    this.firing = this.mouseFiring; this.aiming = this.mouseAiming; this.gamepadPreviousButtons.clear();
    this.gamepadStatusHandler?.(false);
  };
  private detectConnectedGamepad(): void {
    if (typeof navigator === "undefined" || !navigator.getGamepads) return;
    try {
      const pad = Array.from(navigator.getGamepads()).find((item): item is Gamepad => Boolean(item?.connected));
      if (pad) { this.gamepadIndex = pad.index; this.gamepadConnected = true; this.gamepadNeedsNeutral = true; this.gamepadStatusHandler?.(true, pad.id); }
    } catch { /* Browser may gate controller polling until a gesture. */ }
  }
  private updateGamepadInput(delta: number): void {
    if (this.paused || this.contextLost || !this.focused || !navigator.getGamepads) return;
    let pads: (Gamepad | null)[];
    try { pads = Array.from(navigator.getGamepads()); } catch { return; }
    let pad = this.gamepadIndex === null ? null : pads[this.gamepadIndex] ?? null;
    if (!pad?.connected) {
      pad = pads.find((item): item is Gamepad => Boolean(item?.connected)) ?? null;
      if (pad) { this.gamepadIndex = pad.index; if (!this.gamepadConnected) { this.gamepadConnected = true; this.gamepadStatusHandler?.(true, pad.id); } }
      else {
        if (this.gamepadConnected) this.gamepadStatusHandler?.(false);
        this.gamepadConnected = false; this.gamepadIndex = null; this.gamepadMove.set(0, 0);
        this.gamepadJump = this.gamepadFiring = this.gamepadAiming = false;
        this.firing = this.mouseFiring; this.aiming = this.mouseAiming; return;
      }
    }
    const lx = Number.isFinite(pad.axes[0]) ? pad.axes[0]! : 0, ly = Number.isFinite(pad.axes[1]) ? pad.axes[1]! : 0;
    const rx = Number.isFinite(pad.axes[2]) ? pad.axes[2]! : 0, ry = Number.isFinite(pad.axes[3]) ? pad.axes[3]! : 0;
    const trigger = (i: number): number => readGamepadTrigger(pad!.buttons[i]);
    const pressed = (i: number): boolean => Boolean(pad!.buttons[i]?.pressed);
    const neutralButtons = [0,1,3,6,7,14,15].every(i => !pressed(i) && trigger(i) < 0.12);
    if (this.gamepadNeedsNeutral) {
      this.gamepadMove.set(0,0); this.gamepadJump = this.gamepadFiring = this.gamepadAiming = false;
      this.firing = this.mouseFiring; this.aiming = this.mouseAiming; this.gamepadPreviousButtons.clear();
      if (neutralButtons && [lx,ly,rx,ry].every(v => Math.abs(v) < 0.12)) this.gamepadNeedsNeutral = false;
      return;
    }
    this.gamepadMove.set(applyGamepadDeadZone(lx,this.gamepadSettings.deadZone),-applyGamepadDeadZone(ly,this.gamepadSettings.deadZone));
    const lookX=applyGamepadDeadZone(rx,this.gamepadSettings.deadZone),lookY=applyGamepadDeadZone(ry,this.gamepadSettings.deadZone);
    const nextAiming=trigger(6)>0.22,aimScale=this.mouseAiming||nextAiming?0.72:1;
    this.yaw-=lookX*this.gamepadSettings.lookSensitivity*delta*aimScale;
    this.pitch=THREE.MathUtils.clamp(this.pitch-lookY*this.gamepadSettings.lookSensitivity*delta*aimScale,-1.38,1.38);
    const previousFiring=this.gamepadFiring; this.gamepadFiring=trigger(7)>0.22; this.gamepadAiming=nextAiming; this.gamepadJump=pressed(0);
    this.firing=this.mouseFiring||this.gamepadFiring; this.aiming=this.mouseAiming||this.gamepadAiming;
    if(this.gamepadFiring&&!previousFiring)this.fireWeapon();
    const justPressed=(i:number):boolean=>pressed(i)&&!this.gamepadPreviousButtons.has(i);
    if(justPressed(1)){if(this.trainingMode)this.reloadPracticeWeapon();else this.handlers.onReload?.();}
    const weapons=Object.keys(WEAPONS) as WeaponId[],current=weapons.indexOf(this.weaponId);
    if(justPressed(3)||justPressed(15)){const next=weapons[(current+1)%weapons.length]!;if(this.trainingMode)this.equipPracticeWeapon(next);else this.handlers.onEquip?.(next);}
    else if(justPressed(14)){const prev=weapons[(current-1+weapons.length)%weapons.length]!;if(this.trainingMode)this.equipPracticeWeapon(prev);else this.handlers.onEquip?.(prev);}
    this.gamepadPreviousButtons.clear();for(const i of [0,1,3,14,15])if(pressed(i))this.gamepadPreviousButtons.add(i);
  }
  private resetFrameTiming(): void { this.accumulator=0; this.clock.start(); }
  private startAnimationLoop(): void { if(this.disposed||this.contextLost||!this.focused||this.animationRunning)return;this.animationRunning=true;this.resetFrameTiming();this.animationFrame=requestAnimationFrame(this.animate); }
  private stopAnimationLoop(): void { this.animationRunning=false;if(this.animationFrame)cancelAnimationFrame(this.animationFrame);this.animationFrame=0; }
  private sendNeutralMovementInput(): void {
    const input=neutralMovementInput(++this.nextInputSequence,this.yaw);if(!this.networked)return;
    this.inputHistory.push(input);if(this.inputHistory.length>MOVEMENT.maxInputHistory)this.inputHistory.shift();
    try{this.handlers.onInput?.(input);}catch{/* The room will resynchronize on reconnect. */}
  }

  private animate = (): void => {
    if (this.disposed || !this.animationRunning || this.contextLost || !this.focused) return;
    this.animationFrame = requestAnimationFrame(this.animate);
    if (this.paused) {
      this.renderer.render(this.scene, this.camera);
      this.performanceOverlay?.update(this.renderer);
      return;
    }
    const delta = Math.min(this.clock.getDelta(), 0.05);
    this.weaponAnimationController?.update(delta);
    this.updateGamepadInput(delta);
    this.accumulator += delta;
    while (this.accumulator >= MOVEMENT.fixedDeltaSeconds) {
      this.updateMovement(MOVEMENT.fixedDeltaSeconds);
      this.world.step();
      this.accumulator -= MOVEMENT.fixedDeltaSeconds;
    }

    const position = this.playerBody.translation();
    const velocity = this.movementState;
    this.camera.position.set(position.x, position.y + 0.55, position.z);
    this.camera.rotation.order = "YXZ";
    this.camera.rotation.y = this.yaw;
    this.camera.rotation.x = this.pitch + this.cameraRecoil;
    const aimFov = this.weaponId === "sniper" ? this.sniperZoomFov : WEAPON_VIEWMODELS[this.weaponId].aimFov;
    const targetFov = this.aiming ? aimFov : this.graphicsSettings.fieldOfView;
    const nextFov = THREE.MathUtils.lerp(this.camera.fov, targetFov, 1 - Math.exp(-13 * delta));
    if (Math.abs(nextFov - this.camera.fov) > 0.01) {
      this.camera.fov = nextFov;
      this.camera.updateProjectionMatrix();
    }

    const now = performance.now();
    const moving = Math.abs(velocity.x) + Math.abs(velocity.z) > 0.7;
    const bob = moving ? Math.sin(performance.now() * 0.012) * 0.008 : 0;
    const sprinting = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    const footstepInterval = sprinting ? 285 : 390;
    if (moving && position.y < 1.12 && now - this.lastFootstepAt > footstepInterval) {
      this.audio.playFootstep(sprinting);
      this.lastFootstepAt = now;
    }
    const reloadProgress = this.reloadAnimationActive
      ? Math.min(1, (now - this.reloadAnimationStart) / this.reloadAnimationDuration)
      : 0;
    if (this.reloadAnimationActive && reloadProgress >= 1) this.reloadAnimationActive = false;
    const reloadSwing = this.reloadAnimationActive ? Math.sin(reloadProgress * Math.PI) : 0;
    const weaponViewmodel = WEAPON_VIEWMODELS[this.weaponId];
    const adsOffset = getWeaponAdsPosition(this.weaponId, this.weaponAdsMarker);
    const targetPosition = this.aiming ? adsOffset : weaponViewmodel.hipOffset;
    const weaponBlend = 1 - Math.exp(-16 * delta);
    this.weaponGroup.position.x = THREE.MathUtils.lerp(this.weaponGroup.position.x, targetPosition[0], weaponBlend);
    this.weaponGroup.position.y = targetPosition[1] + bob - reloadSwing * 0.16;
    this.weaponGroup.position.z = targetPosition[2] + this.weaponRecoil * 0.75 + reloadSwing * 0.1;
    this.weaponGroup.rotation.x = this.weaponRecoil * 0.72 - reloadSwing * 0.58;
    if (this.weaponMuzzleMarker) {
      this.weaponGroup.updateWorldMatrix(true, false);
      this.weaponMuzzleMarker.getWorldPosition(this.scratchMuzzleWorldPosition);
      this.scratchMuzzleLocalPosition.copy(this.scratchMuzzleWorldPosition);
      this.weaponGroup.worldToLocal(this.scratchMuzzleLocalPosition);
      this.muzzleFlash.position.copy(this.scratchMuzzleLocalPosition);
      this.muzzleLight.position.copy(this.scratchMuzzleLocalPosition);
    }
    this.weaponRecoil = THREE.MathUtils.lerp(this.weaponRecoil, 0, 1 - Math.exp(-15 * delta));
    this.cameraRecoil = THREE.MathUtils.lerp(this.cameraRecoil, 0, 1 - Math.exp(-8 * delta));
    this.canvas.dataset.weaponAnimation = this.weaponAnimationController?.currentAnimation ?? "PROCEDURAL";

    const activeWeapon = WEAPONS[this.weaponId];
    if (this.firing && activeWeapon.automatic && now - this.lastLocalShotAt >= activeWeapon.fireIntervalMs) {
      this.fireWeapon();
    }

    const flashActive = now < this.shootFlashUntil;
    this.muzzleFlash.visible = flashActive;
    this.muzzleLight.intensity = flashActive ? WEAPON_VIEWMODELS[this.weaponId].muzzleLightIntensity : 0;

    for (const remote of this.remotes.values()) {
      const previousX = remote.group.position.x;
      const previousZ = remote.group.position.z;
      const renderAt = now - MOVEMENT.remoteInterpolationDelayMs;
      const snapshots = remote.snapshots;
      while (snapshots.length > 2 && snapshots[1]!.receivedAt <= renderAt) snapshots.shift();
      const first = snapshots[0];
      const second = snapshots[1];
      let baseY = remote.group.position.y;
      if (first && second) {
        const span = Math.max(1, second.receivedAt - first.receivedAt);
        const alpha = THREE.MathUtils.clamp((renderAt - first.receivedAt) / span, 0, 1);
        const yawDelta = Math.atan2(Math.sin(second.yaw - first.yaw), Math.cos(second.yaw - first.yaw));
        remote.group.position.set(
          THREE.MathUtils.lerp(first.x, second.x, alpha),
          THREE.MathUtils.lerp(first.y, second.y, alpha) - MOVEMENT.groundY,
          THREE.MathUtils.lerp(first.z, second.z, alpha)
        );
        baseY = remote.group.position.y;
        remote.group.rotation.y = first.yaw + yawDelta * alpha;
      } else {
        remote.group.position.lerp(remote.target, 1 - Math.exp(-12 * delta));
        remote.group.rotation.y = THREE.MathUtils.lerp(remote.group.rotation.y, remote.targetYaw, 1 - Math.exp(-12 * delta));
        baseY = remote.group.position.y;
      }
      const travelled = Math.hypot(remote.group.position.x - previousX, remote.group.position.z - previousZ);
      remote.movementSpeed = travelled / Math.max(delta, 0.001);
      const movingRemote = remote.movementSpeed > 0.18;
      remote.muzzleFlash.visible = now < remote.muzzleFlashUntil;
      if (remote.character) {
        remote.character.setLocomotion(remote.movementSpeed);
        remote.character.update(delta);
        remote.group.position.y = baseY;
      } else {
        if (movingRemote) remote.walkPhase += delta * 10.5;
        const stride = movingRemote ? Math.sin(remote.walkPhase) * 0.42 : 0;
        remote.leftLeg.rotation.x = THREE.MathUtils.lerp(remote.leftLeg.rotation.x, stride, 1 - Math.exp(-14 * delta));
        remote.rightLeg.rotation.x = THREE.MathUtils.lerp(remote.rightLeg.rotation.x, -stride, 1 - Math.exp(-14 * delta));
        remote.leftArm.rotation.x = THREE.MathUtils.lerp(remote.leftArm.rotation.x, -stride * 0.55, 1 - Math.exp(-14 * delta));
        remote.rightArm.rotation.x = THREE.MathUtils.lerp(remote.rightArm.rotation.x, stride * 0.55, 1 - Math.exp(-14 * delta));
        remote.group.position.y = baseY + (movingRemote ? Math.abs(Math.sin(remote.walkPhase * 2)) * 0.025 : 0);
      }
    }
    if (this.trainingMode) {
      if (this.botMode) this.updatePracticeBots(delta, now);
      else this.updatePracticeTargets(now);
    }
    this.updateVisualEffects(delta, now);

    this.canvas.dataset.firing = String(this.firing);
    this.canvas.dataset.aiming = String(this.aiming);
    this.renderer.render(this.scene, this.camera);
    this.performanceOverlay?.update(this.renderer);
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopAnimationLoop();
    if (this.practiceReloadTimer !== null) window.clearTimeout(this.practiceReloadTimer);
    try { document.exitPointerLock?.(); } catch { /* Already unlocked. */ }
    this.unbindEvents();

    const disposedResources = createObjectResourceDisposal();
    for (const id of Array.from(this.remotes.keys())) this.removeRemotePlayer(id, disposedResources);
    for (const casing of this.shellCasings) this.scene.remove(casing.mesh);
    this.shellCasings.length = 0;
    for (const geometry of this.shellCasingGeometries.values()) geometry.dispose();
    this.shellCasingGeometries.clear();
    this.shellCasingMaterial?.dispose();
    this.shellCasingMaterial = null;
    for (const effect of this.impactEffects) {
      for (const particle of effect.particles) {
        this.scene.remove(particle.mesh);
        particle.mesh.geometry.dispose();
      }
      (effect.particles[0]?.mesh.material as THREE.Material | undefined)?.dispose();
    }
    this.impactEffects.length = 0;
    for (const bot of this.practiceBots) {
      if (bot.character) {
        bot.group.remove(bot.character.root);
        bot.character.dispose();
        bot.character = null;
      }
      this.scene.remove(bot.group);
      disposeObject3DResources(bot.group, disposedResources);
    }
    this.practiceBots.length = 0;
    this.clearWeaponViewmodel();

    this.characterAssets.dispose();
    disposeObject3DResources(this.scene, disposedResources);

    this.canvas.dataset.engineReady = "false";
    this.canvas.dataset.firing = "false";
    this.canvas.dataset.aiming = "false";
    this.performanceOverlay?.dispose(this.renderer);
    this.performanceOverlay = null;
    this.renderer?.dispose();
    this.audio.dispose();
    this.onPauseChange = undefined;
    this.onDamageDirection = undefined;
    this.onTrainingTelemetry = undefined;
    this.runtimeStatusHandler = null;
    this.gamepadStatusHandler = null;
    this.world?.free();
  }
}
