import * as THREE from "three";
import {
  getEnvironmentalObjectBounds,
  type EnvironmentalObjectSnapshot,
  type EnvironmentalObjectKind
} from "../../../shared/environment.js";
import type { ArenaAabb } from "../../../shared/arenaGeometry.js";

export class DestructibleObject {
  readonly root = new THREE.Group();
  readonly id: string;
  readonly kind: EnvironmentalObjectKind;
  private snapshotValue: EnvironmentalObjectSnapshot;
  private readonly materials = new Set<THREE.MeshStandardMaterial>();
  private readonly baseColors = new Map<THREE.MeshStandardMaterial, THREE.Color>();
  private flashUntil = 0;

  constructor(snapshot: EnvironmentalObjectSnapshot) {
    this.id = snapshot.id;
    this.kind = snapshot.kind;
    this.snapshotValue = { ...snapshot };
    this.buildVisual(snapshot);
    this.applySnapshot(snapshot);
  }

  get snapshot(): EnvironmentalObjectSnapshot {
    return { ...this.snapshotValue };
  }

  get position(): THREE.Vector3 {
    return this.root.position;
  }

  getBounds(): ArenaAabb | null {
    if (this.snapshotValue.destroyed) return null;
    return getEnvironmentalObjectBounds(this.snapshotValue);
  }

  updateSnapshot(snapshot: EnvironmentalObjectSnapshot): boolean {
    const collisionChanged = this.snapshotValue.destroyed !== snapshot.destroyed;
    this.snapshotValue = { ...snapshot };
    this.applySnapshot(snapshot);
    return collisionChanged;
  }

  flash(): void {
    this.flashUntil = performance.now() + 180;
  }

  updateEffects(now: number): void {
    const healthRatio = this.snapshotValue.maxHealth > 0
      ? this.snapshotValue.health / this.snapshotValue.maxHealth
      : 0;
    const lowHealth = this.kind === "barrel" && healthRatio < 0.35;
    for (const material of this.materials) {
      material.emissive.setHex(lowHealth ? 0x7d2108 : 0x5a3215);
      material.emissiveIntensity = now < this.flashUntil ? 0.48 : (lowHealth ? 0.35 : 0);
    }
  }

  dispose(): void {
    this.root.traverse((object) => {
      const mesh = object as THREE.Mesh;
      if (mesh.geometry) mesh.geometry.dispose();
    });
    for (const material of this.materials) material.dispose();
    this.materials.clear();
    this.baseColors.clear();
  }

  private material(color: number, metalness: number, roughness: number): THREE.MeshStandardMaterial {
    const material = new THREE.MeshStandardMaterial({ color, metalness, roughness });
    this.materials.add(material);
    this.baseColors.set(material, new THREE.Color(color));
    return material;
  }

  private addBox(
    parent: THREE.Object3D,
    size: [number, number, number],
    position: [number, number, number],
    material: THREE.Material
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.position.set(...position);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  private buildVisual(snapshot: EnvironmentalObjectSnapshot): void {
    const width = snapshot.halfX * 2;
    const height = snapshot.halfY * 2;
    const depth = snapshot.halfZ * 2;
    this.root.position.set(snapshot.x, snapshot.y, snapshot.z);

    if (snapshot.kind === "crate") {
      const wood = this.material(0x8a5b36, 0.08, 0.88);
      const darkWood = this.material(0x4e3322, 0.06, 0.92);
      const metal = this.material(0x59646a, 0.78, 0.34);
      this.addBox(this.root, [width, height, depth], [0, 0, 0], wood);
      for (const side of [-1, 1]) {
        this.addBox(this.root, [width * 0.94, height * 0.12, 0.045], [0, side * height * 0.27, -depth * 0.51], darkWood);
        this.addBox(this.root, [0.07, height * 0.92, 0.05], [side * width * 0.34, 0, -depth * 0.52], darkWood);
        this.addBox(this.root, [width * 0.94, 0.055, 0.06], [0, side * height * 0.46, -depth * 0.52], metal);
      }
      for (const side of [-1, 1]) {
        this.addBox(this.root, [0.055, height * 0.92, depth * 0.94], [side * width * 0.46, 0, 0], darkWood);
      }
      const braceA = this.addBox(this.root, [width * 0.78, 0.075, 0.055], [0, 0, -depth * 0.54], metal);
      braceA.rotation.z = 0.52;
      const braceB = braceA.clone();
      braceB.rotation.z = -0.52;
      this.root.add(braceB);
    } else if (snapshot.kind === "barrel") {
      const radius = Math.min(snapshot.halfX, snapshot.halfZ);
      const steel = this.material(0x46535a, 0.72, 0.42);
      const darkSteel = this.material(0x1c282e, 0.76, 0.48);
      const hazard = this.material(0xc66b2b, 0.34, 0.56);
      const body = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.94, radius, height, 20), steel);
      body.castShadow = true;
      body.receiveShadow = true;
      this.root.add(body);
      for (const y of [-height * 0.29, height * 0.29]) {
        const band = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.98, 0.045, 8, 24), darkSteel);
        band.rotation.x = Math.PI / 2;
        band.position.y = y;
        band.castShadow = true;
        this.root.add(band);
      }
      const lid = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.92, radius * 0.92, 0.045, 20), darkSteel);
      lid.position.y = height * 0.49;
      this.root.add(lid);
      const stripe = new THREE.Mesh(new THREE.TorusGeometry(radius * 0.78, 0.035, 8, 24), hazard);
      stripe.rotation.x = Math.PI / 2;
      stripe.position.y = height * 0.04;
      this.root.add(stripe);
    } else {
      const concrete = this.material(0x53616a, 0.28, 0.78);
      const edge = this.material(0x26343b, 0.72, 0.42);
      this.addBox(this.root, [width, height, depth], [0, 0, 0], concrete);
      for (const y of [-height * 0.34, height * 0.34]) {
        this.addBox(this.root, [width * 1.04, 0.075, depth * 1.08], [0, y, 0], edge);
      }
      this.addBox(this.root, [width * 0.72, 0.09, depth * 1.1], [0, 0, 0], edge);
    }
  }

  private applySnapshot(snapshot: EnvironmentalObjectSnapshot): void {
    this.root.visible = !snapshot.destroyed;
    this.root.position.set(snapshot.x, snapshot.y, snapshot.z);
    const healthRatio = snapshot.maxHealth > 0 ? snapshot.health / snapshot.maxHealth : 0;
    const damageBlend = 1 - Math.max(0, Math.min(1, healthRatio));
    for (const material of this.materials) {
      const base = this.baseColors.get(material);
      if (base) material.color.copy(base).lerp(new THREE.Color(0x251d19), damageBlend * 0.38);
      material.emissive.setHex(snapshot.kind === "barrel" && healthRatio < 0.35 ? 0x7d2108 : 0x000000);
      material.emissiveIntensity = snapshot.kind === "barrel" && healthRatio < 0.35 ? 0.35 : 0;
    }
  }
}
