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

export function createIndustrialMaterials(): IndustrialMaterials {
  const floorMap = createFloorTexture();
  const wallMap = createWallTexture();

  return {
    floor: new THREE.MeshStandardMaterial({
      color: 0xc2cbcd,
      map: floorMap,
      roughness: 0.9,
      metalness: 0.12
    }),
    concrete: new THREE.MeshStandardMaterial({
      color: 0xb2bdc0,
      map: wallMap,
      roughness: 0.82,
      metalness: 0.18
    }),
    darkConcrete: new THREE.MeshStandardMaterial({
      color: 0x89969b,
      map: wallMap,
      roughness: 0.88,
      metalness: 0.24
    })
  };
}

function makeSignTexture(): THREE.CanvasTexture {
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
    context.fillText("SHOTCLASH // SECTOR 01", 48, 82);
    context.font = "700 19px monospace";
    context.fillStyle = "#9eafb6";
    context.fillText("INDUSTRIAL OPERATIONS  /  AUTHORIZED PLAYERS ONLY", 50, 127);
    context.fillStyle = "#f07835";
    context.fillRect(50, 148, 110, 4);
    context.fillStyle = "#4ca9ce";
    context.fillRect(166, 148, 62, 4);
  }, 1, 1);
}

export function addIndustrialDressing(scene: THREE.Scene, mapId: ArenaMapId): void {
  const frame = new THREE.MeshStandardMaterial({ color: 0x52616a, metalness: 0.78, roughness: 0.34 });
  const darkFrame = new THREE.MeshStandardMaterial({ color: 0x26343c, metalness: 0.7, roughness: 0.48 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x89979c, metalness: 0.82, roughness: 0.28 });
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
  const signTexture = makeSignTexture();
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

  // Industrial-01 gets trim and warning details around its central hard cover.
  if (mapId === "industrial") {
    for (const side of [-1, 1]) {
      addBox([0.12, 0.12, 7.8], [side * 4.02, 1.43, 0], orange);
      addBox([7.8, 0.12, 0.12], [0, 1.43, side * 4.02], orange);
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
    // Corrugation ribs and corner locks make the cargo containers read as metal
    // shipping containers without changing their existing collision volumes.
    const containerFaces = [
      { x: -16, z: -11.94, width: 12, material: orange },
      { x: 16, z: -11.94, width: 12, material: coolLight },
      { x: -14, z: 14.04, width: 10, material: warning },
      { x: 14, z: 14.04, width: 10, material: orange }
    ];
    for (const face of containerFaces) {
      const count = Math.floor(face.width / 1.15);
      for (let rib = 0; rib <= count; rib += 1) {
        const x = face.x - face.width / 2 + (face.width * rib) / count;
        addBox([0.055, 2.12, 0.055], [x, 1.2, face.z], steel);
      }
      addBox([face.width - 0.18, 0.08, 0.08], [face.x, 2.34, face.z], face.material);
      addBox([face.width - 0.18, 0.08, 0.08], [face.x, 0.06, face.z], darkFrame);
    }
  }
}
