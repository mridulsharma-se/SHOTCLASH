import * as THREE from "three";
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

interface RemotePlayer {
  group: THREE.Group;
  target: THREE.Vector3;
  targetYaw: number;
}

export class GameEngine {
  private readonly canvas: HTMLCanvasElement;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(76, 1, 0.08, 180);
  private readonly clock = new THREE.Clock();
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
  private firing = false;
  private aiming = false;
  private disposed = false;
  private handlers: NetworkHandlers = {};
  private animationFrame = 0;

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

  upsertRemotePlayer(sessionId: string, snapshot: PlayerSnapshot): void {
    let remote = this.remotes.get(sessionId);
    if (!remote) {
      const group = new THREE.Group();
      const bodyMaterial = new THREE.MeshStandardMaterial({
        color: snapshot.team === 0 ? 0xe58a45 : 0x4ba6d8,
        roughness: 0.72,
        metalness: 0.08
      });
      const body = new THREE.Mesh(new THREE.CapsuleGeometry(0.34, 0.95, 4, 8), bodyMaterial);
      body.castShadow = true;
      body.position.y = 0.88;
      group.add(body);

      const visor = new THREE.Mesh(
        new THREE.BoxGeometry(0.38, 0.12, 0.08),
        new THREE.MeshStandardMaterial({ color: 0x9fe8f4, emissive: 0x174b5c, metalness: 0.6 })
      );
      visor.position.set(0, 1.55, -0.22);
      group.add(visor);

      const marker = new THREE.Mesh(
        new THREE.SphereGeometry(0.07, 8, 8),
        new THREE.MeshBasicMaterial({ color: snapshot.team === 0 ? 0xffa35a : 0x55c7ff })
      );
      marker.position.set(0, 2.05, 0);
      group.add(marker);

      this.scene.add(group);
      remote = { group, target: new THREE.Vector3(snapshot.x, snapshot.y, snapshot.z), targetYaw: snapshot.yaw };
      this.remotes.set(sessionId, remote);
    }
    remote.target.set(snapshot.x, snapshot.y, snapshot.z);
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
    const gunBody = new THREE.MeshStandardMaterial({ color: 0x202a30, metalness: 0.72, roughness: 0.32 });
    const gunEdge = new THREE.MeshStandardMaterial({ color: 0x68777d, metalness: 0.78, roughness: 0.28 });
    const accent = new THREE.MeshStandardMaterial({
      color: 0xf07835,
      emissive: 0x7c2b08,
      emissiveIntensity: 0.35,
      metalness: 0.35,
      roughness: 0.42
    });

    const receiver = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.16, 0.66), gunBody);
    receiver.position.set(0, 0, -0.34);
    this.weaponGroup.add(receiver);

    const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.035, 0.045, 0.58, 10), gunEdge);
    barrel.rotation.x = Math.PI / 2;
    barrel.position.set(0, 0.015, -0.88);
    this.weaponGroup.add(barrel);

    const handguard = new THREE.Mesh(new THREE.BoxGeometry(0.17, 0.12, 0.36), gunEdge);
    handguard.position.set(0, -0.005, -0.68);
    this.weaponGroup.add(handguard);

    const stock = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.13, 0.28), gunBody);
    stock.position.set(0, -0.015, 0.1);
    this.weaponGroup.add(stock);

    const grip = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.23, 0.13), gunBody);
    grip.position.set(0, -0.17, -0.19);
    grip.rotation.x = -0.18;
    this.weaponGroup.add(grip);

    const magazine = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.25, 0.17), gunEdge);
    magazine.position.set(0, -0.19, -0.39);
    magazine.rotation.x = -0.12;
    this.weaponGroup.add(magazine);

    const sightBase = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.055, 0.18), gunBody);
    sightBase.position.set(0, 0.11, -0.38);
    this.weaponGroup.add(sightBase);
    const sight = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.07, 0.11), accent);
    sight.position.set(0, 0.16, -0.38);
    this.weaponGroup.add(sight);

    this.muzzleFlash = new THREE.Mesh(
      new THREE.SphereGeometry(0.075, 8, 8),
      new THREE.MeshBasicMaterial({ color: 0xffc06a })
    );
    this.muzzleFlash.position.set(0, 0.015, -1.18);
    this.muzzleFlash.visible = false;
    this.weaponGroup.add(this.muzzleFlash);

    this.muzzleLight = new THREE.PointLight(0xff8b3d, 0, 3, 2);
    this.muzzleLight.position.copy(this.muzzleFlash.position);
    this.weaponGroup.add(this.muzzleLight);

    if (weaponId === "sniper") {
      const scope = new THREE.Mesh(new THREE.CylinderGeometry(0.055, 0.055, 0.34, 12), gunEdge);
      scope.rotation.x = Math.PI / 2;
      scope.position.set(0, 0.22, -0.42);
      this.weaponGroup.add(scope);
    } else if (weaponId === "shotgun") {
      const secondBarrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.52, 10), gunEdge);
      secondBarrel.rotation.x = Math.PI / 2;
      secondBarrel.position.set(0.075, 0.015, -0.82);
      this.weaponGroup.add(secondBarrel);
    }

    const scales: Record<WeaponId, [number, number, number]> = {
      assaultRifle: [1, 1, 1],
      sniper: [1.08, 1.08, 1.28],
      shotgun: [1.18, 1.1, 1.08],
      smg: [0.88, 0.9, 0.82],
      pistol: [0.7, 0.72, 0.72]
    };
    this.weaponGroup.scale.set(...scales[weaponId]);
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
    this.lastLocalShotAt = now;
    this.handlers.onShoot?.({ yaw: this.yaw, pitch: this.pitch });
    this.shootFlashUntil = now + 58;
    this.weaponGroup.position.z = -0.48;
    this.weaponGroup.rotation.x = -0.045;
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
    this.yaw -= event.movementX * this.sensitivity;
    this.pitch -= event.movementY * this.sensitivity;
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
    if (event.code === "KeyR" && !event.repeat) this.handlers.onReload?.();
    const weaponKeys: Record<string, WeaponId> = {
      Digit1: "assaultRifle",
      Digit2: "sniper",
      Digit3: "shotgun",
      Digit4: "smg",
      Digit5: "pistol"
    };
    const selectedWeapon = weaponKeys[event.code];
    if (selectedWeapon && !event.repeat) {
      this.handlers.onEquip?.(selectedWeapon);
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
    this.camera.rotation.x = this.pitch;
    this.camera.fov = THREE.MathUtils.lerp(this.camera.fov, this.aiming ? 58 : 76, 1 - Math.exp(-13 * delta));
    this.camera.updateProjectionMatrix();

    const moving = Math.abs(velocity.x) + Math.abs(velocity.z) > 0.7;
    const bob = moving ? Math.sin(performance.now() * 0.012) * 0.008 : 0;
    this.weaponGroup.position.y = -0.29 + bob;
    this.weaponGroup.position.z = THREE.MathUtils.lerp(this.weaponGroup.position.z, -0.56, 1 - Math.exp(-20 * delta));
    this.weaponGroup.rotation.x = THREE.MathUtils.lerp(this.weaponGroup.rotation.x, 0, 1 - Math.exp(-16 * delta));

    const now = performance.now();
    const activeWeapon = WEAPONS[this.weaponId];
    if (this.firing && activeWeapon.automatic && now - this.lastLocalShotAt >= activeWeapon.fireIntervalMs) {
      this.fireWeapon();
    }

    const flashActive = now < this.shootFlashUntil;
    this.muzzleFlash.visible = flashActive;
    this.muzzleLight.intensity = flashActive ? 3.8 : 0;

    for (const remote of this.remotes.values()) {
      remote.group.position.lerp(remote.target, 1 - Math.exp(-12 * delta));
      remote.group.rotation.y = THREE.MathUtils.lerp(remote.group.rotation.y, remote.targetYaw, 1 - Math.exp(-12 * delta));
    }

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
    this.world?.free();
  }
}
