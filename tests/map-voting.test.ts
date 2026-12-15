import { describe, expect, it } from "vitest";
import { ARENA_MAP_IDS } from "../shared/gameConfig.js";
import { chooseMapFromVotes, MapRotation, MapVoteSession } from "../server/src/mapVoting.js";

describe("server map voting", () => {
  it("accepts one vote per eligible player and rejects duplicates", () => {
    const vote = new MapVoteSession();
    vote.start(ARENA_MAP_IDS, ["alpha", "bravo"]);
    expect(vote.castVote("alpha", "industrial")).toEqual({ accepted: true });
    expect(vote.castVote("alpha", "cargo")).toEqual({ accepted: false, reason: "already-voted" });
    expect(vote.getCount("industrial")).toBe(1);
    expect(vote.getCount("cargo")).toBe(0);
    expect(vote.getVotesCast()).toBe(1);
  });

  it("allows late joiners to vote and removes a departing player's vote", () => {
    const vote = new MapVoteSession();
    vote.start(ARENA_MAP_IDS, ["alpha"]);
    vote.addPlayer("late-joiner");
    expect(vote.castVote("late-joiner", "cargo")).toEqual({ accepted: true });
    expect(vote.getCount("cargo")).toBe(1);
    expect(vote.removePlayer("late-joiner")).toBe("cargo");
    expect(vote.getCount("cargo")).toBe(0);
    expect(vote.castVote("late-joiner", "industrial")).toEqual({ accepted: false, reason: "not-eligible" });
  });

  it("removes a leaving player who has not voted from the eligible set", () => {
    const vote = new MapVoteSession();
    vote.start(ARENA_MAP_IDS, ["alpha", "bravo"]);
    expect(vote.removePlayer("bravo")).toBeNull();
    expect(vote.castVote("bravo", "cargo")).toEqual({ accepted: false, reason: "not-eligible" });
  });

  it("orders by least recent play and remembers recent map history", () => {
    const rotation = new MapRotation("industrial");
    expect(rotation.getRotationOrder()).toEqual(["cargo", "industrial"]);
    rotation.record("cargo");
    expect(rotation.getRotationOrder()).toEqual(["industrial", "cargo"]);
    expect(rotation.getRecentMaps(2)).toEqual(["cargo", "industrial"]);
  });

  it("uses the injected random index to break vote ties", () => {
    const winner = chooseMapFromVotes(
      [{ mapId: "industrial", votes: 3 }, { mapId: "cargo", votes: 3 }],
      ["industrial", "cargo"],
      (exclusiveMax) => exclusiveMax - 1
    );
    expect(winner).toBe("cargo");
  });

  it("uses rotation priority when nobody votes", () => {
    const winner = chooseMapFromVotes(
      [{ mapId: "industrial", votes: 0 }, { mapId: "cargo", votes: 0 }],
      ["cargo", "industrial"],
      () => 0
    );
    expect(winner).toBe("cargo");
  });
});
