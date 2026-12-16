import * as THREE from "three";
import type { WeaponId } from "../../../shared/gameConfig.js";

export type CombatSurface =
  | "concrete"
  | "metal"
  | "shippingContainer"
  | "shipping-container"
  | "ground";

export type HitEffectType = "hit" | "headshot" | "elimination";
export type CombatVFXPoolName = "flash" | "tracer" | "spark" | "dust" | "debris" | "shell" | "ring";

export interface Vector3Like {
  x: number;
  y: number;
  z: number;
}

export interface CombatVFXOptions {
  /** Hard ceiling across every pooled render primitive. Defaults to 256. */
  maxParticles?: number;
  /** Per-geometry pool capacities. The global ceiling still applies. */
  capacities?: Partial<Record<CombatVFXPoolName, number>>;
  /** Seed for repeatable particle trajectories. */
  seed?: number;
  /** Height of the floor used by shell-casing bounce simulation. */
  groundY?: number;
}

export interface TracerOptions {
  distance?: number;
  lifetime?: number;
}

export interface CombatVFXStats {
  activeParticles: number;
  maxParticles: number;
  droppedSpawns: number;
  activeByPool: Record<CombatVFXPoolName, number>;
}

interface InstanceSpawn {
  position: Vector3Like;
  scale: Vector3Like;
  color: THREE.ColorRepresentation;
  lifetime: number;
  alpha?: number;
  fadeStart?: number;
  velocity?: Vector3Like;
  acceleration?: Vector3Like;
  drag?: number;
  quaternion?: THREE.Quaternion;
  spinAxis?: Vector3Like;
  angularSpeed?: number;
  bounce?: boolean;
  groundY?: number;
  bounceFactor?: number;
  groundFriction?: number;
}

interface InstanceSlot {
  active: boolean;
  age: number;
  lifetime: number;
  alpha: number;
  fadeStart: number;
  drag: number;
  position: THREE.Vector3;
  velocity: THREE.Vector3;
  acceleration: THREE.Vector3;
  scale: THREE.Vector3;
  quaternion: THREE.Quaternion;
  color: THREE.Color;
  spinAxis: THREE.Vector3;
  angularSpeed: number;
  bounce: boolean;
  groundY: number;
  bounceFactor: number;
  groundFriction: number;
}

interface WeaponVFXProfile {
  muzzleLength: number;
  muzzleWidth: number;
  tracerLength: number;
  tracerWidth: number;
  casingSize: number;
  casingEjectionSpeed: number;
}

const WEAPON_VFX: Record<WeaponId, WeaponVFXProfile> = {
  assaultRifle: {
    muzzleLength: 0.52, muzzleWidth: 0.13, tracerLength: 6.8, tracerWidth: 0.018,
    casingSize: 1, casingEjectionSpeed: 2.2
  },
  sniper: {
    muzzleLength: 0.86, muzzleWidth: 0.2, tracerLength: 9.5, tracerWidth: 0.022,
    casingSize: 1.22, casingEjectionSpeed: 1.7
  },
  shotgun: {
    muzzleLength: 0.74, muzzleWidth: 0.23, tracerLength: 3.4, tracerWidth: 0.026,
    casingSize: 1.3, casingEjectionSpeed: 1.45
  },
  smg: {
    muzzleLength: 0.38, muzzleWidth: 0.105, tracerLength: 4.6, tracerWidth: 0.014,
    casingSize: 0.86, casingEjectionSpeed: 2.5
  },
  pistol: {
    muzzleLength: 0.34, muzzleWidth: 0.11, tracerLength: 4.1, tracerWidth: 0.016,
    casingSize: 0.78, casingEjectionSpeed: 1.9
  }
};

const DEFAULT_CAPACITIES: Record<CombatVFXPoolName, number> = {
  flash: 32,
  tracer: 48,
  spark: 88,
  dust: 88,
  debris: 44,
  shell: 28,
  ring: 24
};

const WORLD_UP = new THREE.Vector3(0, 1, 0);
const LOCAL_FORWARD = new THREE.Vector3(0, 0, 1);
const IDENTITY_QUATERNION = new THREE.Quaternion();

/**
 * A fixed-size InstancedMesh pool. Each instance has a tiny alpha attribute so
 * particles can fade independently without cloning materials or allocating
 * render objects while the game is running.
 */
class InstancePool {
  readonly mesh: THREE.InstancedMesh;
  readonly capacity: number;
  private readonly slots: InstanceSlot[] = [];
  private readonly alphaAttribute: THREE.InstancedBufferAttribute;
  private readonly matrix = new THREE.Matrix4();
  private readonly rotationStep = new THREE.Quaternion();
  private cursor = 0;
  private activeCount = 0;

  constructor(
    scene: THREE.Scene,
    name: string,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    capacity: number
  ) {
    this.capacity = Math.max(1, Math.floor(capacity));
    const alphaValues = new Float32Array(this.capacity);
    this.alphaAttribute = new THREE.InstancedBufferAttribute(alphaValues, 1);
    geometry.setAttribute("instanceAlpha", this.alphaAttribute);

    this.mesh = new THREE.InstancedMesh(geometry, material, this.capacity);
    this.mesh.name = "SHOTCLASH_VFX_" + name;
    this.mesh.frustumCulled = false;
    this.mesh.count = this.capacity;

    for (let index = 0; index < this.capacity; index += 1) {
      const slot: InstanceSlot = {
        active: false,
        age: 0,
        lifetime: 0,
        alpha: 0,
        fadeStart: 0.2,
        drag: 0,
        position: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        acceleration: new THREE.Vector3(),
        scale: new THREE.Vector3(),
        quaternion: new THREE.Quaternion(),
        color: new THREE.Color(0xffffff),
        spinAxis: new THREE.Vector3(0, 1, 0),
        angularSpeed: 0,
        bounce: false,
        groundY: 0,
        bounceFactor: 0.34,
        groundFriction: 0.72
      };
      this.slots.push(slot);
      this.writeMatrix(index, slot);
    }

    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttribute.needsUpdate = true;
    scene.add(this.mesh);
  }

  get active(): number {
    return this.activeCount;
  }

  spawn(data: InstanceSpawn): boolean {
    let selected = -1;
    for (let offset = 0; offset < this.capacity; offset += 1) {
      const index = (this.cursor + offset) % this.capacity;
      if (!this.slots[index].active) {
        selected = index;
        break;
      }
    }
    if (selected < 0) return false;

    const slot = this.slots[selected];
    slot.active = true;
    slot.age = 0;
    slot.lifetime = Math.max(0.001, data.lifetime);
    slot.alpha = data.alpha ?? 1;
    slot.fadeStart = THREE.MathUtils.clamp(data.fadeStart ?? 0.18, 0, 0.98);
    slot.drag = Math.max(0, data.drag ?? 0);
    slot.position.set(data.position.x, data.position.y, data.position.z);
    slot.velocity.set(data.velocity?.x ?? 0, data.velocity?.y ?? 0, data.velocity?.z ?? 0);
    slot.acceleration.set(
      data.acceleration?.x ?? 0,
      data.acceleration?.y ?? 0,
      data.acceleration?.z ?? 0
    );
    slot.scale.set(data.scale.x, data.scale.y, data.scale.z);
    slot.color.set(data.color);
    slot.quaternion.copy(data.quaternion ?? IDENTITY_QUATERNION);
    slot.spinAxis.set(data.spinAxis?.x ?? 0, data.spinAxis?.y ?? 1, data.spinAxis?.z ?? 0);
    if (slot.spinAxis.lengthSq() < 1e-8) slot.spinAxis.copy(WORLD_UP);
    else slot.spinAxis.normalize();
    slot.angularSpeed = data.angularSpeed ?? 0;
    slot.bounce = data.bounce ?? false;
    slot.groundY = data.groundY ?? 0;
    slot.bounceFactor = data.bounceFactor ?? 0.34;
    slot.groundFriction = data.groundFriction ?? 0.72;

    this.mesh.setColorAt(selected, slot.color);
    this.alphaAttribute.setX(selected, slot.alpha);
    this.writeMatrix(selected, slot);
    this.cursor = (selected + 1) % this.capacity;
    this.activeCount += 1;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
    this.alphaAttribute.needsUpdate = true;
    return true;
  }

  /** Advance pooled instances; returns the number that expired this frame. */
  update(deltaSeconds: number): number {
    if (this.activeCount === 0) return 0;

    let expired = 0;
    let changed = false;
    const alphaValues = this.alphaAttribute.array as Float32Array;

    for (let index = 0; index < this.capacity; index += 1) {
      const slot = this.slots[index];
      if (!slot.active) continue;

      slot.age += deltaSeconds;
      if (slot.age >= slot.lifetime) {
        slot.active = false;
        slot.scale.set(0, 0, 0);
        alphaValues[index] = 0;
        this.writeMatrix(index, slot);
        expired += 1;
        changed = true;
        continue;
      }

      if (
        slot.velocity.x !== 0 ||
        slot.velocity.y !== 0 ||
        slot.velocity.z !== 0
      ) {
        slot.velocity.addScaledVector(slot.acceleration, deltaSeconds);
        if (slot.drag > 0) {
          slot.velocity.multiplyScalar(Math.max(0, 1 - slot.drag * deltaSeconds));
        }
        slot.position.addScaledVector(slot.velocity, deltaSeconds);
      }

      if (slot.bounce && slot.position.y < slot.groundY) {
        slot.position.y = slot.groundY;
        if (slot.velocity.y < 0) slot.velocity.y = -slot.velocity.y * slot.bounceFactor;
        slot.velocity.x *= slot.groundFriction;
        slot.velocity.z *= slot.groundFriction;
        if (slot.velocity.lengthSq() < 0.025) {
          slot.velocity.set(0, 0, 0);
          slot.angularSpeed *= 0.72;
        }
      }

      if (slot.angularSpeed !== 0) {
        this.rotationStep.setFromAxisAngle(slot.spinAxis, slot.angularSpeed * deltaSeconds);
        slot.quaternion.multiply(this.rotationStep);
      }

      const fadeDuration = Math.max(0.001, slot.lifetime * (1 - slot.fadeStart));
      const fadeProgress = Math.max(0, slot.age - slot.lifetime * slot.fadeStart) / fadeDuration;
      alphaValues[index] = slot.alpha * (1 - THREE.MathUtils.clamp(fadeProgress, 0, 1));
      this.writeMatrix(index, slot);
      changed = true;
    }

    this.activeCount -= expired;
    if (changed) {
      this.mesh.instanceMatrix.needsUpdate = true;
      this.alphaAttribute.needsUpdate = true;
    }
    return expired;
  }

  clear(): void {
    const alphaValues = this.alphaAttribute.array as Float32Array;
    for (let index = 0; index < this.capacity; index += 1) {
      const slot = this.slots[index];
      slot.active = false;
      slot.scale.set(0, 0, 0);
      alphaValues[index] = 0;
      this.writeMatrix(index, slot);
    }
    this.activeCount = 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.alphaAttribute.needsUpdate = true;
  }

  dispose(scene: THREE.Scene): void {
    scene.remove(this.mesh);
    this.mesh.geometry.dispose();
  }

  private writeMatrix(index: number, slot: InstanceSlot): void {
    this.matrix.compose(slot.position, slot.quaternion, slot.scale);
    this.mesh.setMatrixAt(index, this.matrix);
  }
}

interface LightSlot {
  light: THREE.PointLight;
  active: boolean;
  age: number;
  lifetime: number;
  intensity: number;
}

class PointLightPool {
  private readonly slots: LightSlot[] = [];

  constructor(scene: THREE.Scene, capacity: number) {
    for (let index = 0; index < capacity; index += 1) {
      const light = new THREE.PointLight(0xffa45c, 0, 2.8, 2);
      light.name = "SHOTCLASH_VFX_MUZZLE_LIGHT";
      light.visible = false;
      light.castShadow = false;
      scene.add(light);
      this.slots.push({ light, active: false, age: 0, lifetime: 0, intensity: 0 });
    }
  }

  spawn(position: Vector3Like, color: THREE.ColorRepresentation, intensity: number, lifetime: number): void {
    for (const slot of this.slots) {
      if (slot.active) continue;
      slot.active = true;
      slot.age = 0;
      slot.lifetime = Math.max(0.001, lifetime);
      slot.intensity = intensity;
      slot.light.position.set(position.x, position.y, position.z);
      slot.light.color.set(color);
      slot.light.intensity = intensity;
      slot.light.visible = true;
      return;
    }
  }

  update(deltaSeconds: number): void {
    for (let index = 0; index < this.slots.length; index += 1) {
      const slot = this.slots[index];
      if (!slot.active) continue;
      slot.age += deltaSeconds;
      const remaining = 1 - THREE.MathUtils.clamp(slot.age / slot.lifetime, 0, 1);
      slot.light.intensity = slot.intensity * remaining * remaining;
      if (slot.age >= slot.lifetime) {
        slot.active = false;
        slot.light.intensity = 0;
        slot.light.visible = false;
      }
    }
  }

  dispose(scene: THREE.Scene): void {
    for (const slot of this.slots) {
      scene.remove(slot.light);
      slot.active = false;
    }
    this.slots.length = 0;
  }
}

function addPerInstanceAlpha(material: THREE.Material): void {
  material.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader.replace(
      "#include <common>",
      "#include <common>\nattribute float instanceAlpha;\nvarying float vShotclashInstanceAlpha;"
    );
    shader.vertexShader = shader.vertexShader.replace(
      "#include <begin_vertex>",
      "#include <begin_vertex>\nvShotclashInstanceAlpha = instanceAlpha;"
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <common>",
      "#include <common>\nvarying float vShotclashInstanceAlpha;"
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      "#include <color_fragment>",
      "#include <color_fragment>\ndiffuseColor.a *= vShotclashInstanceAlpha;"
    );
  };
  material.customProgramCacheKey = () => "shotclash-vfx-instance-alpha-v1";
  material.needsUpdate = true;
}

/**
 * Reusable, bounded combat effects for SHOTCLASH.
 *
 * All positions and directions are world-space. Call update() once per frame
 * with elapsed seconds. The module deliberately has no gameplay or renderer
 * integration; callers own when and where effects are spawned.
 */
export class CombatVFX {
  private readonly maxParticles: number;
  private readonly groundY: number;
  private readonly pools: Record<CombatVFXPoolName, InstancePool>;
  private readonly lights: PointLightPool;
  private readonly additiveMaterial: THREE.MeshBasicMaterial;
  private readonly particleMaterial: THREE.MeshStandardMaterial;
  private readonly shellMaterial: THREE.MeshStandardMaterial;
  private readonly scratchDirection = new THREE.Vector3();
  private readonly scratchPosition = new THREE.Vector3();
  private readonly scratchVelocity = new THREE.Vector3();
  private readonly scratchAcceleration = new THREE.Vector3();
  private readonly scratchScale = new THREE.Vector3();
  private readonly scratchSide = new THREE.Vector3();
  private readonly scratchQuaternion = new THREE.Quaternion();
  private randomState: number;
  private activeParticles = 0;
  private droppedSpawns = 0;
  private disposed = false;

  constructor(private readonly scene: THREE.Scene, options: CombatVFXOptions = {}) {
    this.maxParticles = Math.max(1, Math.floor(options.maxParticles ?? 256));
    this.groundY = options.groundY ?? 0.025;
    this.randomState = (options.seed ?? 0x51c0ffee) >>> 0;

    this.additiveMaterial = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 1,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      toneMapped: false
    });
    this.particleMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.88,
      metalness: 0.02,
      transparent: true,
      opacity: 1,
      depthWrite: false
    });
    this.shellMaterial = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.28,
      metalness: 0.84,
      transparent: true,
      opacity: 1,
      depthWrite: false
    });
    addPerInstanceAlpha(this.additiveMaterial);
    addPerInstanceAlpha(this.particleMaterial);
    addPerInstanceAlpha(this.shellMaterial);

    const capacity = (name: CombatVFXPoolName): number =>
      Math.max(1, Math.floor(options.capacities?.[name] ?? DEFAULT_CAPACITIES[name]));

    this.pools = {
      flash: new InstancePool(
        scene, "FLASH", new THREE.SphereGeometry(1, 10, 8), this.additiveMaterial, capacity("flash")
      ),
      tracer: new InstancePool(
        scene, "TRACER", new THREE.BoxGeometry(1, 1, 1), this.additiveMaterial, capacity("tracer")
      ),
      spark: new InstancePool(
        scene, "SPARK", new THREE.TetrahedronGeometry(0.12, 0), this.additiveMaterial, capacity("spark")
      ),
      dust: new InstancePool(
        scene, "DUST", new THREE.DodecahedronGeometry(0.12, 0), this.particleMaterial, capacity("dust")
      ),
      debris: new InstancePool(
        scene, "DEBRIS", new THREE.TetrahedronGeometry(0.16, 0), this.particleMaterial, capacity("debris")
      ),
      shell: new InstancePool(
        scene, "SHELL", new THREE.CylinderGeometry(0.035, 0.035, 0.13, 8), this.shellMaterial, capacity("shell")
      ),
      ring: new InstancePool(
        scene, "RING", new THREE.TorusGeometry(1, 0.045, 6, 18), this.additiveMaterial, capacity("ring")
      )
    };
    this.lights = new PointLightPool(scene, 8);
  }

  /** Layered, weapon-scaled muzzle flash with a short local light burst. */
  spawnMuzzleFlash(origin: Vector3Like, direction: Vector3Like, weaponId: WeaponId): void {
    if (this.disposed || !this.setDirection(direction)) return;
    const profile = WEAPON_VFX[weaponId];
    this.scratchQuaternion.setFromUnitVectors(WORLD_UP, this.scratchDirection);

    this.scratchPosition.set(origin.x, origin.y, origin.z)
      .addScaledVector(this.scratchDirection, profile.muzzleLength * 0.36);
    this.scratchScale.set(profile.muzzleWidth * 1.65, profile.muzzleLength * 0.82, profile.muzzleWidth * 1.65);
    this.spawn(this.pools.flash, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      color: 0xff8a3d,
      alpha: 0.78,
      lifetime: 0.075,
      fadeStart: 0.08
    });

    this.scratchPosition.set(origin.x, origin.y, origin.z)
      .addScaledVector(this.scratchDirection, profile.muzzleLength * 0.42);
    this.scratchScale.set(profile.muzzleWidth * 0.72, profile.muzzleLength * 0.58, profile.muzzleWidth * 0.72);
    this.spawn(this.pools.flash, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      color: 0xfff2c8,
      alpha: 1,
      lifetime: 0.038,
      fadeStart: 0
    });

    this.scratchPosition.set(origin.x, origin.y, origin.z)
      .addScaledVector(this.scratchDirection, profile.muzzleLength * 0.68);
    this.scratchScale.set(profile.muzzleWidth * 0.24, profile.muzzleLength * 0.38, profile.muzzleWidth * 0.24);
    this.spawn(this.pools.tracer, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      color: 0xffd18a,
      alpha: 0.82,
      lifetime: 0.045,
      fadeStart: 0
    });
    this.lights.spawn(this.scratchPosition, 0xffa15c, weaponId === "sniper" ? 2.4 : 1.45, 0.065);
  }

  /** A short, non-laser tracer aligned to the supplied world-space direction. */
  spawnTracer(
    origin: Vector3Like,
    direction: Vector3Like,
    weaponId: WeaponId,
    options: TracerOptions = {}
  ): void {
    if (this.disposed || !this.setDirection(direction)) return;
    const profile = WEAPON_VFX[weaponId];
    const length = Math.max(0.25, options.distance ?? profile.tracerLength);
    this.scratchPosition.set(origin.x, origin.y, origin.z)
      .addScaledVector(this.scratchDirection, length * 0.5);
    this.scratchQuaternion.setFromUnitVectors(WORLD_UP, this.scratchDirection);
    this.scratchScale.set(profile.tracerWidth, length, profile.tracerWidth);
    this.spawn(this.pools.tracer, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      color: weaponId === "sniper" ? 0xffe7b0 : 0xffd18b,
      alpha: 0.72,
      lifetime: options.lifetime ?? 0.075,
      fadeStart: 0.22
    });
  }

  /** Surface-aware impact response with deterministic, seeded particle spread. */
  spawnImpact(point: Vector3Like, normal: Vector3Like, surface: CombatSurface): void {
    if (this.disposed) return;
    if (!this.setDirection(normal)) this.scratchDirection.copy(WORLD_UP);

    if (surface === "concrete" || surface === "ground") {
      const dustCount = surface === "ground" ? 10 : 8;
      const debrisCount = surface === "ground" ? 3 : 2;
      for (let index = 0; index < dustCount; index += 1) {
        this.randomHemisphere(this.scratchDirection, this.scratchVelocity);
        this.scratchVelocity.multiplyScalar(0.42 + this.random() * 0.72);
        this.scratchPosition.set(point.x, point.y, point.z)
          .addScaledVector(this.scratchDirection, 0.025);
        this.scratchScale.setScalar(0.55 + this.random() * 0.42);
        this.scratchAcceleration.set(0, 0.18, 0);
        this.spawn(this.pools.dust, {
          position: this.scratchPosition,
          scale: this.scratchScale,
          velocity: this.scratchVelocity,
          acceleration: this.scratchAcceleration,
          color: surface === "ground" ? 0x9b9284 : 0x9b9a91,
          alpha: 0.58,
          lifetime: 0.32 + this.random() * 0.2,
          fadeStart: 0.12,
          drag: 1.8,
          spinAxis: WORLD_UP,
          angularSpeed: (this.random() - 0.5) * 4
        });
      }
      for (let index = 0; index < debrisCount; index += 1) {
        this.randomHemisphere(this.scratchDirection, this.scratchVelocity);
        this.scratchVelocity.multiplyScalar(1.1 + this.random() * 1.3);
        this.scratchPosition.set(point.x, point.y, point.z);
        this.scratchScale.setScalar(0.12 + this.random() * 0.1);
        this.scratchAcceleration.set(0, -7.5, 0);
        this.spawn(this.pools.debris, {
          position: this.scratchPosition,
          scale: this.scratchScale,
          velocity: this.scratchVelocity,
          acceleration: this.scratchAcceleration,
          color: 0xb1aaa0,
          alpha: 0.9,
          lifetime: 0.34 + this.random() * 0.22,
          fadeStart: 0.35,
          drag: 0.18,
          spinAxis: this.scratchVelocity,
          angularSpeed: 7 + this.random() * 9
        });
      }
      return;
    }

    const container = surface === "shippingContainer" || surface === "shipping-container";
    const sparkCount = container ? 6 : 8;
    for (let index = 0; index < sparkCount; index += 1) {
      this.randomHemisphere(this.scratchDirection, this.scratchVelocity);
      this.scratchVelocity.multiplyScalar(2.4 + this.random() * 3.2);
      this.scratchPosition.set(point.x, point.y, point.z)
        .addScaledVector(this.scratchDirection, 0.018);
      this.scratchScale.setScalar(0.018 + this.random() * 0.018);
      this.scratchAcceleration.set(0, -9.8, 0);
      this.spawn(this.pools.spark, {
        position: this.scratchPosition,
        scale: this.scratchScale,
        velocity: this.scratchVelocity,
        acceleration: this.scratchAcceleration,
        color: index % 3 === 0 ? 0xfff4c6 : 0xffb54f,
        alpha: 1,
        lifetime: 0.16 + this.random() * 0.17,
        fadeStart: 0.16,
        drag: 0.22,
        spinAxis: this.scratchVelocity,
        angularSpeed: 10 + this.random() * 12
      });
    }

    this.scratchPosition.set(point.x, point.y, point.z);
    this.scratchScale.setScalar(container ? 0.075 : 0.095);
    this.scratchQuaternion.setFromUnitVectors(LOCAL_FORWARD, this.scratchDirection);
    if (container) {
      this.spawn(this.pools.ring, {
        position: this.scratchPosition,
        scale: this.scratchScale,
        quaternion: this.scratchQuaternion,
        color: 0x69747a,
        alpha: 0.72,
        lifetime: 0.28,
        fadeStart: 0.04
      });
    } else {
      this.scratchScale.set(0.055, 0.12, 0.055);
      this.spawn(this.pools.flash, {
        position: this.scratchPosition,
        scale: this.scratchScale,
        color: 0xffd28a,
        alpha: 0.86,
        lifetime: 0.055,
        fadeStart: 0
      });
    }
    this.spawnRicochet(point, this.scratchDirection, container ? 0.85 : 1);
  }

  /** Brief metallic streaks that skip away from a hard surface. */
  spawnRicochet(
    point: Vector3Like,
    direction: Vector3Like,
    intensity = 1,
    color: THREE.ColorRepresentation = 0xffd17a
  ): void {
    if (this.disposed || !this.setDirection(direction)) return;
    const strength = THREE.MathUtils.clamp(intensity, 0.2, 2.5);
    this.scratchSide.crossVectors(this.scratchDirection, WORLD_UP);
    if (this.scratchSide.lengthSq() < 1e-6) this.scratchSide.set(1, 0, 0);
    else this.scratchSide.normalize();

    for (let index = 0; index < 3; index += 1) {
      const sign = index === 1 ? -1 : 1;
      this.scratchVelocity.copy(this.scratchDirection)
        .addScaledVector(this.scratchSide, sign * (0.12 + this.random() * 0.2))
        .normalize();
      this.scratchPosition.set(point.x, point.y, point.z)
        .addScaledVector(this.scratchVelocity, 0.09 + this.random() * 0.08);
      this.scratchQuaternion.setFromUnitVectors(WORLD_UP, this.scratchVelocity);
      const length = (0.16 + this.random() * 0.16) * strength;
      this.scratchScale.set(0.009 * strength, length, 0.009 * strength);
      this.spawn(this.pools.tracer, {
        position: this.scratchPosition,
        scale: this.scratchScale,
        quaternion: this.scratchQuaternion,
        color,
        alpha: 0.95,
        lifetime: 0.065 + this.random() * 0.035,
        fadeStart: 0
      });
    }
  }

  /** Clear hit marker, gold headshot confirmation, or restrained elimination burst. */
  spawnHitEffect(
    position: Vector3Like,
    type: HitEffectType = "hit",
    incomingDirection?: Vector3Like
  ): void {
    if (this.disposed) return;
    const color = type === "headshot" ? 0xffd36e : type === "elimination" ? 0xff7548 : 0x7ee8ff;
    if (incomingDirection && this.setDirection(incomingDirection)) {
      this.scratchQuaternion.setFromUnitVectors(LOCAL_FORWARD, this.scratchDirection);
    } else {
      this.scratchQuaternion.setFromUnitVectors(LOCAL_FORWARD, WORLD_UP);
    }

    this.scratchPosition.set(position.x, position.y, position.z);
    const radius = type === "elimination" ? 0.34 : type === "headshot" ? 0.24 : 0.15;
    this.scratchScale.setScalar(radius);
    this.spawn(this.pools.ring, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      color,
      alpha: 0.95,
      lifetime: type === "elimination" ? 0.32 : 0.19,
      fadeStart: 0.08
    });

    this.scratchScale.setScalar(type === "elimination" ? 0.105 : 0.065);
    this.spawn(this.pools.flash, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      color,
      alpha: 0.92,
      lifetime: 0.075,
      fadeStart: 0
    });

    if (type !== "hit") {
      const count = type === "elimination" ? 8 : 4;
      for (let index = 0; index < count; index += 1) {
        this.randomHemisphere(WORLD_UP, this.scratchVelocity);
        this.scratchVelocity.multiplyScalar(type === "elimination" ? 1.7 : 1.15);
        this.scratchScale.setScalar(type === "elimination" ? 0.025 : 0.018);
        this.scratchAcceleration.set(0, -2.2, 0);
        this.spawn(this.pools.spark, {
          position: this.scratchPosition,
          scale: this.scratchScale,
          velocity: this.scratchVelocity,
          acceleration: this.scratchAcceleration,
          color,
          alpha: 0.9,
          lifetime: 0.2 + this.random() * 0.12,
          fadeStart: 0.2,
          drag: 0.45
        });
      }
    }
  }

  /**
   * Spawn a casing with lateral ejection, gravity, spin, drag and a damped floor
   * bounce. The caller supplies the shot direction in world space.
   */
  spawnShellCasing(position: Vector3Like, direction: Vector3Like, weaponId: WeaponId): void {
    if (this.disposed || !this.setDirection(direction)) return;
    const profile = WEAPON_VFX[weaponId];
    this.scratchSide.crossVectors(this.scratchDirection, WORLD_UP);
    if (this.scratchSide.lengthSq() < 1e-6) this.scratchSide.set(1, 0, 0);
    else this.scratchSide.normalize();

    this.scratchPosition.set(position.x, position.y, position.z)
      .addScaledVector(this.scratchSide, 0.12)
      .addScaledVector(WORLD_UP, 0.055);
    this.scratchVelocity.copy(this.scratchSide).multiplyScalar(profile.casingEjectionSpeed)
      .addScaledVector(WORLD_UP, 1.25 + this.random() * 0.35)
      .addScaledVector(this.scratchDirection, 0.18);
    this.scratchAcceleration.set(0, -9.81, 0);
    this.scratchScale.setScalar(0.72 * profile.casingSize);
    this.scratchQuaternion.setFromUnitVectors(WORLD_UP, this.scratchSide);
    this.spawn(this.pools.shell, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      velocity: this.scratchVelocity,
      acceleration: this.scratchAcceleration,
      spinAxis: this.scratchDirection,
      angularSpeed: 13 + this.random() * 12,
      color: 0xc69a55,
      alpha: 1,
      lifetime: 2.65 + this.random() * 0.45,
      fadeStart: 0.82,
      drag: 0.12,
      bounce: true,
      groundY: this.groundY,
      bounceFactor: 0.32,
      groundFriction: 0.7
    });
  }

  /**
   * World-space directional cue. Place its anchor near the camera/player to
   * let a HUD or camera-space integration present the incoming damage direction.
   */
  spawnDamageDirectionIndicator(
    anchor: Vector3Like,
    incomingDirection: Vector3Like,
    intensity = 1
  ): void {
    if (this.disposed || !this.setDirection(incomingDirection)) return;
    const strength = THREE.MathUtils.clamp(intensity, 0.25, 2);
    this.scratchSide.crossVectors(this.scratchDirection, WORLD_UP);
    if (this.scratchSide.lengthSq() < 1e-6) this.scratchSide.set(1, 0, 0);
    else this.scratchSide.normalize();

    this.scratchPosition.set(anchor.x, anchor.y, anchor.z)
      .addScaledVector(this.scratchDirection, 0.2);
    this.scratchQuaternion.setFromUnitVectors(WORLD_UP, this.scratchDirection);
    this.scratchScale.set(0.022 * strength, 0.42 * strength, 0.022 * strength);
    this.spawn(this.pools.tracer, {
      position: this.scratchPosition,
      scale: this.scratchScale,
      quaternion: this.scratchQuaternion,
      color: 0xff3f49,
      alpha: 0.78,
      lifetime: 0.24,
      fadeStart: 0.08
    });

    for (let index = 0; index < 2; index += 1) {
      const sign = index === 0 ? -1 : 1;
      this.scratchVelocity.copy(this.scratchDirection).multiplyScalar(-0.72)
        .addScaledVector(this.scratchSide, sign * 0.38)
        .normalize();
      this.scratchPosition.set(anchor.x, anchor.y, anchor.z)
        .addScaledVector(this.scratchDirection, 0.42 * strength)
        .addScaledVector(this.scratchSide, sign * 0.12 * strength);
      this.scratchQuaternion.setFromUnitVectors(WORLD_UP, this.scratchVelocity);
      this.scratchScale.set(0.018 * strength, 0.2 * strength, 0.018 * strength);
      this.spawn(this.pools.tracer, {
        position: this.scratchPosition,
        scale: this.scratchScale,
        quaternion: this.scratchQuaternion,
        color: 0xff5b58,
        alpha: 0.72,
        lifetime: 0.2,
        fadeStart: 0.06
      });
    }
  }

  /** Advance all effects and automatically recycle expired instances. Delta is seconds. */
  update(deltaSeconds: number): void {
    if (this.disposed || !Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;
    const delta = Math.min(deltaSeconds, 0.1);
    this.activeParticles -= this.pools.flash.update(delta);
    this.activeParticles -= this.pools.tracer.update(delta);
    this.activeParticles -= this.pools.spark.update(delta);
    this.activeParticles -= this.pools.dust.update(delta);
    this.activeParticles -= this.pools.debris.update(delta);
    this.activeParticles -= this.pools.shell.update(delta);
    this.activeParticles -= this.pools.ring.update(delta);
    this.lights.update(delta);
  }

  getStats(): CombatVFXStats {
    return {
      activeParticles: this.activeParticles,
      maxParticles: this.maxParticles,
      droppedSpawns: this.droppedSpawns,
      activeByPool: {
        flash: this.pools.flash.active,
        tracer: this.pools.tracer.active,
        spark: this.pools.spark.active,
        dust: this.pools.dust.active,
        debris: this.pools.debris.active,
        shell: this.pools.shell.active,
        ring: this.pools.ring.active
      }
    };
  }

  /** Idempotently remove pooled scene objects and release owned GPU resources. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const name of Object.keys(this.pools) as CombatVFXPoolName[]) {
      this.pools[name].clear();
      this.pools[name].dispose(this.scene);
    }
    this.lights.dispose(this.scene);
    this.additiveMaterial.dispose();
    this.particleMaterial.dispose();
    this.shellMaterial.dispose();
    this.activeParticles = 0;
  }

  private spawn(pool: InstancePool, data: InstanceSpawn): boolean {
    if (this.disposed) return false;
    if (this.activeParticles >= this.maxParticles || !pool.spawn(data)) {
      this.droppedSpawns += 1;
      return false;
    }
    this.activeParticles += 1;
    return true;
  }

  private setDirection(direction: Vector3Like): boolean {
    this.scratchDirection.set(direction.x, direction.y, direction.z);
    if (
      !Number.isFinite(this.scratchDirection.x) ||
      !Number.isFinite(this.scratchDirection.y) ||
      !Number.isFinite(this.scratchDirection.z) ||
      this.scratchDirection.lengthSq() < 1e-8
    ) return false;
    this.scratchDirection.normalize();
    return true;
  }

  private randomHemisphere(normal: THREE.Vector3, target: THREE.Vector3): void {
    target.set(this.random() * 2 - 1, this.random() * 2 - 1, this.random() * 2 - 1);
    if (target.lengthSq() < 1e-8) target.copy(normal);
    target.normalize();
    if (target.dot(normal) < 0) target.reflect(normal);
    target.addScaledVector(normal, 0.28).normalize();
  }

  private random(): number {
    this.randomState = (Math.imul(this.randomState, 1664525) + 1013904223) >>> 0;
    return this.randomState / 0x100000000;
  }
}
