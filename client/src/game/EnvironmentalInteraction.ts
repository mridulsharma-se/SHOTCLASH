import * as THREE from "three";
import {
  createEnvironmentalObjectSnapshot,
  getEnvironmentalObjectDefinitions,
  type EnvironmentalExplosion,
  type EnvironmentalObjectSnapshot
} from "../../../shared/environment.js";
import type { ArenaMapId } from "../../../shared/gameConfig.js";
import type { ArenaAabb } from "../../../shared/arenaGeometry.js";
import { DestructibleObject } from "./DestructibleObject.js";

interface DebrisPiece {
  mesh: THREE.Mesh;
  velocity: THREE.Vector3;
  angularVelocity: THREE.Vector3;
  expiresAt: number;
}

interface BurstEffect {
  mesh: THREE.Mesh;
  expiresAt: number;
  duration: number;
}

export class EnvironmentalInteraction {
  private scene: THREE.Scene | null = null;
  private readonly objects = new Map<string, DestructibleObject>();
  private readonly debris: DebrisPiece[] = [];
  private readonly bursts: BurstEffect[] = [];

  build(scene: THREE.Scene, mapId: ArenaMapId): void {
    this.scene = scene;
    this.sync(getEnvironmentalObjectDefinitions(mapId).map(createEnvironmentalObjectSnapshot));
  }

  sync(snapshots: readonly EnvironmentalObjectSnapshot[]): boolean {
    let collisionChanged = false;
    const present = new Set<string>();
    for (const snapshot of snapshots) {
      present.add(snapshot.id);
      let object = this.objects.get(snapshot.id);
      if (!object) {
        object = new DestructibleObject(snapshot);
        this.objects.set(snapshot.id, object);
        this.scene?.add(object.root);
        collisionChanged = !snapshot.destroyed || collisionChanged;
        continue;
      }
      const wasDestroyed = object.snapshot.destroyed;
      if (object.updateSnapshot(snapshot)) {
        collisionChanged = true;
        if (!wasDestroyed && snapshot.destroyed) this.spawnDebris(object);
      }
    }
    for (const [id, object] of this.objects) {
      if (present.has(id)) continue;
      this.scene?.remove(object.root);
      object.dispose();
      this.objects.delete(id);
      collisionChanged = true;
    }
    return collisionChanged;
  }

  getCollisionBlockers(): ArenaAabb[] {
    const blockers: ArenaAabb[] = [];
    for (const object of this.objects.values()) {
      const bounds = object.getBounds();
      if (bounds) blockers.push(bounds);
    }
    return blockers;
  }

  playImpact(id: string, damage: number): void {
    const object = this.objects.get(id);
    if (!object || object.snapshot.destroyed) return;
    object.flash();
    this.spawnParticles(
      object.position.clone().add(new THREE.Vector3(0, 0.12, 0)),
      object.kind === "barrel" ? 0xffa04a : 0xd5a16b,
      Math.max(3, Math.min(8, Math.ceil(damage / 12)))
    );
  }

  playExplosion(event: EnvironmentalExplosion): void {
    if (!this.scene) return;
    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.55, 14, 12),
      new THREE.MeshBasicMaterial({ color: 0xff9a43, transparent: true, opacity: 0.72, depthWrite: false })
    );
    flash.position.set(event.x, event.y, event.z);
    this.scene.add(flash);
    this.bursts.push({ mesh: flash, expiresAt: performance.now() + 520, duration: 520 });
    this.spawnParticles(new THREE.Vector3(event.x, event.y, event.z), 0xff8b3d, 18, event.radius * 0.62);
  }

  update(delta: number): void {
    const now = performance.now();
    for (const object of this.objects.values()) object.updateEffects(now);
    for (let index = this.debris.length - 1; index >= 0; index -= 1) {
      const piece = this.debris[index]!;
      piece.velocity.y -= 9.8 * delta;
      piece.mesh.position.addScaledVector(piece.velocity, delta);
      piece.mesh.rotation.x += piece.angularVelocity.x * delta;
      piece.mesh.rotation.y += piece.angularVelocity.y * delta;
      piece.mesh.rotation.z += piece.angularVelocity.z * delta;
      if (piece.mesh.position.y < 0.06) {
        piece.mesh.position.y = 0.06;
        piece.velocity.y = Math.abs(piece.velocity.y) * 0.22;
        piece.velocity.x *= 0.72;
        piece.velocity.z *= 0.72;
      }
      if (now >= piece.expiresAt) {
        this.scene?.remove(piece.mesh);
        piece.mesh.geometry.dispose();
        (piece.mesh.material as THREE.Material).dispose();
        this.debris.splice(index, 1);
      }
    }

    for (let index = this.bursts.length - 1; index >= 0; index -= 1) {
      const burst = this.bursts[index]!;
      const remaining = Math.max(0, (burst.expiresAt - now) / burst.duration);
      burst.mesh.scale.setScalar(1 + (1 - remaining) * 4.5);
      const material = burst.mesh.material as THREE.MeshBasicMaterial;
      material.opacity = remaining * 0.72;
      if (now >= burst.expiresAt) {
        this.scene?.remove(burst.mesh);
        burst.mesh.geometry.dispose();
        material.dispose();
        this.bursts.splice(index, 1);
      }
    }
  }

  dispose(): void {
    for (const object of this.objects.values()) {
      this.scene?.remove(object.root);
      object.dispose();
    }
    this.objects.clear();
    for (const piece of this.debris) {
      this.scene?.remove(piece.mesh);
      piece.mesh.geometry.dispose();
      (piece.mesh.material as THREE.Material).dispose();
    }
    this.debris.length = 0;
    for (const burst of this.bursts) {
      this.scene?.remove(burst.mesh);
      burst.mesh.geometry.dispose();
      (burst.mesh.material as THREE.Material).dispose();
    }
    this.bursts.length = 0;
    this.scene = null;
  }

  private spawnDebris(object: DestructibleObject): void {
    const origin = object.position.clone();
    const color = object.kind === "crate" ? 0x8a5b36 : object.kind === "barrel" ? 0x68757a : 0x53616a;
    this.spawnParticles(origin, color, object.kind === "cover" ? 10 : 7, 1.8);
  }

  private spawnParticles(origin: THREE.Vector3, color: number, count: number, spread = 1.25): void {
    if (!this.scene) return;
    const materialColor = new THREE.Color(color);
    for (let index = 0; index < count; index += 1) {
      const size = 0.07 + Math.random() * 0.12;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(size, size * (0.65 + Math.random() * 0.6), size),
        new THREE.MeshStandardMaterial({ color: materialColor, roughness: 0.82, metalness: 0.16 })
      );
      mesh.position.copy(origin);
      mesh.castShadow = true;
      this.scene.add(mesh);
      const velocity = new THREE.Vector3(
        (Math.random() - 0.5) * spread * 3,
        0.8 + Math.random() * spread * 2,
        (Math.random() - 0.5) * spread * 3
      );
      const angularVelocity = new THREE.Vector3(
        (Math.random() - 0.5) * 12,
        (Math.random() - 0.5) * 12,
        (Math.random() - 0.5) * 12
      );
      this.debris.push({
        mesh,
        velocity,
        angularVelocity,
        expiresAt: performance.now() + 900 + Math.random() * 500
      });
    }
  }
}
