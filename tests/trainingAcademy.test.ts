import { describe, expect, it } from "vitest";
import {
  TrainingAcademySession,
  createEmptyAcademyProgress,
  recordLessonAttempt,
  recordLessonCompletion
} from "../client/src/training/TrainingAcademySession.js";
import type { TrainingLessonSnapshot, TrainingTelemetryEvent } from "../client/src/training/academyTypes.js";

describe("SHOTCLASH Training Academy", () => {
  it("evaluates basic movement distance from movement telemetry", () => {
    const session = new TrainingAcademySession("movement-basics", "rookie");
    let snapshot = session.record({
      type: "movement", deltaMs: 1000, distanceDelta: 4, sprinting: false, jumpPressed: false, aiming: false
    });
    expect(snapshot.objectives[0]?.complete).toBe(false);
    snapshot = session.record({
      type: "movement", deltaMs: 1000, distanceDelta: 4.5, sprinting: false, jumpPressed: false, aiming: false
    });
    expect(snapshot.completed).toBe(true);
  });

  it("tracks sprint time and jump edges independently", () => {
    const session = new TrainingAcademySession("sprint-jump", "rookie");
    let snapshot = session.record({
      type: "movement", deltaMs: 1600, distanceDelta: 3, sprinting: true, jumpPressed: true, aiming: false
    });
    expect(snapshot.objectives[0]?.complete).toBe(true);
    expect(snapshot.objectives[1]?.complete).toBe(true);
    expect(snapshot.completed).toBe(true);
  });

  it("evaluates mouse aim using hit count and trigger-pull accuracy", () => {
    const session = new TrainingAcademySession("mouse-aim", "rookie");
    let snapshot = session.getSnapshot();
    for (let index = 0; index < 3; index += 1) {
      snapshot = session.record({
        type: "shot", hit: true, movingTargetHit: false, reactionMs: null, botHit: false, weaponId: "assaultRifle"
      });
    }
    expect(snapshot.accuracy).toBe(100);
    expect(snapshot.completed).toBe(true);
  });

  it("requires actual moving-target hits for tracking certification", () => {
    const session = new TrainingAcademySession("tracking", "rookie");
    let snapshot = session.getSnapshot();
    for (let index = 0; index < 3; index += 1) {
      snapshot = session.record({
        type: "shot", hit: true, movingTargetHit: true, reactionMs: 600, botHit: false, weaponId: "assaultRifle"
      });
    }
    expect(snapshot.movingTargetHits).toBe(3);
    expect(snapshot.completed).toBe(true);
  });

  it("requires a full controlled shot sequence and minimum accuracy for recoil control", () => {
    const session = new TrainingAcademySession("recoil-control", "rookie");
    let snapshot = session.getSnapshot();
    for (let index = 0; index < 8; index += 1) {
      snapshot = session.record({
        type: "shot", hit: index < 4, movingTargetHit: false, reactionMs: null, botHit: false, weaponId: "assaultRifle"
      });
    }
    expect(snapshot.shots).toBe(8);
    expect(snapshot.accuracy).toBe(50);
    expect(snapshot.completed).toBe(true);
  });

  it("calculates shot accuracy and fast flick reactions per trigger pull", () => {
    const session = new TrainingAcademySession("flick-aim", "rookie");
    let snapshot = session.getSnapshot();
    for (const reactionMs of [500, 600, 800]) {
      session.record({ type: "aim", yawDelta: 0.15, pitchDelta: 0.02, aiming: false });
      snapshot = session.record({
        type: "shot", hit: true, movingTargetHit: false, reactionMs, botHit: false, weaponId: "assaultRifle"
      });
    }
    expect(snapshot.accuracy).toBe(100);
    expect(snapshot.averageReactionMs).toBe(633);
    expect(snapshot.completed).toBe(true);
  });

  it("does not count a fast hit as a flick without a rapid aim movement", () => {
    const session = new TrainingAcademySession("flick-aim", "rookie");
    session.record({ type: "shot", hit: true, movingTargetHit: false, reactionMs: 300, botHit: false, weaponId: "assaultRifle" });
    const snapshot = session.record({ type: "shot", hit: true, movingTargetHit: false, reactionMs: 350, botHit: false, weaponId: "assaultRifle" });
    expect(snapshot.accuracy).toBe(100);
    expect(snapshot.completed).toBe(false);
  });

  it("does not treat a newly entered cover position as an epoch-sized duration", () => {
    const session = new TrainingAcademySession("using-cover", "rookie");
    const snapshot = session.record({ type: "cover-enter", at: performance.now() });
    expect(snapshot.coverSeconds).toBeLessThan(1.2);
    expect(snapshot.completed).toBe(false);
  });

  it("counts unique weapons and only low-magazine completed reloads", () => {
    const weapons = new TrainingAcademySession("weapon-switching", "rookie");
    let weaponSnapshot = weapons.record({
      type: "weapon-switch", previousWeaponId: "assaultRifle", weaponId: "sniper"
    });
    expect(weaponSnapshot.completed).toBe(true);

    const reload = new TrainingAcademySession("reload-timing", "rookie");
    reload.record({
      type: "reload-complete", weaponId: "assaultRifle", ammoBefore: 5, magazine: 30, durationMs: 1500, reloadMs: 1500
    });
    const reloadSnapshot = reload.getSnapshot();
    expect(reloadSnapshot.completed).toBe(true);
    expect(reloadSnapshot.successfulReloads).toBe(1);
  });

  it("tracks cover time and bot eliminations from existing bot events", () => {
    const cover = new TrainingAcademySession("using-cover", "rookie");
    cover.record({ type: "cover-enter", at: performance.now() - 1400 });
    const coverSnapshot = cover.record({ type: "cover-exit", durationMs: 1400 });
    expect(coverSnapshot.completed).toBe(true);

    const combat = new TrainingAcademySession("ai-combat", "rookie");
    let combatSnapshot = combat.recordStats({ health: 75, botKills: 0 });
    combatSnapshot = combat.record({ type: "bot-kill", totalKills: 1 });
    expect(combatSnapshot.completed).toBe(true);
  });

  it("persists attempts and best lesson results without losing other lessons", () => {
    let progress = createEmptyAcademyProgress();
    progress = recordLessonAttempt(progress, "mouse-aim");
    const snapshot = {
      lessonId: "mouse-aim",
      difficulty: "rookie",
      objectives: [],
      completed: true,
      progressPercent: 100,
      accuracy: 80,
      shots: 5,
      hits: 4,
      averageReactionMs: 420,
      distanceMeters: 0,
      sprintSeconds: 0,
      jumps: 0,
      movingTargetHits: 0,
      uniqueWeapons: 1,
      successfulReloads: 0,
      coverSeconds: 0,
      botKills: 0,
      health: 100,
      durationMs: 12000
    } satisfies TrainingLessonSnapshot;
    progress = recordLessonCompletion(progress, snapshot);
    expect(progress["mouse-aim"].completed).toBe(true);
    expect(progress["mouse-aim"].attempts).toBe(1);
    expect(progress["mouse-aim"].bestAccuracy).toBe(80);
    expect(progress["mouse-aim"].bestReactionMs).toBe(420);
    expect(progress["movement-basics"].completed).toBe(false);
  });

  it("accepts all supported telemetry variants", () => {
    const events: TrainingTelemetryEvent[] = [
      { type: "aim", yawDelta: 0.1, pitchDelta: 0.1, aiming: true },
      { type: "reload-start", weaponId: "assaultRifle", ammoBefore: 2, magazine: 30 },
      { type: "damage", health: 80 }
    ];
    const session = new TrainingAcademySession("movement-basics", "rookie");
    for (const event of events) session.record(event);
    expect(session.getSnapshot().health).toBe(80);
  });
});