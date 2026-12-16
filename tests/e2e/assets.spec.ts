import { test, expect } from "@playwright/test";

const weaponAssets = [
  "shotclash_assault_rifle.glb",
  "shotclash_sniper.glb",
  "shotclash_shotgun.glb",
  "shotclash_smg.glb",
  "shotclash_pistol.glb"
];

const characterAssets = [
  "shotclash_soldier_red.glb",
  "shotclash_soldier_blue.glb"
];

test("serves every generated weapon and character as a real GLB binary", async ({ request }) => {
  for (const filename of weaponAssets) {
    const response = await request.get(`/assets/weapons/${filename}`);
    expect(response.ok(), `${filename} should be served successfully`).toBe(true);
    expect(response.headers()["content-type"]).toMatch(/model\/gltf-binary|application\/octet-stream/);
    expect((await response.body()).subarray(0, 4).toString("ascii")).toBe("glTF");
  }

  for (const filename of characterAssets) {
    const response = await request.get(`/assets/characters/${filename}`);
    expect(response.ok(), `${filename} should be served successfully`).toBe(true);
    expect(response.headers()["content-type"]).toMatch(/model\/gltf-binary|application\/octet-stream/);
    expect((await response.body()).subarray(0, 4).toString("ascii")).toBe("glTF");
  }
});

test("serves the first-person arms and all arena prop GLBs", async ({ request }) => {
  const arms = await request.get("/assets/arms/shotclash_fp_arms.glb");
  expect(arms.status()).toBe(200);
  expect((await arms.body()).subarray(0, 4).toString("ascii")).toBe("glTF");

  const manifestResponse = await request.get("/assets/environment/manifest.json");
  expect(manifestResponse.status()).toBe(200);
  const manifest = await manifestResponse.json() as {
    assets: Array<{ file: string }>;
  };
  expect(manifest.assets.length).toBeGreaterThanOrEqual(20);

  for (const asset of manifest.assets) {
    const response = await request.get(`/assets/environment/${asset.file}`);
    expect(response.status(), asset.file).toBe(200);
    expect((await response.body()).subarray(0, 4).toString("ascii"), asset.file).toBe("glTF");
  }
});

