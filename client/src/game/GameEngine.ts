import * as THREE from "three";
import { GameAudio } from "./GameAudio.js";
import RAPIER from "@dimforge/rapier3d-compat";
import { WEAPONS, type WeaponId } from "../../../shared/gameConfig.js";

export interface PlayerSnapshot {
  name: string;
  x: number;
  y: number;
  z: number;
  yaw: number;
  team: number;
}

export interface NetworkHandlers {
  onMove?: (position: { x: number; y: number; z: number; yaw: number }) => void;
  onShoot?: (aim: { yaw: number; pitch: number }) => void;
  onReload?: () => void;
  onEquip?: (weaponId: WeaponId) => void;
}

export interface TrainingStats {
  score: number; hits: number; shots: number; accuracy: number;
  ammo: number; magazine: number; weaponId: WeaponId;
  reloading: boolean; lastShotHit: boolean;
}

interface PracticeTarget {
  group: THREE.Group; hitMesh: THREE.Mesh; baseX: number;
  amplitude: number; speed: number; phase: number;
  active: boolean; respawnAt: number;
}

interface RemotePlayer {
  group: THREE.Group;
  target: THREE.Vector3;
  targetYaw: number;
  leftArm: THREE.Group;
  rightArm: THREE.Group;
  leftLeg: THREE.Group;
  rightLeg: THREE.Group;
  walkPhase: number;
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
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
  private readonly moveDirection = new THREE.Vector3();
  private readonly forward = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private yaw = 0;
  private pitch = 0;
  private sensitivity = 0.0021;
  private weaponId: WeaponId = "assaultRifle";
  private lastNetworkAt = 0;
  private accumulator = 0;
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

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas;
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
  }

  setTrainingMode(enabled: boolean, onUpdate?: (stats: TrainingStats) => void): void {
    this.trainingMode = enabled;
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
    this.buildPracticeTargets();
    this.emitPracticeStats();
  }

  reconcileLocalPosition(position: { x: number; y: number; z: number; yaw?: number }): void {
    if (!this.playerBody) return;
    const current = this.playerBody.translation();
    const error = Math.hypot(position.x - current.x, position.y - current.y, position.z - current.z);
    if (error < 0.12) return;
    this.playerBody.setTranslation({ x: position.x, y: position.y, z: position.z }, true);
    const velocity = this.playerBody.linvel();
    this.playerBody.setLinvel({ x: 0, y: velocity.y, z: 0 }, true);
    if (typeof position.yaw === "number") this.yaw = position.yaw;
  }

  setLocalPosition(position: { x: number; y: number; z: number; yaw?: number }): void {
    if (!this.playerBody) return;
    this.playerBody.setTranslation({ x: position.x, y: position.y, z: position.z }, true);
    this.playerBody.setLinvel({ x: 0, y: 0, z: 0 }, true);
    if (typeof position.yaw === "number") this.yaw = position.yaw;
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
        target: new THREE.Vector3(snapshot.x, snapshot.y - 0.92, snapshot.z),
        targetYaw: snapshot.yaw,
        leftArm,
        rightArm,
        leftLeg,
        rightLeg,
        walkPhase: 0
      };
      this.remotes.set(sessionId, remote);
    }
    remote.target.set(snapshot.x, snapshot.y - 0.92, snapshot.z);
    remote.targetYaw = snapshot.yaw;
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

    const floorMaterial = new THREE.MeshStandardMaterial({
      color: 0x252e35,
      roughness: 0.94,
      metalness: 0.08
    });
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

    const concrete = new THREE.MeshStandardMaterial({ color: 0x3a464d, roughness: 0.82, metalness: 0.16 });
    const darkConcrete = new THREE.MeshStandardMaterial({ color: 0x202a31, roughness: 0.88, metalness: 0.18 });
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
  }

  private buildPracticeTargets(): void {
    if (this.practiceTargets.length > 0) return;
    const frameMaterial = new THREE.MeshStandardMaterial({ color: 0x26343c, metalness: 0.72, roughness: 0.38 });
    const plateMaterial = new THREE.MeshStandardMaterial({ color: 0xd8e0df, metalness: 0.28, roughness: 0.52 });
    const ringMaterial = new THREE.MeshStandardMaterial({ color: 0xf07835, emissive: 0x7c2b08, emissiveIntensity: 0.45, metalness: 0.32, roughness: 0.42 });
    const centerMaterial = new THREE.MeshStandardMaterial({ color: 0x15232b, emissive: 0x102b35, emissiveIntensity: 0.55, metalness: 0.55, roughness: 0.3 });
    [-4, -2, 0, 2, 4].forEach((baseX, index) => {
      const group = new THREE.Group();
      group.position.set(baseX, 0, -5.5);
      const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 1.45, 0.1), frameMaterial);
      post.position.set(0, 0.72, 0.02); group.add(post);
      const plate = new THREE.Mesh(new THREE.CylinderGeometry(0.64, 0.64, 0.1, 32), plateMaterial);
      plate.rotation.x = Math.PI / 2; plate.position.set(0, 1.62, 0);
      plate.castShadow = true; plate.receiveShadow = true;
      plate.userData.practiceTargetIndex = index; group.add(plate);
      const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.48, 0.035, 8, 32), ringMaterial);
      outerRing.position.set(0, 1.62, 0.065); group.add(outerRing);
      const innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.23, 0.025, 8, 32), frameMaterial);
      innerRing.position.set(0, 1.62, 0.07); group.add(innerRing);
      const bullseye = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.018, 24), centerMaterial);
      bullseye.rotation.x = Math.PI / 2; bullseye.position.set(0, 1.62, 0.072); group.add(bullseye);
      const base = new THREE.Mesh(new THREE.BoxGeometry(0.9, 0.12, 0.34), frameMaterial);
      base.position.set(0, 0.08, 0.02); group.add(base);
      this.scene.add(group);
      this.practiceTargets.push({ group, hitMesh: plate, baseX,
        amplitude: index === 0 || index === 4 ? 0 : index % 2 === 0 ? 1.05 : 0.7, speed: 0.72 + index * 0.11,
        phase: index * 1.37, active: true, respawnAt: 0 });
    });
  }

  private updatePracticeTargets(now: number): void {
    for (const target of this.practiceTargets) {
      if (!target.active && now >= target.respawnAt) { target.active = true; target.group.visible = true; }
      if (target.active) target.group.position.x = target.baseX + Math.sin(now * 0.001 * target.speed + target.phase) * target.amplitude;
    }
  }

  private emitPracticeStats(lastShotHit = false): void {
    const weapon = WEAPONS[this.weaponId];
    this.onPracticeUpdate?.({ score: this.practiceScore, hits: this.practiceHits, shots: this.practiceShots,
      accuracy: this.practiceShots === 0 ? 0 : Math.round(this.practiceHits / this.practiceShots * 100),
      ammo: this.practiceAmmo, magazine: weapon.magazine, weaponId: this.weaponId,
      reloading: this.practiceReloading, lastShotHit });
  }

  private handlePracticeShot(): void {
    const weapon = WEAPONS[this.weaponId];
    if (this.practiceReloading || this.practiceAmmo <= 0) return;
    this.practiceAmmo -= 1; this.practiceShots += 1;
    const now = performance.now();
    const hitTargets = new Set<number>();
    const activeTargets = this.practiceTargets.filter((target) => target.active).map((target) => target.hitMesh);
    this.camera.updateMatrixWorld();
    for (let pellet = 0; pellet < weapon.pellets; pellet += 1) {
      this.practiceNdc.set((Math.random() - 0.5) * weapon.spread * 1.6, (Math.random() - 0.5) * weapon.spread * 1.6);
      this.practiceRaycaster.setFromCamera(this.practiceNdc, this.camera);
      this.practiceRaycaster.far = weapon.range;
      const hit = this.practiceRaycaster.intersectObjects(activeTargets, false)[0];
      const targetIndex = hit?.object.userData.practiceTargetIndex;
      if (typeof targetIndex === "number") hitTargets.add(targetIndex);
    }
    for (const targetIndex of hitTargets) {
      const target = this.practiceTargets[targetIndex];
      if (!target?.active) continue;
      target.active = false; target.group.visible = false; target.respawnAt = now + 1100;
      this.practiceScore += 100;
    }
    if (hitTargets.size > 0) this.practiceHits += 1;
    this.emitPracticeStats(hitTargets.size > 0);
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
      RAPIER.RigidBodyDesc.dynamic()
        .setTranslation(0, 0.98, 18)
        .setLinearDamping(0.35)
        .setAngularDamping(8)
        .lockRotations()
    );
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
    if (event.code === "Space") {
      event.preventDefault();
      const position = this.playerBody.translation();
      const velocity = this.playerBody.linvel();
      if (position.y < 1.08 && velocity.y < 1.2) {
        this.playerBody.applyImpulse({ x: 0, y: 6.6, z: 0 }, true);
      }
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
    if (!this.renderer) return;
    const width = Math.max(1, this.canvas.clientWidth);
    const height = Math.max(1, this.canvas.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height, false);
  }

  private updateMovement(delta: number): void {
    const forwardInput = (this.keys.has("KeyW") ? 1 : 0) - (this.keys.has("KeyS") ? 1 : 0);
    const sideInput = (this.keys.has("KeyD") ? 1 : 0) - (this.keys.has("KeyA") ? 1 : 0);

    this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw));
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    this.moveDirection.set(0, 0, 0);
    this.moveDirection.addScaledVector(this.forward, forwardInput);
    this.moveDirection.addScaledVector(this.right, sideInput);
    if (this.moveDirection.lengthSq() > 0) this.moveDirection.normalize();

    const sprinting = this.keys.has("ShiftLeft") || this.keys.has("ShiftRight");
    const speed = sprinting ? 9.1 : 6.3;
    const velocity = this.playerBody.linvel();
    const blend = 1 - Math.exp(-14 * delta);
    const targetX = this.moveDirection.x * speed;
    const targetZ = this.moveDirection.z * speed;

    this.playerBody.setLinvel({
      x: THREE.MathUtils.lerp(velocity.x, targetX, blend),
      y: velocity.y,
      z: THREE.MathUtils.lerp(velocity.z, targetZ, blend)
    }, true);
  }

  private animate = (): void => {
    if (this.disposed) return;
    this.animationFrame = requestAnimationFrame(this.animate);

    const delta = Math.min(this.clock.getDelta(), 0.05);
    this.accumulator += delta;
    while (this.accumulator >= 1 / 60) {
      this.world.step();
      this.accumulator -= 1 / 60;
    }

    this.updateMovement(delta);

    const position = this.playerBody.translation();
    const velocity = this.playerBody.linvel();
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
      const movingRemote = remote.group.position.distanceTo(remote.target) > 0.035;
      if (movingRemote) remote.walkPhase += delta * 10.5;
      const stride = movingRemote ? Math.sin(remote.walkPhase) * 0.42 : 0;
      remote.leftLeg.rotation.x = THREE.MathUtils.lerp(remote.leftLeg.rotation.x, stride, 1 - Math.exp(-14 * delta));
      remote.rightLeg.rotation.x = THREE.MathUtils.lerp(remote.rightLeg.rotation.x, -stride, 1 - Math.exp(-14 * delta));
      remote.leftArm.rotation.x = THREE.MathUtils.lerp(remote.leftArm.rotation.x, -stride * 0.55, 1 - Math.exp(-14 * delta));
      remote.rightArm.rotation.x = THREE.MathUtils.lerp(remote.rightArm.rotation.x, stride * 0.55, 1 - Math.exp(-14 * delta));
      remote.group.position.lerp(remote.target, 1 - Math.exp(-12 * delta));
      if (movingRemote) remote.group.position.y += Math.abs(Math.sin(remote.walkPhase * 2)) * 0.025;
      remote.group.rotation.y = THREE.MathUtils.lerp(remote.group.rotation.y, remote.targetYaw, 1 - Math.exp(-12 * delta));
    }
    if (this.trainingMode) this.updatePracticeTargets(now);

    if (now - this.lastNetworkAt >= 50) {
      this.lastNetworkAt = now;
      this.handlers.onMove?.({
        x: position.x,
        y: position.y,
        z: position.z,
        yaw: this.yaw
      });
    }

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

    this.scene.traverse((object) => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose();
        const material = object.material;
        if (Array.isArray(material)) material.forEach((item) => item.dispose());
        else material.dispose();
      }
    });

    this.renderer?.dispose();
    this.audio.dispose();
    this.world?.free();
  }
}
