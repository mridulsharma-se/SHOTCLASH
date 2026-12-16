import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const teams = ["red", "blue"] as const;
const requiredAnimations = [
  "SHOTCLASH_Idle",
  "SHOTCLASH_Walk",
  "SHOTCLASH_Run",
  "SHOTCLASH_Death"
];

describe("SHOTCLASH character assets", () => {
  it("ships skinned red and blue GLB characters with all locomotion and death clips", () => {
    const root = resolve(process.cwd(), "client/public/assets/characters");
    const manifest = JSON.parse(readFileSync(resolve(root, "manifest.json"), "utf8")) as {
      assets: Array<{
        file: string;
        team: string;
        mesh_objects: number;
        vertices: number;
        skin_weight_coverage: number;
        animations: string[];
      }>;
    };

    for (const team of teams) {
      const file = `shotclash_soldier_${team}.glb`;
      const bytes = readFileSync(resolve(root, file));
      expect(bytes.subarray(0, 4).toString("ascii")).toBe("glTF");

      const entry = manifest.assets.find((asset) => asset.file === file);
      expect(entry).toBeDefined();
      expect(entry!.team).toBe(team);
      expect(entry!.mesh_objects).toBe(2);
      expect(entry!.vertices).toBeGreaterThan(1000);
      expect(entry!.skin_weight_coverage).toBe(1);
      expect(entry!.animations).toEqual(expect.arrayContaining(requiredAnimations));
    }
  });
});
