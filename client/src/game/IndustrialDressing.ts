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
    context.fillStyle = "#66747a";
    context.fillRect(0, 0, 512, 512);

    for (let row = 0; row < 4; row += 1) {
      for (let column = 0; column < 4; column += 1) {
        const x = column * 128;
        const y = row * 128;
        context.fillStyle = (row + column) % 2 === 0 ? "rgba(255,255,255,.035)" : "rgba(0,0,0,.035)";
        context.fillRect(x + 3, y + 3, 122, 122);
        context.strokeStyle = "rgba(12,22,28,.36)";
        context.lineWidth = 3;
        context.strokeRect(x + 2, y + 2, 124, 124);
        context.strokeStyle = "rgba(194,211,215,.12)";
        context.lineWidth = 1;
        context.strokeRect(x + 7, y + 7, 114, 114);

        for (const [bx, by] of [[10, 10], [118, 10], [10, 118], [118, 118]]) {
          context.fillStyle = "rgba(12,20,24,.62)";
          context.beginPath();
          context.arc(x + bx, y + by, 2.2, 0, Math.PI * 2);
          context.fill();
          context.fillStyle = "rgba(210,222,224,.34)";
          context.beginPath();
          context.arc(x + bx - 0.6, y + by - 0.6, 0.8, 0, Math.PI * 2);
          context.fill();
        }
      }
    }

    for (let index = 0; index < 2200; index += 1) {
      const x = random() * 512;
      const y = random() * 512;
      const alpha = 0.025 + random() * 0.08;
      context.fillStyle = random() > 0.48
        ? "rgba(225,235,235," + alpha.toFixed(3) + ")"
        : "rgba(5,12,16," + alpha.toFixed(3) + ")";
      context.fillRect(x, y, 1 + random() * 3, 1);
    }

    context.strokeStyle = "rgba(14,24,29,.2)";
    context.lineWidth = 1;
    for (let index = 0; index < 34; index += 1) {
      const x = random() * 512;
      const y = random() * 512;
      context.beginPath();
      context.moveTo(x, y);
      context.lineTo(x + (random() - 0.5) * 42, y + 2 + random() * 14);
      context.stroke();
    }
  }, 5, 5);
}

function createWallTexture(): THREE.CanvasTexture {
  return makeCanvasTexture(512, 512, (context) => {
    const random = seededRandom(90210);
    context.fillStyle = "#77858a";
    context.fillRect(0, 0, 512, 512);

    for (let column = 0; column < 4; column += 1) {
      const x = column * 128;
      context.fillStyle = column % 2 === 0 ? "rgba(255,255,255,.045)" : "rgba(5,15,20,.045)";
      context.fillRect(x + 3, 3, 122, 506);
      context.strokeStyle = "rgba(9,19,25,.42)";
      context.lineWidth = 3;
      context.strokeRect(x + 2, 2, 124, 508);
      context.strokeStyle = "rgba(208,220,222,.2)";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(x + 8, 14);
      context.lineTo(x + 8, 498);
      context.stroke();

      for (let y = 28; y < 500; y += 48) {
        context.fillStyle = "rgba(12,21,26,.7)";
        context.beginPath();
        context.arc(x + 16, y, 2.4, 0, Math.PI * 2);
        context.arc(x + 112, y, 2.4, 0, Math.PI * 2);
        context.fill();
      }
    }

    context.fillStyle = "rgba(10,20,25,.22)";
    context.fillRect(0, 250, 512, 5);
    context.fillStyle = "rgba(220,230,230,.1)";
    context.fillRect(0, 257, 512, 2);

    for (let index = 0; index < 1700; index += 1) {
      const alpha = 0.02 + random() * 0.075;
      context.fillStyle = random() > 0.5
        ? "rgba(240,245,244," + alpha.toFixed(3) + ")"
        : "rgba(5,12,16," + alpha.toFixed(3) + ")";
      context.fillRect(random() * 512, random() * 512, 1 + random() * 2, 1 + random() * 5);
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
    context.fillStyle = "#89969b";
    context.fillRect(0, 0, 512, 256);
    for (let line = 0; line < 420; line += 1) {
      const y = random() * 256;
      const shade = random() > 0.5 ? 238 : 22;
      context.strokeStyle = "rgba(" + shade + "," + shade + "," + shade + "," + (0.025 + random() * 0.08).toFixed(3) + ")";
      context.lineWidth = 1;
      context.beginPath();
      context.moveTo(0, y);
      context.lineTo(512, y + (random() - 0.5) * 2);
      context.stroke();
    }
    for (const x of [8, 252, 504]) {
      context.fillStyle = "rgba(20,29,33,.35)";
      context.fillRect(x, 0, 2, 256);
      context.fillStyle = "rgba(225,234,235,.2)";
      context.fillRect(x + 3, 0, 1, 256);
    }
    for (let index = 0; index < 24; index += 1) {
      const x = random() * 512;
      const y = random() * 256;
      context.fillStyle = "rgba(17,25,29,.55)";
      context.beginPath();
      context.arc(x, y, 2.1, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = "rgba(235,241,241,.55)";
      context.beginPath();
      context.arc(x - 0.7, y - 0.7, 0.75, 0, Math.PI * 2);
      context.fill();
    }
  }, 2, 1);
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

function addInstancedBoxes(
  scene: THREE.Object3D,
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
  const wallMap = createWallTexture();
  const floorRelief = createReliefTexture(41028, "floor");
  const wallRelief = createReliefTexture(90211, "wall");

  return {
    floor: new THREE.MeshStandardMaterial({
      color: 0xc2cbcd,
      map: floorMap,
      roughnessMap: floorRelief,
      bumpMap: floorRelief,
      bumpScale: 0.032,
      roughness: 0.94,
      metalness: 0.08
    }),
    concrete: new THREE.MeshStandardMaterial({
      color: 0xb2bdc0,
      map: wallMap,
      roughnessMap: wallRelief,
      bumpMap: wallRelief,
      bumpScale: 0.026,
      roughness: 0.88,
      metalness: 0.12
    }),
    darkConcrete: new THREE.MeshStandardMaterial({
      color: 0x89969b,
      map: wallMap,
      roughnessMap: wallRelief,
      bumpMap: wallRelief,
      bumpScale: 0.03,
      roughness: 0.92,
      metalness: 0.18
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

export function addIndustrialDressing(scene: THREE.Object3D, mapId: ArenaMapId): void {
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
  const orange = new THREE.MeshStandardMaterial({
    color: 0xe97837, emissive: 0x612508, emissiveIntensity: 0.34, metalness: 0.38, roughness: 0.48
  });
  const warning = new THREE.MeshStandardMaterial({
    color: 0xe7b45c, emissive: 0x54310b, emissiveIntensity: 0.18, metalness: 0.24, roughness: 0.58
  });
  const warmLight = new THREE.MeshStandardMaterial({
    color: 0xffd5a4, emissive: 0xff9b55, emissiveIntensity: 1.65, roughness: 0.3,
    toneMapped: false
  });
  const coolLight = new THREE.MeshStandardMaterial({
    color: 0xb6edff, emissive: 0x49b9e8, emissiveIntensity: 1.25, roughness: 0.3,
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
    addBox([58, 0.22, 0.3], [0, 7.28, z], frame);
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
      const light = new THREE.PointLight(fixture.cool ? 0x55bce5 : 0xffa15a, 34, 23, 2);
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
  } else {
    // CARGO-02 is dressed as a freight yard: corrugated steel, door hardware,
    // ISO-style serial markings, corner castings and stacked-container seams.
    const containers = [
      { x: -16, z: -14, width: 12, depth: 4, code: "SCXU 204815-6", accent: orange },
      { x: 16, z: -14, width: 12, depth: 4, code: "SCXU 317408-2", accent: coolLight },
      { x: -14, z: 12, width: 10, depth: 4, code: "NITX 208144-9", accent: warning },
      { x: 14, z: 12, width: 10, depth: 4, code: "FRTU 661920-4", accent: orange }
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

    // Painted loading-bay guides are thin decals, not player blockers.
    for (const x of [-23, -11, 11, 23]) {
      addBox([0.075, 0.018, 8], [x, 0.035, -23], warning);
    }
    for (const z of [-25, 25]) {
      addBox([42, 0.018, 0.075], [0, 0.035, z], warning);
    }
  }
}
