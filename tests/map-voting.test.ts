import { describe, expect, it } from "vitest";
import { MapVotingService } from "../server/src/MapVotingService.js";

describe("MapVotingService", () => {
  it("publishes available maps and live vote counts", () => {
    const voting = new MapVotingService();
    voting.start(["a", "b"]);
    voting.castVote("a", "cargo");
    expect(voting.snapshot().maps.find((map) => map.id === "cargo")?.votes).toBe(1);
    expect(voting.snapshot().totalVotes).toBe(1);
  });

  it("rejects a second vote from the same participant", () => {
    const voting = new MapVotingService();
    voting.start(["a"]);
    expect(voting.castVote("a", "industrial").accepted).toBe(true);
    const duplicate = voting.castVote("a", "cargo");
    expect(duplicate.accepted).toBe(false);
    expect(duplicate.reason).toMatch(/already voted/i);
    expect(voting.snapshot().totalVotes).toBe(1);
    expect(voting.snapshot().maps.find((map) => map.id === "industrial")?.votes).toBe(1);
    expect(voting.snapshot().maps.find((map) => map.id === "cargo")?.votes).toBe(0);
    expect(voting.snapshot().votedSessionIds).toEqual(["a"]);
  });

  it("rejects unknown maps, nonparticipants and votes after resolution", () => {
    const voting = new MapVotingService();
    voting.start(["a"]);
    expect(voting.castVote("b", "cargo").accepted).toBe(false);
    expect(voting.castVote("a", "missing").accepted).toBe(false);
    voting.resolve();
    expect(voting.castVote("a", "cargo").accepted).toBe(false);
  });

  it("removes a leaver's vote and accepts joining players", () => {
    const voting = new MapVotingService();
    voting.start(["a"]);
    voting.castVote("a", "cargo");
    voting.leave("a");
    voting.join("b");
    expect(voting.snapshot().totalVotes).toBe(0);
    expect(voting.castVote("b", "industrial").accepted).toBe(true);
  });

  it("randomly resolves ties and avoids recently played maps when possible", () => {
    const voting = new MapVotingService(undefined, () => 0);
    voting.start(["a"]);
    voting.castVote("a", "industrial");
    expect(voting.resolve().selectedMapId).toBe("industrial");
    voting.start(["a", "b"]);
    voting.castVote("a", "industrial");
    voting.castVote("b", "cargo");
    expect(voting.resolve().selectedMapId).toBe("cargo");
  });

  it("rotates to the next map when nobody votes", () => {
    const voting = new MapVotingService(undefined, () => 0);
    voting.start([]);
    expect(voting.resolve().selectedMapId).toBe("industrial");
    voting.start([]);
    expect(voting.resolve().selectedMapId).toBe("cargo");
    voting.start([]);
    expect(voting.resolve().selectedMapId).toBe("industrial");
  });

  it("supports maps registered after construction", () => {
    const voting = new MapVotingService();
    voting.registerMap({ id: "hangar", name: "HANGAR-03", description: "New arena" });
    voting.start(["a"]);
    expect(voting.castVote("a", "hangar").accepted).toBe(true);
    expect(voting.snapshot().maps.some((map) => map.id === "hangar")).toBe(true);
  });
});
