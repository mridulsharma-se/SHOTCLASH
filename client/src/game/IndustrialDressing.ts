import * as THREE from "three";
import type { ArenaMapId } from "../../../shared/gameConfig.js";

export interface IndustrialMaterials {
  floor: THREE.MeshStandardMaterial;
  concrete: THREE.MeshStandardMaterial;
  darkConcrete: THREE.MeshStandardMaterial;
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function makeCanvasTexture(
  width: number,
  height: number,
  draw: (context: CanvasRenderingContext2D) => void,
  repeatX: number,
  repeatY: number
): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (context) draw(context);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.anisotropy = 8;
  return texture;
}

function createFloorTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(512, 512, (context) => {
    const random = seededRandom(41027);
    const base = context.createLinearGradient(0, 0, 512, 512);
    base.addColorStop(0, "#747c79");
    base.addColorStop(0.48, "#626b69");
    base.addColorStop(1, "#596260");
    context.fillStyle = base;
    context.fillRect(0, 0, 512, 512);

    // Faint slab joints and old saw-cut expansion seams.
    for (const offset of [0, 256, 511]) {
      context.strokeStyle = "rgba(15,22,23,.28)";
      context.lineWidth = 3;
      context.beginPath();
      context.moveTo(offset, 0);
      context.lineTo(offset, 512);
      context.moveTo(0, offset);
      context.lineTo(512, offset);
      context.stroke();
      context.strokeStyle = "rgba(205,211,204,.13)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(offset + 4, 0);
      context.lineTo(offset + 4, 512);
      context.moveTo(0, offset + 4);
      context.lineTo(512, offset + 4);
      context.stroke();
    }

    // Old oil and hydraulic-fluid marks, kept low contrast for clean sightlines.
    for (let index = 0; index < 24; index += 1) {
      const x = random() * 512;
      const y = random() * 512;
      const radius = 8 + random() * 30;
      const stain = context.createRadialGradient(x, y, 1, x, y, radius);
      stain.addColorStop(0, "rgba(18,25,24,.25)");
      stain.addColorStop(0.55, "rgba(25,31,29,.14)");
      stain.addColorStop(1, "rgba(25,31,29,0)");
      context.fillStyle = stain;
      context.beginPath();
      context.ellipse(x, y, radius * (1.3 + random() * 0.6), radius * 0.55, random() * Math.PI, 0, Math.PI * 2);
      context.fill();
    }

    // Faded paired tyre tracks and dragged equipment scuffs.
    for (let track = 0; track < 5; track += 1) {
      const x = random() * 430 + 20;
      const y = random() * 420 + 30;
      const drift = (random() - 0.5) * 90;
      context.strokeStyle = "rgba(22,29,29,.16)";
      context.lineWidth = 5 + random() * 4;
      context.beginPath();
      context.moveTo(x, y);
      context.bezierCurveTo(x + drift * 0.25, y + 34, x + drift, y + 78, x + drift * 0.7, y + 124);
      context.stroke();
      context.strokeStyle = "rgba(192,199,191,.07)";
      context.lineWidth = 1.2;
      context.beginPath();
      context.moveTo(x + 5, y);
      context.bezierCurveTo(x + drift * 0.25 + 5, y + 34, x + drift + 5, y + 78, x + drift * 0.7 + 5, y + 124);
      context.stroke();
    }

    // Hairline concrete cracks with occasional branching.
    for (let crack = 0; crack < 34; crack += 1) {
      let x = random() * 512;
      let y = random() * 512;
      context.strokeStyle = "rgba(25,31,31,.34)";
      context.lineWidth = 0.7 + random() * 0.8;
      context.beginPath();
      context.moveTo(x, y);
      for (let segment = 0; segment < 5; segment += 1) {
        x += (random() - 0.5) * 22;
        y += 3 + random() * 13;
        context.lineTo(x, y);
      }
      context.stroke();
      if (crack % 3 === 0) {
        context.strokeStyle = "rgba(211,215,205,.16)";
        context.lineWidth = 0.7;
        context.beginPath();
        context.moveTo(x - 5, y - 14);
        context.lineTo(x - 12 - random() * 8, y - 4);
        context.stroke();
      }
    }

    // Water tide marks, aggregate and embedded grit.
    for (let index = 0; index < 18; index += 1) {
      const x = random() * 512;
      const y = random() * 512;
      const radius = 12 + random() * 24;
      context.strokeStyle = "rgba(176,194,190,.08)";
      context.lineWidth = 2 + random() * 2;
      context.beginPath();
      context.ellipse(x, y, radius * 1.6, radius * 0.45, random() * Math.PI, 0, Math.PI * 2);
      context.stroke();
    }
    for (let index = 0; index < 3600; index += 1) {
      const shade = random() > 0.52 ? 232 : 15;
      const alpha = 0.025 + random() * 0.09;
      context.fillStyle = "rgba(" + shade + "," + shade + "," + shade + "," + alpha.toFixed(3) + ")";
      context.fillRect(random() * 512, random() * 512, 1 + random() * 2.5, 1 + random() * 2);
    }
  }, 5, 5);
}

function createWallTexture(baseColor = "#727b78", seed = 90210): THREE.CanvasTexture {
  return makeCanvasTexture(512, 512, (context) => {
    const random = seededRandom(seed);
    const base = context.createLinearGradient(0, 0, 512, 0);
    base.addColorStop(0, baseColor);
    base.addColorStop(0.5, "#7d8580");
    base.addColorStop(1, baseColor);
    context.fillStyle = base;
    context.fillRect(0, 0, 512, 512);

    // Subtle formwork bands, pour joints and concrete panel edges.
    for (const y of [4, 254, 508]) {
      context.fillStyle = "rgba(24,32,31,.19)";
      context.fillRect(0, y, 512, 3);
      context.fillStyle = "rgba(220,224,213,.12)";
      context.fillRect(0, y + 4, 512, 1);
    }
    for (const x of [4, 256, 508]) {
      context.fillStyle = "rgba(24,32,31,.14)";
      context.fillRect(x, 0, 2, 512);
      context.fillStyle = "rgba(220,224,213,.1)";
      context.fillRect(x + 3, 0, 1, 512);
    }

    // Rain streaks and old mineral deposits beneath roof joints.
    for (let index = 0; index < 54; index += 1) {
      const x = random() * 512;
      const y = random() * 170;
      const length = 34 + random() * 220;
      const width = 2 + random() * 8;
      const stain = context.createLinearGradient(x, y, x + width, y + length);
      stain.addColorStop(0, "rgba(35,44,42,.16)");
      stain.addColorStop(1, "rgba(35,44,42,0)");
      context.fillStyle = stain;
      context.fillRect(x, y, width, length);
    }

    // Fine cracks and chips; the contrast is intentionally restrained.
    for (let index = 0; index < 26; index += 1) {
      let x = random() * 512;
      let y = random() * 512;
      context.strokeStyle = "rgba(29,36,35,.31)";
      context.lineWidth = 0.7 + random() * 0.8;
      context.beginPath();
      context.moveTo(x, y);
      for (let segment = 0; segment < 4; segment += 1) {
        x += (random() - 0.5) * 18;
        y += 5 + random() * 15;
        context.lineTo(x, y);
      }
      context.stroke();
    }
    for (let index = 0; index < 110; index += 1) {
      const x = random() * 512;
      const y = random() * 512;
      context.fillStyle = random() > 0.5 ? "rgba(226,226,214,.12)" : "rgba(25,31,30,.13)";
      context.fillRect(x, y, 1 + random() * 4, 1 + random() * 7);
    }

    // Aggregate flecks and weathered patches.
    for (let index = 0; index < 3200; index += 1) {
      const shade = random() > 0.5 ? 238 : 18;
      const alpha = 0.018 + random() * 0.075;
      context.fillStyle = "rgba(" + shade + "," + shade + "," + shade + "," + alpha.toFixed(3) + ")";
      context.fillRect(random() * 512, random() * 512, 1 + random() * 2, 1 + random() * 3);
    }
  }, 2, 2);
}

function createReliefTexture(seed: number, surface: "floor" | "wall"): THREE.CanvasTexture {
  const texture = makeCanvasTexture(512, 512, (context) => {
    const random = seededRandom(seed);
    context.fillStyle = "#b5b5b5";
    context.fillRect(0, 0, 512, 512);

    for (let index = 0; index < 4600; index += 1) {
      const shade = Math.round(112 + random() * 132);
      const alpha = 0.08 + random() * 0.32;
      context.fillStyle = "rgba(" + shade + "," + shade + "," + shade + "," + alpha.toFixed(2) + ")";
      const width = surface === "floor" ? 1 + random() * 5 : 1 + random() * 3;
      const height = surface === "floor" ? 1 + random() * 2 : 2 + random() * 8;
      context.fillRect(random() * 512, random() * 512, width, height);
    }

    context.strokeStyle = "rgba(35,42,44,.22)";
    context.lineWidth = 1;
    const marks = surface === "floor" ? 52 : 30;
    for (let index = 0; index < marks; index += 1) {
      const x = random() * 512;
      const y = random() * 512;
      context.beginPath();
      context.moveTo(x, y);
      if (surface === "floor") {
        context.lineTo(x + (random() - 0.5) * 52, y + (random() - 0.5) * 12);
      } else {
        context.lineTo(x + (random() - 0.5) * 5, y + 12 + random() * 54);
      }
      context.stroke();
    }

    if (surface === "floor") {
      for (let index = 0; index < 18; index += 1) {
        const x = random() * 512;
        const y = random() * 512;
        const radius = 5 + random() * 18;
        context.fillStyle = "rgba(60,65,65,.12)";
        context.beginPath();
        context.ellipse(x, y, radius * 1.6, radius * 0.55, random() * Math.PI, 0, Math.PI * 2);
        context.fill();
      }
    } else {
      for (let index = 0; index < 46; index += 1) {
        const x = random() * 512;
        const y = random() * 420;
        context.fillStyle = "rgba(55,62,64,.14)";
        context.fillRect(x, y, 1 + random() * 3, 24 + random() * 58);
      }
    }
  }, 4, 4);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

function createBrushedMetalTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(512, 256, (context) => {
    const random = seededRandom(70119);
    const base = context.createLinearGradient(0, 0, 0, 256);
    base.addColorStop(0, "#879397");
    base.addColorStop(0.48, "#647176");
    base.addColorStop(1, "#4e5b60");
    context.fillStyle = base;
    context.fillRect(0, 0, 512, 256);

    // Fine horizontal mill grain and directional abrasion.
    for (let line = 0; line < 520; line += 1) {
      const y = random() * 256;
      const light = random() > 0.5;
      context.strokeStyle = light
        ? "rgba(235,241,238," + (0.018 + random() * 0.065).toFixed(3) + ")"
        : "rgba(12,20,23," + (0.025 + random() * 0.075).toFixed(3) + ")";
      context.lineWidth = 0.5 + random() * 0.8;
      context.beginPath();
      context.moveTo(random() * 22, y);
      context.lineTo(512 - random() * 22, y + (random() - 0.5) * 2);
      context.stroke();
    }

    // Scratches, worn edges and restrained rust bleeding around joints.
    for (let index = 0; index < 95; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.strokeStyle = random() > 0.5 ? "rgba(224,230,225,.28)" : "rgba(22,28,28,.35)";
      context.lineWidth = 0.6 + random() * 1.4;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + 4 + random() * 30, y + (random() - 0.5) * 3);
      context.stroke();
    }
    for (let index = 0; index < 22; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.fillStyle = "rgba(123,67,40,.18)";
      context.beginPath();
      context.ellipse(x, y, 3 + random() * 9, 2 + random() * 5, random() * Math.PI, 0, Math.PI * 2);
      context.fill();
    }

    for (const x of [8, 252, 504]) {
      context.fillStyle = "rgba(17,25,27,.42)";
      context.fillRect(x, 0, 2, 256);
      context.fillStyle = "rgba(228,234,230,.19)";
      context.fillRect(x + 3, 0, 1, 256);
    }
    for (let index = 0; index < 24; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.fillStyle = "rgba(17,25,29,.55)";
      context.beginPath();
      context.arc(x, y, 2.1, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "rgba(235,241,237,.5)";
      context.beginPath();
      context.arc(x - 0.7, y - 0.7, 0.75, 0, Math.PI * 2);
      context.fill();
    }
  }, 2, 1);
}

function createContainerSurfaceTexture(seed: number, baseColor: string): THREE.CanvasTexture {
  return makeCanvasTexture(512, 256, (context) => {
    const random = seededRandom(seed);
    const base = context.createLinearGradient(0, 0, 512, 0);
    base.addColorStop(0, "#293238");
    base.addColorStop(0.08, baseColor);
    base.addColorStop(0.5, baseColor);
    base.addColorStop(0.94, baseColor);
    base.addColorStop(1, "#252f34");
    context.fillStyle = base;
    context.fillRect(0, 0, 512, 256);

    // Subtle corrugation shading complements the existing raised ribs.
    for (let x = 0; x <= 512; x += 16) {
      context.fillStyle = "rgba(12,19,22,.13)";
      context.fillRect(x, 0, 2, 256);
      context.fillStyle = "rgba(235,229,210,.075)";
      context.fillRect(x + 3, 0, 2, 256);
    }

    // Oxidation streaks, paint loss and long handling scratches.
    for (let index = 0; index < 42; index += 1) {
      const x = random() * 512;
      const y = random() * 210;
      const length = 18 + random() * 76;
      const rust = context.createLinearGradient(x, y, x + 2, y + length);
      rust.addColorStop(0, "rgba(133,76,43,.34)");
      rust.addColorStop(1, "rgba(133,76,43,0)");
      context.fillStyle = rust;
      context.fillRect(x, y, 1 + random() * 3, length);
    }
    for (let index = 0; index < 150; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.strokeStyle = random() > 0.48 ? "rgba(224,222,203,.22)" : "rgba(17,25,28,.32)";
      context.lineWidth = 0.5 + random() * 1.5;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + 3 + random() * 36, y + (random() - 0.5) * 4);
      context.stroke();
    }
    for (let index = 0; index < 125; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.fillStyle = random() > 0.5 ? "rgba(190,183,158,.19)" : "rgba(29,37,39,.25)";
      context.fillRect(x, y, 1 + random() * 5, 1 + random() * 3);
    }

    context.fillStyle = "rgba(18,25,28,.3)";
    context.fillRect(0, 0, 512, 5);
    context.fillRect(0, 251, 512, 5);
    context.fillStyle = "rgba(225,218,194,.1)";
    context.fillRect(0, 7, 512, 1);
    context.fillRect(0, 248, 512, 1);
  }, 1, 1);
}

function createContainerReliefTexture(seed: number): THREE.CanvasTexture {
  const texture = makeCanvasTexture(512, 256, (context) => {
    const random = seededRandom(seed);
    context.fillStyle = "#929292";
    context.fillRect(0, 0, 512, 256);
    for (let x = 0; x <= 512; x += 16) {
      context.fillStyle = "rgba(35,35,35,.32)";
      context.fillRect(x, 0, 3, 256);
      context.fillStyle = "rgba(245,245,245,.24)";
      context.fillRect(x + 4, 0, 3, 256);
    }
    for (let index = 0; index < 900; index += 1) {
      const shade = Math.round(92 + random() * 145);
      context.fillStyle = "rgba(" + shade + "," + shade + "," + shade + "," + (0.08 + random() * 0.24).toFixed(2) + ")";
      context.fillRect(random() * 512, random() * 256, 1 + random() * 4, 1 + random() * 3);
    }
    for (let index = 0; index < 65; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.strokeStyle = "rgba(45,45,45,.25)";
      context.lineWidth = 0.7;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + 4 + random() * 28, y + (random() - 0.5) * 3);
      context.stroke();
    }
  }, 1, 1);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

function createContainerDoorTexture(seed: number, baseColor: string): THREE.CanvasTexture {
  return makeCanvasTexture(512, 256, (context) => {
    const random = seededRandom(seed);
    context.fillStyle = baseColor;
    context.fillRect(0, 0, 512, 256);
    context.fillStyle = "rgba(12,19,22,.24)";
    context.fillRect(0, 0, 12, 256);
    context.fillRect(500, 0, 12, 256);

    // Two heavy door leaves with pressed ribs and inset locking channels.
    context.fillStyle = "rgba(16,24,27,.2)";
    context.fillRect(254, 0, 4, 256);
    context.fillStyle = "rgba(226,222,204,.14)";
    context.fillRect(249, 0, 2, 256);
    for (let x = 18; x < 500; x += 22) {
      context.fillStyle = "rgba(10,18,21,.18)";
      context.fillRect(x, 0, 3, 256);
      context.fillStyle = "rgba(230,228,210,.12)";
      context.fillRect(x + 4, 0, 2, 256);
    }
    for (const y of [24, 232]) {
      context.fillStyle = "rgba(20,27,29,.42)";
      context.fillRect(0, y, 512, 4);
      context.fillStyle = "rgba(230,226,208,.16)";
      context.fillRect(0, y + 5, 512, 1);
    }

    // Worn hazard paint at the door sill and header.
    for (let x = -20; x < 540; x += 30) {
      context.fillStyle = "rgba(229,170,67,.68)";
      context.beginPath();
      context.moveTo(x, 8);
      context.lineTo(x + 13, 8);
      context.lineTo(x + 2, 26);
      context.lineTo(x - 11, 26);
      context.closePath();
      context.fill();
      context.beginPath();
      context.moveTo(x, 230);
      context.lineTo(x + 13, 230);
      context.lineTo(x + 2, 248);
      context.lineTo(x - 11, 248);
      context.closePath();
      context.fill();
    }

    context.fillStyle = "rgba(16,24,27,.68)";
    context.beginPath();
    context.moveTo(438, 48);
    context.lineTo(470, 105);
    context.lineTo(406, 105);
    context.closePath();
    context.fill();
    context.fillStyle = "#e8b65d";
    context.font = "900 43px monospace";
    context.fillText("!", 431, 91);
    context.fillStyle = "rgba(238,233,216,.78)";
    context.font = "700 13px monospace";
    context.fillText("LOCK / SEAL", 330, 132);

    for (let index = 0; index < 58; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      const length = 10 + random() * 54;
      context.strokeStyle = random() > 0.5 ? "rgba(119,66,39,.32)" : "rgba(229,225,207,.19)";
      context.lineWidth = 0.7 + random() * 1.4;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + (random() - 0.5) * 3, y + length);
      context.stroke();
    }
    context.fillStyle = "rgba(20,28,30,.32)";
    context.fillRect(22, 38, 5, 180);
    context.fillRect(485, 38, 5, 180);
  }, 1, 1);
}

function makeSafetyStencilTexture(title: string, subtitle: string): THREE.CanvasTexture {
  return makeCanvasTexture(512, 160, (context) => {
    context.fillStyle = "#172329";
    context.fillRect(0, 0, 512, 160);
    context.strokeStyle = "rgba(210,221,217,.62)";
    context.lineWidth = 4;
    context.strokeRect(5, 5, 502, 150);
    context.fillStyle = "#e5ae52";
    context.fillRect(14, 14, 7, 132);
    context.fillStyle = "#e5ae52";
    context.beginPath();
    context.moveTo(58, 28);
    context.lineTo(100, 112);
    context.lineTo(16, 112);
    context.closePath();
    context.fill();
    context.fillStyle = "#18232a";
    context.font = "900 58px monospace";
    context.fillText("!", 47, 94);
    context.font = "900 29px monospace";
    context.fillStyle = "#edf0e9";
    context.fillText(title, 120, 66);
    context.font = "700 16px monospace";
    context.fillStyle = "#aab9b8";
    context.fillText(subtitle, 121, 101);
    context.fillStyle = "#e97837";
    context.fillRect(120, 120, 84, 4);
    context.fillStyle = "#55b8d7";
    context.fillRect(210, 120, 42, 4);
    context.fillStyle = "rgba(235,239,230,.55)";
    for (let index = 0; index < 24; index += 1) {
      context.fillRect(420 + index * 3, 28, index % 4 === 0 ? 2 : 1, 80);
    }
  }, 1, 1);
}

function makeContainerMarkingTexture(code: string): THREE.CanvasTexture {
  return makeCanvasTexture(512, 128, (context) => {
    context.fillStyle = "#d9d6c7";
    context.fillRect(0, 0, 512, 128);
    context.fillStyle = "#243039";
    context.fillRect(0, 0, 512, 13);
    context.fillRect(0, 116, 512, 12);
    context.fillStyle = "#e97837";
    context.fillRect(12, 20, 5, 84);
    context.font = "900 27px monospace";
    context.fillStyle = "#1d292f";
    context.fillText("SHOTCLASH FREIGHT", 28, 48);
    context.font = "900 25px monospace";
    context.fillText(code, 28, 80);
    context.font = "700 13px monospace";
    context.fillStyle = "#48575d";
    context.fillText("MAX GROSS 30,480 KG  /  TARE 3,860 KG", 28, 101);
    context.fillStyle = "#243039";
    for (let index = 0; index < 28; index += 1) {
      const width = index % 4 === 0 ? 4 : 2;
      context.fillRect(420 + index * 2.7, 25, width, 72);
    }
  }, 1, 1);
}

interface BoxInstance {
  position: [number, number, number];
  rotation?: [number, number, number];
}

interface PlaneInstance {
  size: [number, number];
  position: [number, number, number];
  rotation?: [number, number, number];
}

function addInstancedPlanes(
  scene: THREE.Scene,
  geometry: THREE.BufferGeometry,
  material: THREE.Material,
  instances: PlaneInstance[]
): void {
  if (instances.length === 0) return;
  const mesh = new THREE.InstancedMesh(geometry, material, instances.length);
  const transform = new THREE.Object3D();
  instances.forEach((instance, index) => {
    transform.position.set(...instance.position);
    transform.rotation.set(...(instance.rotation ?? [0, 0, 0]));
    transform.scale.set(instance.size[0], instance.size[1], 1);
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  scene.add(mesh);
}

function addInstancedBoxes(
  scene: THREE.Scene,
  size: [number, number, number],
  material: THREE.Material,
  instances: BoxInstance[]
): void {
  if (instances.length === 0) return;
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(...size), material, instances.length);
  const transform = new THREE.Object3D();
  instances.forEach((instance, index) => {
    transform.position.set(...instance.position);
    transform.rotation.set(...(instance.rotation ?? [0, 0, 0]));
    transform.updateMatrix();
    mesh.setMatrixAt(index, transform.matrix);
  });
  mesh.instanceMatrix.needsUpdate = true;
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  scene.add(mesh);
}

export function createIndustrialMaterials(): IndustrialMaterials {
  const floorMap = createFloorTexture();
  const wallMap = createWallTexture("#727b78", 90210);
  const darkWallMap = createWallTexture("#535f60", 90212);
  const floorRelief = createReliefTexture(41028, "floor");
  const wallRelief = createReliefTexture(90211, "wall");
  const darkWallRelief = createReliefTexture(90213, "wall");

  return {
    floor: new THREE.MeshStandardMaterial({
      color: 0xd0d4cf,
      map: floorMap,
      roughnessMap: floorRelief,
      bumpMap: floorRelief,
      bumpScale: 0.038,
      roughness: 0.98,
      metalness: 0.025
    }),
    concrete: new THREE.MeshStandardMaterial({
      color: 0xd1d1c7,
      map: wallMap,
      roughnessMap: wallRelief,
      bumpMap: wallRelief,
      bumpScale: 0.034,
      roughness: 0.96,
      metalness: 0.025
    }),
    darkConcrete: new THREE.MeshStandardMaterial({
      color: 0xc4c8c2,
      map: darkWallMap,
      roughnessMap: darkWallRelief,
      bumpMap: darkWallRelief,
      bumpScale: 0.038,
      roughness: 0.98,
      metalness: 0.035
    })
  };
}

function makeSignTexture(mapId: ArenaMapId): THREE.CanvasTexture {
  const cargo = mapId === "cargo";
  return makeCanvasTexture(768, 192, (context) => {
    context.fillStyle = "#101b22";
    context.fillRect(0, 0, 768, 192);
    context.strokeStyle = "rgba(150,181,193,.62)";
    context.lineWidth = 3;
    context.strokeRect(5, 5, 758, 182);
    context.fillStyle = "#f07835";
    context.fillRect(18, 18, 7, 156);
    context.font = "900 46px monospace";
    context.fillStyle = "#f1f4f4";
    context.fillText(cargo ? "SHOTCLASH // FREIGHT YARD" : "SHOTCLASH // SECTOR 01", 48, 82);
    context.font = "700 19px monospace";
    context.fillStyle = "#9eafb6";
    context.fillText(
      cargo ? "DOCK 02  /  CONTAINER TRANSFER  /  LOAD LIMIT 30T" : "INDUSTRIAL OPERATIONS  /  AUTHORIZED PLAYERS ONLY",
      50,
      127
    );
    context.fillStyle = "#f07835";
    context.fillRect(50, 148, 110, 4);
    context.fillStyle = "#4ca9ce";
    context.fillRect(166, 148, 62, 4);
  }, 1, 1);
}

export function addIndustrialDressing(scene: THREE.Scene, mapId: ArenaMapId): void {
  const brushedMetal = createBrushedMetalTexture();
  const metalRelief = createReliefTexture(70120, "wall");
  const frame = new THREE.MeshStandardMaterial({
    color: 0x52616a, map: brushedMetal, roughnessMap: metalRelief,
    metalness: 0.78, roughness: 0.38
  });
  const darkFrame = new THREE.MeshStandardMaterial({
    color: 0x26343c, map: brushedMetal, roughnessMap: metalRelief,
    metalness: 0.7, roughness: 0.5
  });
  const steel = new THREE.MeshStandardMaterial({
    color: 0x89979c, map: brushedMetal, roughnessMap: metalRelief,
    metalness: 0.82, roughness: 0.32
  });
  const paintedSteel = new THREE.MeshStandardMaterial({
    color: 0x8b9694,
    map: brushedMetal,
    roughnessMap: metalRelief,
    bumpMap: metalRelief,
    bumpScale: 0.014,
    metalness: 0.62,
    roughness: 0.58
  });
  const ventMetal = new THREE.MeshStandardMaterial({
    color: 0x536168,
    map: brushedMetal,
    roughnessMap: metalRelief,
    bumpMap: metalRelief,
    bumpScale: 0.018,
    metalness: 0.74,
    roughness: 0.52
  });
  const rust = new THREE.MeshStandardMaterial({
    color: 0x75472f,
    roughness: 0.94,
    metalness: 0.18
  });
  const orange = new THREE.MeshStandardMaterial({
    color: 0xe97837, emissive: 0x612508, emissiveIntensity: 0.34, metalness: 0.38, roughness: 0.48
  });
  const warning = new THREE.MeshStandardMaterial({
    color: 0xe7b45c, emissive: 0x54310b, emissiveIntensity: 0.18, metalness: 0.24, roughness: 0.58
  });
  const warmLight = new THREE.MeshStandardMaterial({
    color: 0xffd5a4, emissive: 0xff9b55, emissiveIntensity: 1.25, roughness: 0.38,
    toneMapped: false
  });
  const coolLight = new THREE.MeshStandardMaterial({
    color: 0xb6edff, emissive: 0x49b9e8, emissiveIntensity: 1.0, roughness: 0.38,
    toneMapped: false
  });

  const addBox = (
    size: [number, number, number],
    position: [number, number, number],
    material: THREE.Material,
    rotation: [number, number, number] = [0, 0, 0],
    castShadow = false
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.position.set(...position);
    mesh.rotation.set(...rotation);
    mesh.castShadow = castShadow;
    mesh.receiveShadow = true;
    scene.add(mesh);
    return mesh;
  };

  const addPlane = (
    width: number,
    height: number,
    material: THREE.Material,
    position: [number, number, number],
    rotation: [number, number, number] = [0, 0, 0]
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), material);
    mesh.position.set(...position);
    mesh.rotation.set(...rotation);
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    scene.add(mesh);
    return mesh;
  };

  const addCylinderZ = (
    radius: number,
    length: number,
    position: [number, number, number],
    material: THREE.Material
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 14), material);
    mesh.rotation.x = Math.PI / 2;
    mesh.position.set(...position);
    mesh.castShadow = false;
    scene.add(mesh);
    return mesh;
  };

  const addCylinderY = (
    radius: number,
    length: number,
    position: [number, number, number],
    material: THREE.Material
  ): THREE.Mesh => {
    const mesh = new THREE.Mesh(new THREE.CylinderGeometry(radius, radius, length, 12), material);
    mesh.position.set(...position);
    mesh.castShadow = false;
    scene.add(mesh);
    return mesh;
  };

  // Exposed structural columns and wall rails make the perimeter read as a warehouse,
  // rather than a set of plain boundary boxes.
  for (const x of [-29.12, 29.12]) {
    for (const z of [-20, -10, 0, 10, 20]) {
      addBox([0.42, 7.25, 0.62], [x, 3.78, z], frame);
      addBox([0.5, 0.16, 0.72], [x, 0.42, z], darkFrame);
      addBox([0.5, 0.16, 0.72], [x, 7.05, z], darkFrame);
    }
  }
  for (const z of [-29.12, 29.12]) {
    for (const x of [-20, -10, 0, 10, 20]) {
      addBox([0.62, 7.25, 0.42], [x, 3.78, z], frame);
      addBox([0.72, 0.16, 0.5], [x, 0.42, z], darkFrame);
      addBox([0.72, 0.16, 0.5], [x, 7.05, z], darkFrame);
    }
  }

  // Overhead trusses and cable runs create depth above the combat space.
  for (const z of [-22, -8, 8, 22]) {
    addBox([58, 0.22, 0.3], [0, 7.28, z], paintedSteel);
    addBox([58, 0.08, 0.12], [0, 7.12, z], orange);
  }
  for (const x of [-22, -8, 8, 22]) {
    addBox([0.3, 0.22, 58], [x, 7.28, 0], frame);
  }
  for (const x of [-26.5, 26.5]) {
    addCylinderZ(0.11, 56, [x, 6.15, 0], steel);
    addCylinderZ(0.075, 56, [x, 5.78, 0], darkFrame);
  }

  // Ceiling luminaires are emissive meshes; only four point lights are used to
  // keep the arena inexpensive on integrated graphics.
  const fixtures: Array<{ x: number; z: number; cool: boolean }> = [
    { x: -14, z: -15, cool: true },
    { x: 14, z: -15, cool: false },
    { x: -14, z: 15, cool: false },
    { x: 14, z: 15, cool: true },
    { x: 0, z: -2, cool: true }
  ];
  fixtures.forEach((fixture, index) => {
    addBox([3.2, 0.075, 0.55], [fixture.x, 6.98, fixture.z], fixture.cool ? coolLight : warmLight);
    if (index < 4) {
      const light = new THREE.PointLight(fixture.cool ? 0x55bce5 : 0xffa15a, 22, 20, 2);
      light.position.set(fixture.x, 6.65, fixture.z);
      scene.add(light);
    }
  });

  // Recessed wall vents, panel seams and safety markings.
  for (const side of [-1, 1]) {
    for (const z of [-16, 0, 16]) {
      const x = side * 29.34;
      addBox([0.08, 1.08, 2.8], [x, 4.45, z], darkFrame);
      for (let slot = 0; slot < 7; slot += 1) {
        addBox([0.045, 0.055, 2.45], [x + side * 0.055, 4.05 + slot * 0.13, z], steel);
      }
      addBox([0.08, 0.09, 3.05], [x + side * 0.055, 5.02, z], orange);
    }
  }

  for (const side of [-1, 1]) {
    addBox([0.12, 0.09, 54], [side * 29.32, 0.08, 0], warning);
    addBox([54, 0.09, 0.12], [0, 0.08, side * 29.32], warning);
  }

  // A legible industrial sign gives the far wall a focal point.
  const signTexture = makeSignTexture(mapId);
  const signMaterial = new THREE.MeshBasicMaterial({
    map: signTexture,
    side: THREE.DoubleSide,
    toneMapped: false
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(7.2, 1.8), signMaterial);
  sign.position.set(0, 5.25, -29.34);
  scene.add(sign);

  const reverseSign = new THREE.Mesh(new THREE.PlaneGeometry(5.8, 1.45), signMaterial);
  reverseSign.position.set(0, 5.15, 29.34);
  reverseSign.rotation.y = Math.PI;
  scene.add(reverseSign);

  // INDUSTRIAL-01 keeps the central combat layout open and adds factory systems
  // to the perimeter and ceiling rather than introducing new gameplay blockers.
  if (mapId === "industrial") {
    for (const side of [-1, 1]) {
      addBox([0.12, 0.12, 7.8], [side * 4.02, 1.43, 0], orange);
      addBox([7.8, 0.12, 0.12], [0, 1.43, side * 4.02], orange);
      addCylinderZ(0.085, 54, [side * 28.82, 2.78, 0], steel);
      addCylinderZ(0.052, 54, [side * 28.82, 3.08, 0], darkFrame);

      for (const z of [-22, -11, 0, 11, 22]) {
        addBox([0.22, 0.72, 0.62], [side * 29.16, 1.72, z], darkFrame);
        addBox([0.045, 0.25, 0.42], [side * 29.02, 1.77, z], coolLight);
        addBox([0.045, 0.075, 0.075], [side * 28.99, 1.48, z - 0.18], orange);
        addBox([0.045, 0.075, 0.075], [side * 28.99, 1.48, z + 0.18], warning);
      }

      // Recessed extraction fans, mounted high enough to stay out of combat paths.
      for (const z of [-18, 18]) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(0.56, 0.075, 7, 20), steel);
        ring.position.set(side * 29.12, 4.62, z);
        ring.rotation.y = Math.PI / 2;
        ring.castShadow = false;
        scene.add(ring);
        for (let bladeIndex = 0; bladeIndex < 3; bladeIndex += 1) {
          const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.66, 0.14), darkFrame);
          blade.position.set(side * 29.07, 4.62, z);
          blade.rotation.x = bladeIndex * (Math.PI * 2 / 3);
          scene.add(blade);
        }
        const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.13, 0.13, 0.18, 12), orange);
        hub.position.set(side * 29.0, 4.62, z);
        hub.rotation.z = Math.PI / 2;
        scene.add(hub);
      }
    }

    // Cable trays, service conduits and a suspended maintenance hoist add scale
    // without adding lights or walkable platforms.
    for (const x of [-18, 18]) {
      addBox([0.34, 0.14, 48], [x, 6.34, 0], darkFrame);
      addBox([0.08, 0.08, 48], [x, 6.45, 0], steel);
      for (const z of [-20, -10, 0, 10, 20]) {
        addBox([0.42, 0.055, 0.09], [x, 6.47, z], orange);
      }
    }
    addBox([14, 0.18, 0.38], [0, 6.72, -20], frame);
    addBox([1.5, 0.34, 0.9], [2, 6.48, -20], orange);
    addCylinderY(0.035, 1.35, [2, 5.62, -20], steel);
    addBox([0.28, 0.18, 0.2], [2, 4.9, -20], warning);

    // Low-contrast aisle edges and freshly painted exclusion stripes around the
    // existing central plinth; all markings sit above the floor to avoid z-fighting.
    for (const x of [-26, 26]) {
      addBox([0.075, 0.018, 42], [x, 0.035, 0], warning);
    }
    for (let stripe = 0; stripe < 8; stripe += 1) {
      addBox([0.42, 0.018, 0.075], [-3.25 + stripe * 0.92, 0.04, 4.18], warning);
      addBox([0.42, 0.018, 0.075], [-3.25 + stripe * 0.92, 0.04, -4.18], warning);
    }
    for (const x of [-17, 17]) {
      for (const z of [-10, 10]) {
        addBox([7.5, 0.075, 0.12], [x, 2.34, z + (z < 0 ? 1.23 : -1.23)], warning);
      }
    }
    for (const x of [-22, 22]) {
      for (const z of [-21, 21]) {
        addBox([3.5, 0.07, 0.12], [x, 1.32, z - Math.sign(z) * 1.78], orange);
      }
    }
    // Ductwork and service runs are mounted above the playable silhouettes.
    for (const x of [-10, 10]) {
      addBox([0.82, 0.34, 44], [x, 6.52, 0], ventMetal);
      addBox([0.88, 0.045, 44], [x, 6.33, 0], darkFrame);
      for (const z of [-18, -12, -6, 0, 6, 12, 18]) {
        addBox([0.7, 0.035, 0.08], [x, 6.31, z], steel);
      }
      for (const z of [-20, 20]) {
        addBox([0.96, 0.055, 0.12], [x, 6.73, z], orange);
      }
    }

    // Oxidized collars make long service pipes read as assembled industrial runs.
    for (const x of [-26.5, 26.5]) {
      for (const z of [-20, -10, 0, 10, 20]) {
        addCylinderZ(0.145, 0.12, [x, 6.15, z], rust);
        addCylinderZ(0.112, 0.125, [x, 6.15, z], darkFrame);
      }
    }

    // Safety stencils are wall-mounted and remain outside combat lanes.
    const voltageSign = new THREE.MeshBasicMaterial({
      map: makeSafetyStencilTexture("HIGH VOLTAGE", "AUTHORIZED TECHNICIANS ONLY"),
      side: THREE.DoubleSide,
      toneMapped: false
    });
    const rangeSign = new THREE.MeshBasicMaterial({
      map: makeSafetyStencilTexture("LIVE FIRE RANGE", "KEEP CLEAR / EYE PROTECTION"),
      side: THREE.DoubleSide,
      toneMapped: false
    });
    addPlane(3.1, 0.98, rangeSign, [-15.5, 4.42, -29.36]);
    addPlane(3.1, 0.98, voltageSign, [15.5, 4.42, -29.36]);
    addPlane(3.1, 0.98, voltageSign, [-15.5, 4.42, 29.36], [0, Math.PI, 0]);
    addPlane(3.1, 0.98, rangeSign, [15.5, 4.42, 29.36], [0, Math.PI, 0]);
    addPlane(2.9, 0.92, voltageSign, [-29.36, 4.42, -23], [0, Math.PI / 2, 0]);
    addPlane(2.9, 0.92, rangeSign, [29.36, 4.42, 23], [0, -Math.PI / 2, 0]);

    // Aged floor inspection plates and short exclusion bars, all flush to the floor.
    for (const z of [-18, 18]) {
      addBox([2.8, 0.018, 0.07], [0, 0.034, z], warning);
      addBox([0.07, 0.018, 2.8], [-24, 0.034, z], warning);
      addBox([0.07, 0.018, 2.8], [24, 0.034, z], warning);
    }
  } else {
    // CARGO-02 is dressed as a freight yard: corrugated steel, door hardware,
    // ISO-style serial markings, corner castings and stacked-container seams.
    const cargoRelief = createContainerReliefTexture(66192);
    const unitPlaneGeometry = new THREE.PlaneGeometry(1, 1);
    const containerPlaneBatches = new Map<THREE.Material, PlaneInstance[]>();
    const queueContainerPlane = (
      material: THREE.Material,
      width: number,
      height: number,
      position: [number, number, number],
      rotation: [number, number, number] = [0, 0, 0]
    ): void => {
      const batch = containerPlaneBatches.get(material) ?? [];
      batch.push({ size: [width, height], position, rotation });
      containerPlaneBatches.set(material, batch);
    };
    const makeCargoMaterial = (map: THREE.CanvasTexture): THREE.MeshStandardMaterial =>
      new THREE.MeshStandardMaterial({
        map,
        roughnessMap: cargoRelief,
        bumpMap: cargoRelief,
        bumpScale: 0.028,
        metalness: 0.52,
        roughness: 0.84,
        side: THREE.DoubleSide
      });
    const makeUpperVariant = (material: THREE.MeshStandardMaterial): THREE.MeshStandardMaterial => {
      const upper = material.clone();
      upper.color.setScalar(0.84);
      return upper;
    };

    const redSkin = makeCargoMaterial(createContainerSurfaceTexture(66101, "#914b3b"));
    const blueSkin = makeCargoMaterial(createContainerSurfaceTexture(66102, "#3b6273"));
    const oliveSkin = makeCargoMaterial(createContainerSurfaceTexture(66103, "#626b4e"));
    const redDoor = makeCargoMaterial(createContainerDoorTexture(66201, "#814334"));
    const blueDoor = makeCargoMaterial(createContainerDoorTexture(66202, "#35586a"));
    const oliveDoor = makeCargoMaterial(createContainerDoorTexture(66203, "#555f45"));

    const containers = [
      {
        x: -16, z: -14, width: 12, depth: 4, code: "SCXU 204815-6",
        accent: orange, skin: redSkin, door: redDoor,
        upperSkin: makeUpperVariant(redSkin), upperDoor: makeUpperVariant(redDoor)
      },
      {
        x: 16, z: -14, width: 12, depth: 4, code: "SCXU 317408-2",
        accent: coolLight, skin: blueSkin, door: blueDoor,
        upperSkin: makeUpperVariant(blueSkin), upperDoor: makeUpperVariant(blueDoor)
      },
      {
        x: -14, z: 12, width: 10, depth: 4, code: "NITX 208144-9",
        accent: warning, skin: oliveSkin, door: oliveDoor,
        upperSkin: makeUpperVariant(oliveSkin), upperDoor: makeUpperVariant(oliveDoor)
      },
      {
        x: 14, z: 12, width: 10, depth: 4, code: "FRTU 661920-4",
        accent: orange, skin: redSkin, door: redDoor,
        upperSkin: makeUpperVariant(redSkin), upperDoor: makeUpperVariant(redDoor)
      }
    ];

    const ribInstances: BoxInstance[] = [];
    const roofRibInstances: BoxInstance[] = [];
    const cornerInstances: BoxInstance[] = [];
    const doorPanelInstances: BoxInstance[] = [];
    const doorRodInstances: BoxInstance[] = [];
    const doorBarInstances: BoxInstance[] = [];
    const levels = [
      { y: 1.2, suffix: "L" },
      { y: 3.6, suffix: "U" }
    ];

    for (const container of containers) {
      for (const level of levels) {
        const skinMaterial = level.suffix === "U" ? container.upperSkin : container.skin;
        const doorMaterial = level.suffix === "U" ? container.upperDoor : container.door;

        for (const faceSide of [-1, 1]) {
          const faceZ = container.z + faceSide * (container.depth / 2 + 0.014);
          queueContainerPlane(
            skinMaterial,
            container.width - 0.12,
            2.24,
            [container.x, level.y, faceZ],
            [0, faceSide === 1 ? 0 : Math.PI, 0]
          );
        }
        queueContainerPlane(
          skinMaterial,
          container.depth - 0.16,
          2.24,
          [container.x - container.width / 2 - 0.014, level.y, container.z],
          [0, -Math.PI / 2, 0]
        );
        queueContainerPlane(
          doorMaterial,
          container.depth - 0.16,
          2.24,
          [container.x + container.width / 2 + 0.014, level.y, container.z],
          [0, Math.PI / 2, 0]
        );
        queueContainerPlane(
          skinMaterial,
          container.width - 0.12,
          container.depth - 0.12,
          [container.x, level.y + 1.214, container.z],
          [-Math.PI / 2, 0, 0]
        );

        for (const faceSide of [-1, 1]) {
          const faceZ = container.z + faceSide * (container.depth / 2 + 0.035);
          const longFaceRibs = Math.floor(container.width / 0.62);
          for (let rib = 0; rib <= longFaceRibs; rib += 1) {
            const x = container.x - container.width / 2 + 0.18 +
              ((container.width - 0.36) * rib) / longFaceRibs;
            ribInstances.push({ position: [x, level.y, faceZ] });
          }

          const faceX = container.x + faceSide * (container.width / 2 + 0.035);
          const endRibs = 5;
          for (let rib = 0; rib <= endRibs; rib += 1) {
            const z = container.z - container.depth / 2 + 0.2 +
              ((container.depth - 0.4) * rib) / endRibs;
            ribInstances.push({ position: [faceX, level.y, z] });
          }
        }

        const roofRibCount = Math.floor(container.width / 0.62);
        for (let rib = 0; rib <= roofRibCount; rib += 1) {
          const x = container.x - container.width / 2 + 0.18 +
            ((container.width - 0.36) * rib) / roofRibCount;
          roofRibInstances.push({
            position: [x, level.y + 1.22, container.z]
          });
        }

        // ISO corner castings sit at each top and bottom corner of both tiers.
        for (const xSide of [-1, 1]) {
          for (const zSide of [-1, 1]) {
            for (const yOffset of [-1.08, 1.08]) {
              cornerInstances.push({
                position: [
                  container.x + xSide * (container.width / 2 - 0.14),
                  level.y + yOffset,
                  container.z + zSide * (container.depth / 2 - 0.15)
                ]
              });
            }
          }
        }

        // The positive-X end is a pair of hinged cargo doors with locking bars.
        const doorX = container.x + container.width / 2 + 0.022;
        for (const doorSide of [-1, 1]) {
          doorPanelInstances.push({
            position: [doorX, level.y, container.z + doorSide * 0.91]
          });
          doorRodInstances.push({
            position: [doorX + 0.045, level.y, container.z + doorSide * 1.58]
          });
        }
        for (const yOffset of [-0.58, 0, 0.58]) {
          doorBarInstances.push({
            position: [doorX + 0.052, level.y + yOffset, container.z]
          });
        }

        // A single compact stencil on each accessible long face carries unique IDs.
        const labelTexture = makeContainerMarkingTexture(container.code.replace(" ", "-" + level.suffix + "-"));
        const labelMaterial = new THREE.MeshBasicMaterial({
          map: labelTexture,
          side: THREE.DoubleSide,
          toneMapped: false
        });
        const label = new THREE.Mesh(new THREE.PlaneGeometry(2.25, 0.56), labelMaterial);
        label.position.set(
          container.x - container.width * 0.27,
          level.y + 0.45,
          container.z + container.depth / 2 + 0.075
        );
        scene.add(label);

        const reverseLabel = new THREE.Mesh(new THREE.PlaneGeometry(2.25, 0.56), labelMaterial);
        reverseLabel.position.set(
          container.x - container.width * 0.27,
          level.y + 0.45,
          container.z - container.depth / 2 - 0.075
        );
        reverseLabel.rotation.y = Math.PI;
        scene.add(reverseLabel);

        // Narrow paint bands identify the container tiers without flooding the palette.
        addBox(
          [container.width - 0.3, 0.065, 0.055],
          [container.x, level.y + 1.08, container.z + container.depth / 2 + 0.06],
          container.accent
        );
        addBox(
          [container.width - 0.3, 0.055, 0.055],
          [container.x, level.y - 1.08, container.z + container.depth / 2 + 0.06],
          darkFrame
        );
      }
    }

    for (const [material, instances] of containerPlaneBatches) {
      addInstancedPlanes(scene, unitPlaneGeometry, material, instances);
    }

    addInstancedBoxes(scene, [0.055, 2.12, 0.055], steel, ribInstances);
    addInstancedBoxes(scene, [0.055, 0.045, 3.72], steel, roofRibInstances);
    addInstancedBoxes(scene, [0.28, 0.22, 0.3], frame, cornerInstances);
    addInstancedBoxes(scene, [0.045, 1.96, 1.78], darkFrame, doorPanelInstances);
    addInstancedBoxes(scene, [0.055, 1.96, 0.055], steel, doorRodInstances);
    addInstancedBoxes(scene, [0.055, 0.055, 3.25], steel, doorBarInstances);

    // Dock bumpers and overhead container-handling gear remain against the boundary.
    for (const x of [-20, 0, 20]) {
      addBox([1.05, 0.88, 0.24], [x, 0.92, -29.18], darkFrame);
      addBox([0.62, 0.07, 0.26], [x, 0.96, -29.02], warning);
    }
    addBox([20, 0.22, 0.42], [0, 6.82, -24], frame);
    addBox([1.35, 0.34, 0.82], [0, 6.56, -24], orange);
    addCylinderY(0.04, 1.25, [0, 5.75, -24], steel);
    addBox([4.2, 0.12, 0.34], [0, 5.08, -24], warning);

    const cargoDockSign = new THREE.MeshBasicMaterial({
      map: makeSafetyStencilTexture("DOCK 02 / 30T", "SECURE LOAD BEFORE TRANSFER"),
      side: THREE.DoubleSide,
      toneMapped: false
    });
    addPlane(3.4, 1.05, cargoDockSign, [-15.5, 4.35, -29.36]);
    addPlane(3.4, 1.05, cargoDockSign, [15.5, 4.35, -29.36]);

    // Painted loading-bay guides are thin decals, not player blockers.
    for (const x of [-23, -11, 11, 23]) {
      addBox([0.075, 0.018, 8], [x, 0.035, -23], warning);
    }
    for (const z of [-25, 25]) {
      addBox([42, 0.018, 0.075], [0, 0.035, z], warning);
    }
  }
}
