import { describe, expect, it } from "vitest";
import { ARENA_MAP_IDS } from "../shared/gameConfig.js";
import { chooseMapFromVotes, MapRotation, MapVoteSession } from "../server/src/mapVoting.js";

describe("server map voting", () => {
  it("accepts one vote per eligible player and rejects duplicate votes", () => {
    const vote = new MapVoteSession();
    vote.start(ARENA_MAP_IDS, ["alpha", "bravo"]);
    expect(vote.castVote("alpha", "industrial")).toEqual({ accepted: true });
    expect(vote.castVote("alpha", "cargo")).toEqual({ accepted: false, reason: "already-voted" });
    expect(vote.getCount("industrial")).toBe(1);
    expect(vote.getCount("cargo")).toBe(0);
    expect(vote.getVotesCast()).toBe(1);
  });
  it("allows a late joiner to vote and removes a departing player's vote", () => {
    const vote = new MapVoteSession();
    vote.start(ARENA_MAP_IDS, ["alpha"]);
    vote.addPlayer("late-joiner");
    expect(vote.castVote("late-joiner", "cargo")).toEqual({ accepted: true });
    expect(vote.getCount("cargo")).toBe(1);
    expect(vote.removePlayer("late-joiner")).toBe("cargo");
    expect(vote.getCount("cargo")).toBe(0);
    expect(vote.castVote("late-joiner", "industrial")).toEqual({ accepted: false, reason: "not-eligible" });
  });
  it("removes a departing eligible player even when they have not voted", () => {
    const vote = new MapVoteSession();
    vote.start(ARENA_MAP_IDS, ["alpha", "bravo"]);
    expect(vote.removePlayer("bravo")).toBeNull();
    expect(vote.castVote("bravo", "cargo")).toEqual({ accepted: false, reason: "not-eligible" });
  });
  it("orders maps by least recent play and retains recent history", () => {
    const rotation = new MapRotation("industrial");
    expect(rotation.getRotationOrder()).toEqual(["cargo", "industrial"]);
    rotation.record("cargo");
    expect(rotation.getRotationOrder()).toEqual(["industrial", "cargo"]);
    expect(rotation.getRecentMaps(2)).toEqual(["cargo", "industrial"]);
  });
  it("uses injected randomness to break tied vote totals", () => {
    const winner = chooseMapFromVotes(
      [{ mapId: "industrial", votes: 3 }, { mapId: "cargo", votes: 3 }],
      ["industrial", "cargo"],
      (exclusiveMax) => exclusiveMax - 1
    );
    expect(winner).toBe("cargo");
  });
  it("uses rotation priority when no player votes", () => {
    const winner = chooseMapFromVotes(
      [{ mapId: "industrial", votes: 0 }, { mapId: "cargo", votes: 0 }],
      ["cargo", "industrial"],
      () => 0
    );
    expect(winner).toBe("cargo");
  });
});
