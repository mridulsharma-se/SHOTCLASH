import * as THREE from "three";
import { GameAudio } from "./GameAudio.js";
import RAPIER from "@dimforge/rapier3d-compat";
import { MOVEMENT, WEAPONS, type ArenaMapId, type WeaponId } from "../../../shared/gameConfig.js";
import { simulateMovementStep, type MovementInput, type PlayerMovementState } from "../../../shared/movement.js";
import { getArenaBlockers, isPlayerPositionBlocked, type ArenaAabb } from "../../../shared/arenaGeometry.js";
import { rayAabbIntersection } from "../../../shared/combat.js";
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
import { addIndustrialDressing, createIndustrialMaterials } from "./IndustrialDressing.js";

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
  onShoot?: (aim: { yaw: number; pitch: number }) => void;
  onReload?: () => void;
  onEquip?: (weaponId: WeaponId) => void;
}

export interface TrainingStats {
  score: number; hits: number; shots: number; accuracy: number;
  ammo: number; magazine: number; weaponId: WeaponId;
  reloading: boolean; lastShotHit: boolean;
  health: number; botKills: number; deaths: number; botsAlive: number;
}

interface PracticeTarget {
  group: THREE.Group; hitMesh: THREE.Mesh; baseX: number;
  amplitude: number; speed: number; phase: number;
  active: boolean; respawnAt: number;
}

interface PracticeBot {
  id: number; group: THREE.Group; hitMeshes: THREE.Mesh[];
  health: number; alive: boolean; respawnAt: number; nextShotAt: number;
  patrolIndex: number; strafeSign: number; walkPhase: number; coverUntil: number;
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
  snapshots: RemoteSnapshot[];
  lastServerTick: number;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  walkPhase: number;
  muzzleFlash: THREE.Mesh;
  muzzleFlashUntil: number;
}

function spawnsForPracticeBot(id: number): { x: number; z: number } {
  const spawns = [{ x: -25, z: -25 }, { x: 25, z: -25 }, { x: 25, z: 25 }];
  return spawns[id % spawns.length]!;
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly mapId: ArenaMapId;
  private readonly arenaBlockers: readonly ArenaAabb[];
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(76, 1, 0.08, 180);
  private readonly clock = new THREE.Clock();
  private readonly audio = new GameAudio();
  private renderer!: THREE.WebGLRenderer;
  private world!: RAPIER.World;
  private playerBody!: RAPIER.RigidBody;
  private weaponGroup!: THREE.Group;
  private muzzleFlash!: THREE.Mesh;
  private muzzleLight!: THREE.PointLight;
  private readonly keys = new Set<string>();
  private readonly remotes = new Map<string, RemotePlayer>();
  private readonly shellCasings: ShellCasing[] = [];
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
  private lastFootstepAt = 0;
  private firing = false;
  private aiming = false;
  private disposed = false;
  private handlers: NetworkHandlers = {};
  private animationFrame = 0;
  private trainingMode = false;
  private readonly practiceTargets: PracticeTarget[] = [];
  private readonly practiceBots: PracticeBot[] = [];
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
  private onPracticeUpdate?: (stats: TrainingStats) => void;
  private weaponRecoil = 0;
  private cameraRecoil = 0;
  private reloadAnimationStart = 0;
  private reloadAnimationDuration = 0;
  private reloadAnimationActive = false;

  constructor(canvas: HTMLCanvasElement, mapId: ArenaMapId = "industrial") {
    this.canvas = canvas;
    this.mapId = mapId;
    this.arenaBlockers = getArenaBlockers(mapId);
  }

  async start(): Promise<void> {
    await RAPIER.init();
    if (this.disposed) return;

    this.world = new RAPIER.World({ x: 0, y: -19.5, z: 0 });
    this.buildArena();
    this.buildPhysics();
    this.buildWeapon();
    this.setupRenderer();
    this.bindEvents();
    this.animate();
  }

  setNetworkHandlers(handlers: NetworkHandlers): void {
    this.handlers = handlers;
    this.networked = typeof handlers.onInput === "function";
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
    this.practiceHealth = 100;
    this.practiceBotKills = 0;
    this.practiceDeaths = 0;
    this.practicePlayerRespawnAt = 0;
    if (this.botMode) {
      this.buildPracticeBots();
    } else {
      // Offline target practice uses a dedicated lane, independent of either live map's spawn layout.
      const spawn = TRAINING_RANGE_SPAWN;
      this.playerBody.setTranslation({ x: spawn.x, y: spawn.y, z: spawn.z }, true);
      this.playerBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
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
    this.reloadAnimationActive = true;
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

  upsertRemotePlayer(sessionId: string, snapshot: PlayerSnapshot): void {
    let remote = this.remotes.get(sessionId);
    if (!remote) {
      const group = new THREE.Group();
      const teamColor = snapshot.team === 0 ? 0xe58a45 : 0x4ba6d8;
      const armorMaterial = new THREE.MeshStandardMaterial({ color: teamColor, roughness: 0.66, metalness: 0.16 });
      const darkMaterial = new THREE.MeshStandardMaterial({ color: 0x17232b, roughness: 0.82, metalness: 0.18 });
      const steelMaterial = new THREE.MeshStandardMaterial({ color: 0x53656d, roughness: 0.38, metalness: 0.72 });
      const visorMaterial = new THREE.MeshStandardMaterial({ color: 0x9fe8f4, emissive: 0x174b5c, emissiveIntensity: 0.6, metalness: 0.62 });
      const accentMaterial = new THREE.MeshStandardMaterial({ color: 0xf07835, emissive: 0x6e2609, emissiveIntensity: 0.32, metalness: 0.38 });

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

      // Armoured torso, helmet, visor and backpack.
      addBox(group, [0.52, 0.7, 0.32], [0, 1.13, 0], armorMaterial);
      addBox(group, [0.43, 0.28, 0.055], [0, 1.23, -0.19], steelMaterial);
      addBox(group, [0.055, 0.22, 0.025], [0, 1.23, -0.226], accentMaterial);
      addBox(group, [0.5, 0.1, 0.34], [0, 0.76, 0], darkMaterial);
      addBox(group, [0.34, 0.42, 0.18], [0, 1.24, 0.22], darkMaterial);
      addSphere(group, 0.2, [0, 1.7, 0], armorMaterial);
      const helmet = addSphere(group, 0.225, [0, 1.82, 0.025], darkMaterial);
      helmet.scale.set(1.08, 0.72, 1.08);
      addBox(group, [0.36, 0.11, 0.065], [0, 1.72, -0.185], visorMaterial);
      addSphere(group, 0.16, [0, 2.12, 0], accentMaterial);

      const leftShoulder = addSphere(group, 0.17, [-0.34, 1.38, 0], armorMaterial);
      leftShoulder.scale.set(1.1, 0.82, 0.9);
      const rightShoulder = addSphere(group, 0.17, [0.34, 1.38, 0], armorMaterial);
      rightShoulder.scale.set(1.1, 0.82, 0.9);

      const leftArm = new THREE.Group();
      leftArm.position.set(-0.34, 1.34, 0);
      group.add(leftArm);
      const leftArmMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.085, 0.38, 4, 8), darkMaterial);
      leftArmMesh.position.y = -0.22;
      leftArmMesh.rotation.z = 0.08;
      leftArm.add(leftArmMesh);
      addSphere(leftArm, 0.09, [0, -0.44, -0.06], steelMaterial);

      const rightArm = new THREE.Group();
      rightArm.position.set(0.34, 1.34, 0);
      group.add(rightArm);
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
      const muzzleFlash = new THREE.Mesh(
        new THREE.SphereGeometry(0.095, 10, 8),
        new THREE.MeshBasicMaterial({ color: 0xffb36b, toneMapped: false })
      );
      muzzleFlash.position.set(0.015, -0.28, -0.84);
      muzzleFlash.visible = false;
      rightArm.add(muzzleFlash);

      const leftLeg = new THREE.Group();
      leftLeg.position.set(-0.14, 0.72, 0);
      group.add(leftLeg);
      const leftLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.48, 4, 8), darkMaterial);
      leftLegMesh.position.y = -0.24;
      leftLeg.add(leftLegMesh);
      addBox(leftLeg, [0.2, 0.13, 0.3], [0, -0.48, -0.045], steelMaterial);

      const rightLeg = new THREE.Group();
      rightLeg.position.set(0.14, 0.72, 0);
      group.add(rightLeg);
      const rightLegMesh = new THREE.Mesh(new THREE.CapsuleGeometry(0.105, 0.48, 4, 8), darkMaterial);
      rightLegMesh.position.y = -0.24;
      rightLeg.add(rightLegMesh);
      addBox(rightLeg, [0.2, 0.13, 0.3], [0, -0.48, -0.045], steelMaterial);

      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(0.065, 8, 8),
        new THREE.MeshBasicMaterial({ color: snapshot.team === 0 ? 0xffa35a : 0x55c7ff })
      );
      marker.position.set(0, 2.34, 0);
      group.add(marker);

      this.scene.add(group);
      remote = {
        group,
        target: new THREE.Vector3(snapshot.x, snapshot.y - MOVEMENT.groundY, snapshot.z),
        targetYaw: snapshot.yaw,
        snapshots: [],
        lastServerTick: -1,
        leftArm,
        rightArm,
        leftLeg,
        rightLeg,
        walkPhase: 0,
        muzzleFlash,
        muzzleFlashUntil: 0
      };
      group.position.copy(remote.target);
      this.remotes.set(sessionId, remote);
    }
    if (snapshot.serverTick <= remote.lastServerTick) return;
    remote.target.set(snapshot.x, snapshot.y - MOVEMENT.groundY, snapshot.z);
    remote.targetYaw = snapshot.yaw;
    remote.snapshots.push({
      x: snapshot.x, y: snapshot.y, z: snapshot.z, yaw: snapshot.yaw,
      serverTick: snapshot.serverTick, receivedAt: performance.now()
    });
    if (remote.snapshots.length > 12) remote.snapshots.shift();
    remote.lastServerTick = snapshot.serverTick;
  }

  removeRemotePlayer(sessionId: string): void {
    const remote = this.remotes.get(sessionId);
    if (!remote) return;
    this.scene.remove(remote.group);
    remote.group.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material.dispose();
      }
    });
    this.remotes.delete(sessionId);
  }

  setSensitivity(value: number): void {
    this.sensitivity = THREE.MathUtils.clamp(value, 0.0005, 0.01);
  }

  setAudioVolume(value: number): void {
    this.audio.setVolume(value);
  }

  private setupRenderer(): void {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      powerPreference: "high-performance"
    });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.resize();
  }

  private buildArena(): void {
    this.scene.background = new THREE.Color(0x0b1118);
    this.scene.fog = new THREE.Fog(0x0b1118, 38, 92);

    const hemisphere = new THREE.HemisphereLight(0xaac8db, 0x20252a, 2.0);
    this.scene.add(hemisphere);

    const keyLight = new THREE.DirectionalLight(0xffe0bd, 3.2);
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
    const shellMaterial = new THREE.MeshStandardMaterial({ color: 0xd7a34e, metalness: 0.82, roughness: 0.26 });
    const dimensions: Record<WeaponId, { radius: number; length: number }> = {
      assaultRifle: { radius: 0.018, length: 0.095 },
      sniper: { radius: 0.022, length: 0.14 },
      shotgun: { radius: 0.03, length: 0.11 },
      smg: { radius: 0.015, length: 0.075 },
      pistol: { radius: 0.016, length: 0.08 }
    };
    const size = dimensions[this.weaponId];
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(size.radius, size.radius, size.length, 10), shellMaterial);
    this.camera.updateMatrixWorld();
    const localPosition = new THREE.Vector3(0.22, -0.15, -0.62);
    this.camera.localToWorld(localPosition);
    mesh.position.copy(localPosition);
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
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.95 });
    const particles: ImpactParticle[] = [];
    for (let index = 0; index < 5; index += 1) {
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
        casing.mesh.geometry.dispose();
        (casing.mesh.material as THREE.Material).dispose();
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
        respawnAt: 0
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
      }
      if (target.active) target.group.position.x = getTrainingTargetX(target, now);
    }
  }

  private emitPracticeStats(lastShotHit = false): void {
    const weapon = WEAPONS[this.weaponId];
    this.onPracticeUpdate?.({ score: this.practiceScore, hits: this.practiceHits, shots: this.practiceShots,
      accuracy: calculateTrainingAccuracy(this.practiceHits, this.practiceShots),
      ammo: this.practiceAmmo, magazine: weapon.magazine, weaponId: this.weaponId,
      reloading: this.practiceReloading, lastShotHit, health: this.practiceHealth,
      botKills: this.practiceBotKills, deaths: this.practiceDeaths,
      botsAlive: this.practiceBots.filter((bot) => bot.alive).length });
  }

  private buildPracticeBots(): void {
    if (this.practiceBots.length > 0) return;
    const armor = new THREE.MeshStandardMaterial({ color: 0x9c5937, roughness: 0.68, metalness: 0.22 });
    const dark = new THREE.MeshStandardMaterial({ color: 0x17232b, roughness: 0.82, metalness: 0.16 });
    const steel = new THREE.MeshStandardMaterial({ color: 0x68777d, roughness: 0.38, metalness: 0.7 });
    const visor = new THREE.MeshStandardMaterial({ color: 0xffb47b, emissive: 0x7a2c0b, emissiveIntensity: 0.55, metalness: 0.5 });
    const spawns = [{ x: -25, z: -25 }, { x: 25, z: -25 }, { x: 25, z: 25 }];
    spawns.forEach((spawn, id) => {
      const group = new THREE.Group();
      const body = new THREE.Mesh(new THREE.BoxGeometry(0.56, 0.72, 0.34), armor);
      body.position.y = 1.16;
      body.castShadow = true;
      body.userData.practiceBotId = id;
      group.add(body);
      const chest = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.04), steel);
      chest.position.set(0, 1.18, -0.19);
      group.add(chest);
      const head = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 12), dark);
      head.position.y = 1.72;
      head.userData.practiceBotId = id;
      group.add(head);
      const face = new THREE.Mesh(new THREE.BoxGeometry(0.3, 0.09, 0.045), visor);
      face.position.set(0, 1.73, -0.2);
      group.add(face);
      const backpack = new THREE.Mesh(new THREE.BoxGeometry(0.34, 0.45, 0.18), dark);
      backpack.position.set(0, 1.22, 0.23);
      group.add(backpack);
      const leftArm = new THREE.Mesh(new THREE.CapsuleGeometry(0.09, 0.42, 4, 8), dark);
      leftArm.position.set(-0.39, 1.12, -0.02);
      leftArm.rotation.z = 0.12;
      group.add(leftArm);
      const rightArm = leftArm.clone();
      rightArm.position.x = 0.39;
      rightArm.rotation.z = -0.12;
      group.add(rightArm);
      const leftLeg = new THREE.Mesh(new THREE.CapsuleGeometry(0.11, 0.48, 4, 8), dark);
      leftLeg.position.set(-0.15, 0.43, 0);
      group.add(leftLeg);
      const rightLeg = leftLeg.clone();
      rightLeg.position.x = 0.15;
      group.add(rightLeg);
      const weapon = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.1, 0.62), steel);
      weapon.position.set(0.08, 1.08, -0.45);
      group.add(weapon);
      const muzzle = new THREE.Mesh(new THREE.SphereGeometry(0.055, 8, 8), visor);
      muzzle.position.set(0.08, 1.08, -0.78);
      group.add(muzzle);
      group.position.set(spawn.x, 0, spawn.z);
      this.scene.add(group);
      this.practiceBots.push({
        id, group, hitMeshes: [body, head], health: 100, alive: true,
        respawnAt: 0, nextShotAt: performance.now() + 900 + id * 350,
        patrolIndex: (id * 2) % this.practicePatrolPoints.length,
        strafeSign: id % 2 === 0 ? 1 : -1, walkPhase: 0, coverUntil: 0
      });
    });
  }

  private botHasLineOfSight(from: THREE.Vector3, to: THREE.Vector3): boolean {
    const delta = to.clone().sub(from);
    const distance = delta.length();
    if (distance <= 0.1) return true;
    delta.normalize();
    const origin = { x: from.x, y: 1.35, z: from.z };
    for (const blocker of this.arenaBlockers) {
      const hit = rayAabbIntersection(origin, { x: delta.x, y: 0, z: delta.z }, blocker, distance - 0.8);
      if (hit !== null) return false;
    }
    return true;
  }

  private botMoveToward(bot: PracticeBot, target: THREE.Vector3, delta: number): void {
    const current = bot.group.position;
    const desired = target.clone().sub(current);
    desired.y = 0;
    if (desired.lengthSq() < 0.2) return;
    desired.normalize();
    const step = Math.min(3.25 * delta, 0.18);
    const choices = [0, Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2, Math.PI * 0.75, -Math.PI * 0.75, Math.PI];
    let best: THREE.Vector3 | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const angle of choices) {
      const direction = desired.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), angle);
      const candidate = current.clone().addScaledVector(direction, step);
      if (isPlayerPositionBlocked({ x: candidate.x, y: 0.92, z: candidate.z }, this.arenaBlockers)) continue;
      const score = -candidate.distanceTo(target) + direction.dot(desired) * 0.3;
      if (score > bestScore) { bestScore = score; best = candidate; }
    }
    if (best) {
      current.x = best.x;
      current.z = best.z;
      bot.walkPhase += delta * 10;
    }
  }

  private findBotCover(bot: PracticeBot, player: THREE.Vector3): THREE.Vector3 | null {
    let best: THREE.Vector3 | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const blocker of this.arenaBlockers.slice(4)) {
      const candidates = [
        [blocker.min.x - 1.15, (blocker.min.z + blocker.max.z) / 2],
        [blocker.max.x + 1.15, (blocker.min.z + blocker.max.z) / 2],
        [(blocker.min.x + blocker.max.x) / 2, blocker.min.z - 1.15],
        [(blocker.min.x + blocker.max.x) / 2, blocker.max.z + 1.15]
      ];
      for (const [x, z] of candidates) {
        if (x === undefined || z === undefined || isPlayerPositionBlocked({ x, y: 0.92, z })) continue;
        const candidate = new THREE.Vector3(x, 0, z);
        const distanceToPlayer = candidate.distanceTo(player);
        if (distanceToPlayer < 5 || distanceToPlayer > 15 || this.botHasLineOfSight(player, candidate)) continue;
        const distanceToBot = candidate.distanceTo(bot.group.position);
        if (distanceToBot < bestDistance) { bestDistance = distanceToBot; best = candidate; }
      }
    }
    return best;
  }

  private updatePracticeBots(delta: number, now: number): void {
    const playerPosition = this.playerBody.translation();
    const player = new THREE.Vector3(playerPosition.x, 0, playerPosition.z);
    if (this.practiceHealth <= 0 && this.practicePlayerRespawnAt > 0 && now >= this.practicePlayerRespawnAt) {
      this.setLocalPosition({ x: 0, y: MOVEMENT.groundY, z: 18, yaw: this.yaw });
      this.practiceHealth = 100;
      this.practicePlayerRespawnAt = 0;
      this.emitPracticeStats();
    }
    for (const bot of this.practiceBots) {
      if (!bot.alive) {
        if (now >= bot.respawnAt) {
          const spawn = spawnsForPracticeBot(bot.id);
          bot.group.position.set(spawn.x, 0, spawn.z);
          bot.health = 100;
          bot.alive = true;
          bot.group.visible = true;
          bot.nextShotAt = now + 900;
        }
        continue;
      }
      const botPosition = bot.group.position;
      const distance = botPosition.distanceTo(player);
      const seesPlayer = distance < 28 && this.botHasLineOfSight(botPosition, player);
      let destination: THREE.Vector3 | null = null;

      if (bot.health <= 45 && now >= bot.coverUntil) {
        const cover = this.findBotCover(bot, player);
        if (cover) { destination = cover; bot.coverUntil = now + 2200; }
      }
      if (!destination && seesPlayer) {
        if (distance > 13) destination = player;
        else if (distance < 7) destination = botPosition.clone().add(player.clone().sub(botPosition).normalize().multiplyScalar(-4));
        else {
          const radial = player.clone().sub(botPosition).normalize();
          destination = botPosition.clone().add(new THREE.Vector3(-radial.z, 0, radial.x).multiplyScalar(bot.strafeSign * 5));
        }
      }
      if (!destination) {
        const patrol = this.practicePatrolPoints[bot.patrolIndex]!;
        if (botPosition.distanceTo(patrol) < 2.2) bot.patrolIndex = (bot.patrolIndex + 1) % this.practicePatrolPoints.length;
        destination = this.practicePatrolPoints[bot.patrolIndex]!;
      }
      this.botMoveToward(bot, destination, delta);
      const aimDirection = player.clone().sub(botPosition);
      bot.group.rotation.y = Math.atan2(-aimDirection.x, -aimDirection.z);
      const moving = botPosition.distanceTo(destination) > 0.7;
      bot.group.position.y = moving ? Math.abs(Math.sin(bot.walkPhase * 2)) * 0.025 : 0;

      if (seesPlayer && distance < 25 && now >= bot.nextShotAt && this.practiceHealth > 0) {
        bot.nextShotAt = now + 820 + Math.random() * 420;
        this.practiceHealth = Math.max(0, this.practiceHealth - (8 + Math.floor(Math.random() * 5)));
        if (this.practiceHealth === 0 && this.practicePlayerRespawnAt === 0) {
          this.practiceDeaths += 1;
          this.practicePlayerRespawnAt = now + 1700;
        }
        this.emitPracticeStats();
      }
    }
  }

  private handlePracticeShot(): void {
    const weapon = WEAPONS[this.weaponId];
    if (this.practiceReloading || this.practiceAmmo <= 0) return;
    this.practiceAmmo -= 1; this.practiceShots += 1;
    const now = performance.now();
    const hitTargets = new Set<number>();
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
      if (typeof targetIndex === "number") hitTargets.add(targetIndex);
      if (typeof botIndex === "number") botDamage.set(botIndex, (botDamage.get(botIndex) ?? 0) + weapon.damage);
    }
    for (const targetIndex of hitTargets) {
      const target = this.practiceTargets[targetIndex];
      if (!target?.active) continue;
      target.active = false; target.group.visible = false; target.respawnAt = now + 1100;
      this.practiceScore += 100;
    }
    for (const [botIndex, damage] of botDamage) {
      const bot = this.practiceBots[botIndex];
      if (!bot?.alive) continue;
      bot.health = Math.max(0, bot.health - damage);
      this.practiceScore += 25;
      if (bot.health === 0) {
        bot.alive = false;
        bot.group.visible = false;
        bot.respawnAt = now + 3200;
        this.practiceBotKills += 1;
        this.practiceScore += 225;
      }
    }
    const didHit = hitTargets.size > 0 || botDamage.size > 0;
    if (didHit) this.practiceHits += 1;
    this.emitPracticeStats(didHit);
  }

  private reloadPracticeWeapon(): void {
    const weapon = WEAPONS[this.weaponId];
    if (this.practiceReloading || this.practiceAmmo >= weapon.magazine) return;
    this.practiceReloading = true; this.playReloadAnimation(weapon.reloadMs); this.emitPracticeStats();
    if (this.practiceReloadTimer !== null) window.clearTimeout(this.practiceReloadTimer);
    this.practiceReloadTimer = window.setTimeout(() => {
      this.practiceAmmo = weapon.magazine;
      this.practiceAmmoByWeapon.set(this.weaponId, this.practiceAmmo);
      this.practiceReloading = false; this.practiceReloadTimer = null; this.emitPracticeStats();
    }, weapon.reloadMs);
  }

  private equipPracticeWeapon(weaponId: WeaponId): void {
    if (this.weaponId === weaponId || this.practiceReloading) return;
    this.practiceAmmoByWeapon.set(this.weaponId, this.practiceAmmo);
    this.buildWeapon(weaponId);
    this.practiceAmmo = this.practiceAmmoByWeapon.get(weaponId) ?? WEAPONS[weaponId].magazine;
    this.emitPracticeStats();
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

  private buildWeapon(weaponId: WeaponId = this.weaponId): void {
    if (this.weaponGroup) {
      this.camera.remove(this.weaponGroup);
      this.weaponGroup.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const material = object.material;
          if (Array.isArray(material)) material.forEach((item) => item.dispose());
          else material.dispose();
        }
      });
    }

    this.weaponId = weaponId;
    this.weaponGroup = new THREE.Group();
    const receiverMat = new THREE.MeshStandardMaterial({ color: 0x202a30, metalness: 0.76, roughness: 0.3 });
    const steelMat = new THREE.MeshStandardMaterial({ color: 0x68777d, metalness: 0.82, roughness: 0.25 });
    const gripMat = new THREE.MeshStandardMaterial({ color: 0x11191e, metalness: 0.18, roughness: 0.84 });
    const accentMat = new THREE.MeshStandardMaterial({ color: 0xf07835, emissive: 0x6e2609, emissiveIntensity: 0.35, metalness: 0.38, roughness: 0.4 });
    const sleeveMat = new THREE.MeshStandardMaterial({ color: 0x344a55, metalness: 0.12, roughness: 0.88 });

    const addBox = (size: [number, number, number], position: [number, number, number], material: THREE.Material, rotation: [number, number, number] = [0, 0, 0]): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
      mesh.position.set(...position);
      mesh.rotation.set(...rotation);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.weaponGroup.add(mesh);
      return mesh;
    };
    const addBarrel = (x: number, y: number, z: number, length: number, radius: number): THREE.Mesh => {
      const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.92, radius, length, 12), steelMat);
      mesh.rotation.x = Math.PI / 2;
      mesh.position.set(x, y, z);
      mesh.castShadow = true;
      this.weaponGroup.add(mesh);
      return mesh;
    };
    const addGrip = (x = 0, z = -0.2): void => {
      addBox([0.12, 0.25, 0.14], [x, -0.17, z], gripMat, [-0.18, 0, 0]);
      addBox([0.105, 0.18, 0.12], [x, -0.31, z - 0.015], steelMat, [-0.12, 0, 0]);
    };

    let muzzleZ = -1.15;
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
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.065, 0.065, 0.42, 16), steelMat);
      scope.rotation.x = Math.PI / 2; scope.position.set(0, 0.2, -0.62); this.weaponGroup.add(scope);
      addBox([0.2, 0.06, 0.12], [0, 0.14, -0.62], receiverMat);
      addBox([0.1, 0.07, 0.08], [0, 0.25, -0.62], accentMat);
      addBox([0.045, 0.3, 0.055], [0, -0.22, -0.95], steelMat);
      muzzleZ = -1.92;
    } else if (weaponId === "shotgun") {
      addBox([0.25, 0.2, 0.58], [0, 0, -0.34], receiverMat);
      addBox([0.28, 0.15, 0.31], [0, -0.005, -0.7], steelMat);
      addBarrel(-0.065, 0.025, -0.96, 0.72, 0.046);
      addBarrel(0.065, 0.025, -0.96, 0.72, 0.046);
      addBox([0.18, 0.15, 0.36], [0, -0.015, 0.14], receiverMat);
      addBox([0.15, 0.2, 0.2], [0, -0.15, -0.34], steelMat);
      addGrip();
      addBox([0.045, 0.045, 0.58], [0, -0.12, -0.82], gripMat);
      addBox([0.1, 0.06, 0.13], [0, 0.14, -0.34], accentMat);
      muzzleZ = -1.34;
    } else if (weaponId === "smg") {
      addBox([0.19, 0.15, 0.48], [0, 0, -0.28], receiverMat);
      addBox([0.15, 0.12, 0.27], [0, -0.005, -0.55], steelMat);
      addBarrel(0, 0.015, -0.72, 0.38, 0.03);
      addBox([0.15, 0.12, 0.18], [0, -0.01, 0.035], receiverMat);
      addBox([0.11, 0.25, 0.14], [0.045, -0.18, -0.31], steelMat, [-0.12, 0, -0.05]);
      addGrip();
      addBox([0.12, 0.045, 0.16], [0, 0.115, -0.32], receiverMat);
      addBox([0.045, 0.07, 0.08], [0, 0.17, -0.32], accentMat);
      muzzleZ = -0.96;
    } else {
      addBox([0.17, 0.13, 0.44], [0, 0.025, -0.31], receiverMat);
      addBox([0.15, 0.055, 0.32], [0, 0.105, -0.34], steelMat);
      addBarrel(0, 0.035, -0.62, 0.34, 0.027);
      addGrip(0, -0.2);
      addBox([0.09, 0.17, 0.1], [0, -0.31, -0.23], steelMat);
      addBox([0.045, 0.025, 0.055], [0, 0.16, -0.47], accentMat);
      muzzleZ = -0.82;
    }

    // A compact stylized support hand and sleeve give the viewmodel depth without obscuring its silhouette.
    const supportSleeve = new THREE.Mesh(new THREE.CapsuleGeometry(0.075, 0.32, 4, 8), sleeveMat);
    supportSleeve.position.set(-0.12, -0.3, -0.32);
    supportSleeve.rotation.set(Math.PI / 2.6, 0, 0.2);
    this.weaponGroup.add(supportSleeve);
    const supportHand = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.09, 0.16), gripMat);
    supportHand.position.set(-0.08, -0.19, -0.55);
    this.weaponGroup.add(supportHand);

    this.muzzleFlash = new THREE.Mesh(new THREE.SphereGeometry(0.075, 8, 8), new THREE.MeshBasicMaterial({ color: 0xffc06a }));
    this.muzzleFlash.position.set(0, 0.015, muzzleZ);
    this.muzzleFlash.visible = false;
    this.weaponGroup.add(this.muzzleFlash);
    this.muzzleLight = new THREE.PointLight(0xff8b3d, 0, 3, 2);
    this.muzzleLight.position.copy(this.muzzleFlash.position);
    this.weaponGroup.add(this.muzzleLight);

    this.weaponGroup.position.set(0.34, -0.29, -0.56);
    this.camera.add(this.weaponGroup);
    this.scene.add(this.camera);
  }

  private bindEvents(): void {
    this.canvas.addEventListener("click", this.handleCanvasClick);
    this.canvas.addEventListener("mousedown", this.handleMouseDown);
    this.canvas.addEventListener("mouseup", this.handleMouseUp);
    this.canvas.addEventListener("contextmenu", this.handleContextMenu);
    document.addEventListener("pointerlockchange", this.handlePointerLockChange);
    window.addEventListener("mousemove", this.handleMouseMove);
    window.addEventListener("keydown", this.handleKeyDown);
    window.addEventListener("keyup", this.handleKeyUp);
    window.addEventListener("resize", this.handleResize);
  }

  private handleCanvasClick = (): void => {
    if (document.pointerLockElement !== this.canvas) {
      this.canvas.requestPointerLock();
    }
  };

  private handleMouseDown = (event: MouseEvent): void => {
    if (document.pointerLockElement !== this.canvas) return;
    if (event.button === 0) {
      this.firing = true;
      this.fireWeapon();
    }
    if (event.button === 2) this.aiming = true;
  };

  private handleMouseUp = (event: MouseEvent): void => {
    if (event.button === 0) this.firing = false;
    if (event.button === 2) this.aiming = false;
  };

  private fireWeapon(): void {
    const now = performance.now();
    const weapon = WEAPONS[this.weaponId];
    if (now - this.lastLocalShotAt < weapon.fireIntervalMs) return;
    if (this.trainingMode && (this.practiceReloading || this.practiceAmmo <= 0)) return;
    this.lastLocalShotAt = now;
    this.audio.playShot(this.weaponId);
    this.spawnShellCasing(now);
    if (this.trainingMode) this.handlePracticeShot();
    else this.handlers.onShoot?.({ yaw: this.yaw, pitch: this.pitch });
    const recoilByWeapon: Record<WeaponId, number> = { assaultRifle: 0.055, sniper: 0.13, shotgun: 0.11, smg: 0.035, pistol: 0.075 };
    const recoil = recoilByWeapon[this.weaponId];
    this.weaponRecoil = Math.min(0.18, this.weaponRecoil + recoil);
    this.cameraRecoil = Math.min(0.12, this.cameraRecoil + recoil * 0.3);
    this.shootFlashUntil = now + 58;
  }

  private handlePointerLockChange = (): void => {
    if (document.pointerLockElement !== this.canvas) {
      this.firing = false;
      this.aiming = false;
    }
  };

  private handleContextMenu = (event: MouseEvent): void => {
    event.preventDefault();
  };

  private handleMouseMove = (event: MouseEvent): void => {
    if (document.pointerLockElement !== this.canvas) return;
    const aimScale = this.aiming ? 0.72 : 1;
    this.yaw -= event.movementX * this.sensitivity * aimScale;
    this.pitch -= event.movementY * this.sensitivity * aimScale;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.38, 1.38);
  };

  private handleKeyDown = (event: KeyboardEvent): void => {
    this.keys.add(event.code);
    if (event.code === "Space") event.preventDefault();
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
    if (!this.renderer) return;
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private updateMovement(delta: number): void {
    const locked = this.botMode && this.practiceHealth <= 0;
    const input: MovementInput = {
      sequence: ++this.nextInputSequence,
      forward: locked ? 0 : (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0),
      strafe: locked ? 0 : (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0),
      jump: !locked && this.keys.has("Space"),
      sprint: !locked && (this.keys.has("ShiftLeft") || this.keys.has("ShiftRight")),
      yaw: this.yaw
    };
    if (this.networked) {
      this.inputHistory.push(input);
      if (this.inputHistory.length > MOVEMENT.maxInputHistory) this.inputHistory.shift();
      this.handlers.onInput?.(input);
    }
    this.movementState = simulateMovementStep(
      this.movementState, input, this.arenaBlockers, delta
    );
    this.playerBody.setTranslation({
      x: this.movementState.x, y: this.movementState.y, z: this.movementState.z
    }, true);
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.animationFrame = requestAnimationFrame(this.animate);

    const delta = Math.min(this.clock.getDelta(), 0.1);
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
    const aimFov = this.weaponId === "sniper" ? 38 : 58;
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this.aiming ? aimFov : 76, 1 - Math.exp(-13 * delta));
    this.camera.updateProjectionMatrix();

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
    const adsBlend = this.aiming ? 1 : 0;
    const weaponX = THREE.MathUtils.lerp(0.34, 0.045, adsBlend);
    const weaponY = THREE.MathUtils.lerp(-0.29, -0.235, adsBlend);
    const weaponZ = THREE.MathUtils.lerp(-0.56, -0.49, adsBlend);
    this.weaponGroup.position.x = THREE.MathUtils.lerp(this.weaponGroup.position.x, weaponX, 1 - Math.exp(-16 * delta));
    this.weaponGroup.position.y = weaponY + bob - reloadSwing * 0.16;
    this.weaponGroup.position.z = weaponZ + this.weaponRecoil * 0.75 + reloadSwing * 0.1;
    this.weaponGroup.rotation.x = this.weaponRecoil * 0.72 - reloadSwing * 0.58;
    this.weaponRecoil = THREE.MathUtils.lerp(this.weaponRecoil, 0, 1 - Math.exp(-15 * delta));
    this.cameraRecoil = THREE.MathUtils.lerp(this.cameraRecoil, 0, 1 - Math.exp(-8 * delta));

    const activeWeapon = WEAPONS[this.weaponId];
    if (this.firing && activeWeapon.automatic && now - this.lastLocalShotAt >= activeWeapon.fireIntervalMs) {
      this.fireWeapon();
    }

    const flashActive = now < this.shootFlashUntil;
    this.muzzleFlash.visible = flashActive;
    this.muzzleLight.intensity = flashActive ? 3.8 : 0;

    for (const remote of this.remotes.values()) {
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
      const movingRemote = remote.group.position.distanceTo(remote.target) > 0.035;
      remote.muzzleFlash.visible = now < remote.muzzleFlashUntil;
      if (movingRemote) remote.walkPhase += delta * 10.5;
      const stride = movingRemote ? Math.sin(remote.walkPhase) * 0.42 : 0;
      remote.leftLeg.rotation.x = THREE.MathUtils.lerp(remote.leftLeg.rotation.x, stride, 1 - Math.exp(-14 * delta));
      remote.rightLeg.rotation.x = THREE.MathUtils.lerp(remote.rightLeg.rotation.x, -stride, 1 - Math.exp(-14 * delta));
      remote.leftArm.rotation.x = THREE.MathUtils.lerp(remote.leftArm.rotation.x, -stride * 0.55, 1 - Math.exp(-14 * delta));
      remote.rightArm.rotation.x = THREE.MathUtils.lerp(remote.rightArm.rotation.x, stride * 0.55, 1 - Math.exp(-14 * delta));
      remote.group.position.y = baseY + (movingRemote ? Math.abs(Math.sin(remote.walkPhase * 2)) * 0.025 : 0);
    }
    if (this.trainingMode) {
      if (this.botMode) this.updatePracticeBots(delta, now);
      else this.updatePracticeTargets(now);
    }
    this.updateVisualEffects(delta, now);

    this.renderer.render(this.scene, this.camera);
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    cancelAnimationFrame(this.animationFrame);
    if (this.practiceReloadTimer !== null) window.clearTimeout(this.practiceReloadTimer);
    document.exitPointerLock?.();
    this.canvas.removeEventListener("click", this.handleCanvasClick);
    this.canvas.removeEventListener("mousedown", this.handleMouseDown);
    this.canvas.removeEventListener("mouseup", this.handleMouseUp);
    this.canvas.removeEventListener("contextmenu", this.handleContextMenu);
    document.removeEventListener("pointerlockchange", this.handlePointerLockChange);
    window.removeEventListener("mousemove", this.handleMouseMove);
    window.removeEventListener("keydown", this.handleKeyDown);
    window.removeEventListener("keyup", this.handleKeyUp);
    window.removeEventListener("resize", this.handleResize);

    for (const id of Array.from(this.remotes.keys())) this.removeRemotePlayer(id);
    for (const casing of this.shellCasings) {
      this.scene.remove(casing.mesh);
      casing.mesh.geometry.dispose();
      (casing.mesh.material as THREE.Material).dispose();
    }
    this.shellCasings.length = 0;
    for (const effect of this.impactEffects) {
      for (const particle of effect.particles) {
        this.scene.remove(particle.mesh);
        particle.mesh.geometry.dispose();
      }
      (effect.particles[0]?.mesh.material as THREE.Material | undefined)?.dispose();
    }
    this.impactEffects.length = 0;
    for (const bot of this.practiceBots) {
      this.scene.remove(bot.group);
      bot.group.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const material = object.material;
          if (Array.isArray(material)) material.forEach((item) => item.dispose());
          else material.dispose();
        }
      });
    }
    this.practiceBots.length = 0;

    const disposedGeometries = new Set<THREE.BufferGeometry>();
    const disposedMaterials = new Set<THREE.Material>();
    const disposedTextures = new Set<THREE.Texture>();
    this.scene.traverse((object) => {
      const renderable = object as THREE.Object3D & {
        geometry?: THREE.BufferGeometry;
        material?: THREE.Material | THREE.Material[];
      };
      const geometry = renderable.geometry;
      if (geometry && !disposedGeometries.has(geometry)) {
        disposedGeometries.add(geometry);
        geometry.dispose();
      }

      const materials = renderable.material
        ? Array.isArray(renderable.material) ? renderable.material : [renderable.material]
        : [];
      for (const material of materials) {
        if (disposedMaterials.has(material)) continue;
        disposedMaterials.add(material);
        for (const value of Object.values(material)) {
          if (value instanceof THREE.Texture && !disposedTextures.has(value)) {
            disposedTextures.add(value);
            value.dispose();
          }
        }
        material.dispose();
      }
    });

    this.renderer?.dispose();
    this.audio.dispose();
    this.world?.free();
  }
}
