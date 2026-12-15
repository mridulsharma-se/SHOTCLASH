import { describe, expect, it } from "vitest";
import { createDefaultMatchRules, normalizeMatchRules } from "../shared/matchRules.js";

describe("private match rule validation", () => {
  it("provides safe defaults", () => {
    expect(createDefaultMatchRules()).toMatchObject({
      startingHealth:100, respawnDelayMs:1800, friendlyFire:false, headshotOnly:false,
      infiniteAmmo:false, lowGravity:false, movementSpeedMultiplier:1,
      matchDurationSeconds:300, scoreLimit:20, maxPlayers:8
    });
    expect(createDefaultMatchRules().allowedWeapons).toContain("assaultRifle");
  });

  it("clamps numeric values and rejects malformed flags and weapon IDs", () => {
    const rules=normalizeMatchRules({
      startingHealth:9000, respawnDelayMs:-200, friendlyFire:"enabled", allowedWeapons:["not-a-weapon"],
      headshotOnly:1, infiniteAmmo:true, lowGravity:true, movementSpeedMultiplier:9,
      matchDurationSeconds:99999, scoreLimit:1, maxPlayers:99, customModifiers:{clientOnlyHack:true}
    });
    expect(rules).toMatchObject({
      startingHealth:250, respawnDelayMs:0, friendlyFire:false, headshotOnly:false,
      infiniteAmmo:true, lowGravity:true, movementSpeedMultiplier:1.5, matchDurationSeconds:1800,
      scoreLimit:5, maxPlayers:8, customModifiers:{}
    });
    expect(rules.allowedWeapons).toContain("assaultRifle");
  });

  it("preserves legacy private-room settings", () => {
    const rules=normalizeMatchRules(undefined,{maxPlayers:4,scoreLimit:10,matchMinutes:3});
    expect(rules.maxPlayers).toBe(4);
    expect(rules.scoreLimit).toBe(10);
    expect(rules.matchDurationSeconds).toBe(180);
  });

  it("never allows an empty weapon pool", () => {
    expect(normalizeMatchRules({allowedWeapons:[]}).allowedWeapons.length).toBeGreaterThan(0);
  });
});
