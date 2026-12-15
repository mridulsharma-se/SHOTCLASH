import type { WeaponId } from "../../../shared/gameConfig.js";
import type { BotDifficulty } from "../game/BotAI.js";
import type {
  TrainingDifficulty,
  TrainingLessonId,
  TrainingLessonSnapshot,
  TrainingObjectiveSnapshot,
  TrainingTelemetryEvent
} from "./academyTypes.js";

export interface TrainingLessonDefinition {
  id: TrainingLessonId;
  number: number;
  title: string;
  category: string;
  description: string;
  duration: string;
  mode: "practice" | "bots";
  instruction: string;
  tips: string[];
}

export const TRAINING_LESSONS: readonly TrainingLessonDefinition[] = [
  {
    id: "movement-basics",
    number: 1,
    title: "Basic movement",
    category: "MOVEMENT",
    description: "Learn to move cleanly through the arena without losing control.",
    duration: "2 MIN",
    mode: "practice",
    instruction: "Use WASD to move around the range. Keep moving until you cover the required distance.",
    tips: ["W moves forward, S moves backward.", "A and D strafe without turning your view.", "Use small corrections instead of holding one direction blindly."]
  },
  {
    id: "sprint-jump",
    number: 2,
    title: "Sprinting and jumping",
    category: "MOVEMENT",
    description: "Combine sprinting and jumps while maintaining deliberate movement.",
    duration: "2 MIN",
    mode: "practice",
    instruction: "Hold SHIFT while moving to sprint, then tap SPACE to jump. Complete both objectives.",
    tips: ["Sprint only when you need to cross exposed ground.", "Tap SPACE once per jump; holding it does not create extra jumps.", "Land before attempting another jump."]
  },
  {
    id: "mouse-aim",
    number: 3,
    title: "Mouse aiming",
    category: "AIM",
    description: "Build consistent mouse control and learn to place shots deliberately.",
    duration: "3 MIN",
    mode: "practice",
    instruction: "Move your mouse to place the crosshair on the plates, then fire controlled shots.",
    tips: ["Use your wrist for small corrections and your arm for larger turns.", "Avoid changing sensitivity during a drill.", "Accuracy is measured per trigger pull, not per pellet."]
  },
  {
    id: "flick-aim",
    number: 4,
    title: "Flick aiming",
    category: "AIM",
    description: "Snap to a target, settle your crosshair and fire with control.",
    duration: "3 MIN",
    mode: "practice",
    instruction: "Let a plate respawn, flick your crosshair onto it and land the shot quickly.",
    tips: ["Move first, then make a tiny correction before firing.", "Do not compensate for a missed flick with a long spray.", "Reaction time is measured from a target becoming active to the hit."]
  },
  {
    id: "tracking",
    number: 5,
    title: "Tracking moving targets",
    category: "AIM",
    description: "Follow moving plates smoothly instead of chasing them with abrupt corrections.",
    duration: "3 MIN",
    mode: "practice",
    instruction: "Track the three moving plates across their lanes and hit them while they are moving.",
    tips: ["Lead the target slightly when it is moving across your view.", "Keep the mouse moving smoothly with the plate.", "Avoid over-correcting when a target changes direction."]
  },
  {
    id: "recoil-control",
    number: 6,
    title: "Recoil control",
    category: "WEAPONS",
    description: "Control your weapon during sustained fire and keep shots on target.",
    duration: "3 MIN",
    mode: "practice",
    instruction: "Fire a deliberate sequence at the plates and maintain the required accuracy.",
    tips: ["Start with short bursts.", "Let the weapon settle between bursts.", "Use the target feedback to adjust your aim instead of spraying continuously."]
  },
  {
    id: "weapon-switching",
    number: 7,
    title: "Weapon switching",
    category: "WEAPONS",
    description: "Move between weapon classes quickly and understand each weapon's role.",
    duration: "2 MIN",
    mode: "practice",
    instruction: "Use keys 1–5 to equip different weapons. Try at least the required number of weapon classes.",
    tips: ["1 assault rifle · 2 sniper · 3 shotgun · 4 SMG · 5 pistol.", "Switching preserves each weapon's current magazine.", "Choose a weapon for the engagement distance."]
  },
  {
    id: "reload-timing",
    number: 8,
    title: "Reload timing",
    category: "WEAPONS",
    description: "Reload after spending ammunition instead of wasting a full magazine.",
    duration: "2 MIN",
    mode: "practice",
    instruction: "Fire until your magazine is low, then press R and allow the reload to finish.",
    tips: ["Do not reload after every shot.", "Use cover before reloading in a live fight.", "The drill only counts a completed reload started with a low magazine."]
  },
  {
    id: "using-cover",
    number: 9,
    title: "Using cover",
    category: "COMBAT",
    description: "Break enemy line of sight by positioning yourself beside arena cover.",
    duration: "3 MIN",
    mode: "bots",
    instruction: "Use the existing arena structures to break the bots' line of sight. Stay protected, then reposition.",
    tips: ["Move behind solid geometry, not just beside decorative props.", "Watch the damage direction indicator.", "Do not remain in one predictable position after taking cover."]
  },
  {
    id: "ai-combat",
    number: 10,
    title: "Combat against AI opponents",
    category: "COMBAT",
    description: "Combine movement, aiming, weapon choice and survival against the existing bots.",
    duration: "4 MIN",
    mode: "bots",
    instruction: "Engage the three AI opponents, use the arena intelligently and secure the required eliminations.",
    tips: ["Use distance to choose the right weapon.", "Break line of sight when your health gets low.", "Keep moving between engagements and reload before committing."]
  }
] as const;

export interface TrainingDifficultyConfig {
  label: string;
  description: string;
  botDifficulty: BotDifficulty;
  movementMeters: number;
  sprintSeconds: number;
  jumps: number;
  aimHits: number;
  aimAccuracy: number;
  flickHits: number;
  reactionLimitMs: number;
  trackingHits: number;
  trackingAccuracy: number;
  recoilShots: number;
  recoilAccuracy: number;
  weaponCount: number;
  reloads: number;
  coverSeconds: number;
  botKills: number;
  survivalHealth: number;
}

export const TRAINING_DIFFICULTIES: Record<TrainingDifficulty, TrainingDifficultyConfig> = {
  rookie: {
    label: "ROOKIE",
    description: "Learn the controls and build reliable fundamentals.",
    botDifficulty: "EASY",
    movementMeters: 8,
    sprintSeconds: 1.5,
    jumps: 1,
    aimHits: 3,
    aimAccuracy: 40,
    flickHits: 2,
    reactionLimitMs: 1250,
    trackingHits: 3,
    trackingAccuracy: 35,
    recoilShots: 8,
    recoilAccuracy: 40,
    weaponCount: 2,
    reloads: 1,
    coverSeconds: 1.2,
    botKills: 1,
    survivalHealth: 1
  },
  veteran: {
    label: "VETERAN",
    description: "Stronger consistency requirements and tighter timing.",
    botDifficulty: "NORMAL",
    movementMeters: 12,
    sprintSeconds: 2.5,
    jumps: 2,
    aimHits: 5,
    aimAccuracy: 55,
    flickHits: 4,
    reactionLimitMs: 900,
    trackingHits: 5,
    trackingAccuracy: 50,
    recoilShots: 12,
    recoilAccuracy: 55,
    weaponCount: 3,
    reloads: 1,
    coverSeconds: 2,
    botKills: 2,
    survivalHealth: 20
  },
  elite: {
    label: "ELITE",
    description: "Precision, speed and combat discipline under pressure.",
    botDifficulty: "HARD",
    movementMeters: 16,
    sprintSeconds: 4,
    jumps: 3,
    aimHits: 7,
    aimAccuracy: 70,
    flickHits: 6,
    reactionLimitMs: 650,
    trackingHits: 7,
    trackingAccuracy: 65,
    recoilShots: 16,
    recoilAccuracy: 68,
    weaponCount: 4,
    reloads: 2,
    coverSeconds: 3,
    botKills: 3,
    survivalHealth: 35
  }
};

interface ObjectiveDefinition {
  id: string;
  label: string;
  target: number;
  unit: string;
  value: number;
}

function formatObjectiveValue(value: number, unit: string): string {
  const formatted = unit === "m" || unit === "s" ? value.toFixed(1) : Math.round(value).toString();
  return formatted + (unit ? " " + unit : "");
}

export function getTrainingLesson(id: TrainingLessonId): TrainingLessonDefinition {
  return TRAINING_LESSONS.find((lesson) => lesson.id === id) ?? TRAINING_LESSONS[0]!;
}

export function getNextTrainingLesson(id: TrainingLessonId): TrainingLessonId | null {
  const index = TRAINING_LESSONS.findIndex((lesson) => lesson.id === id);
  return TRAINING_LESSONS[index + 1]?.id ?? null;
}

export function getTrainingDifficultyConfig(difficulty: TrainingDifficulty): TrainingDifficultyConfig {
  return TRAINING_DIFFICULTIES[difficulty];
}

export function getLessonObjectivePreview(
  lessonId: TrainingLessonId,
  difficulty: TrainingDifficulty
): Array<{ label: string; target: string }> {
  const config = getTrainingDifficultyConfig(difficulty);
  switch (lessonId) {
    case "movement-basics": return [{ label: "Travel distance", target: config.movementMeters + " m" }];
    case "sprint-jump": return [
      { label: "Sprint while moving", target: config.sprintSeconds + " s" },
      { label: "Complete jumps", target: config.jumps.toString() }
    ];
    case "mouse-aim": return [
      { label: "Target hits", target: config.aimHits.toString() },
      { label: "Accuracy", target: config.aimAccuracy + "%" }
    ];
    case "flick-aim": return [{ label: "Fast target hits", target: config.flickHits + " under " + config.reactionLimitMs + " ms" }];
    case "tracking": return [
      { label: "Moving target hits", target: config.trackingHits.toString() },
      { label: "Accuracy", target: config.trackingAccuracy + "%" }
    ];
    case "recoil-control": return [
      { label: "Shots fired", target: config.recoilShots.toString() },
      { label: "Accuracy", target: config.recoilAccuracy + "%" }
    ];
    case "weapon-switching": return [{ label: "Different weapons equipped", target: config.weaponCount.toString() }];
    case "reload-timing": return [{ label: "Low-magazine reloads completed", target: config.reloads.toString() }];
    case "using-cover": return [{ label: "Protected behind solid cover", target: config.coverSeconds + " s" }];
    case "ai-combat": return [
      { label: "Bot eliminations", target: config.botKills.toString() },
      { label: "Finish with health", target: config.survivalHealth + " HP" }
    ];
  }
}

export class TrainingAcademySession {
  readonly lessonId: TrainingLessonId;
  readonly difficulty: TrainingDifficulty;
  private readonly startedAt = performance.now();
  private aimDeltaSinceLastShotDeg = 0;
  private aimBurstStartedAt: number | null = null;
  private lastAimAt = 0;
  private distanceMeters = 0;
  private sprintMs = 0;
  private jumps = 0;
  private shots = 0;
  private hits = 0;
  private movingTargetHits = 0;
  private fastFlickHits = 0;
  private reactionTimes: number[] = [];
  private readonly uniqueWeapons = new Set<WeaponId>(["assaultRifle"]);
  private successfulReloads = 0;
  private coverMs = 0;
  private coverStartedAt: number | null = null;
  private botKills = 0;
  private health = 100;

  constructor(lessonId: TrainingLessonId, difficulty: TrainingDifficulty) {
    this.lessonId = lessonId;
    this.difficulty = difficulty;
  }

  record(event: TrainingTelemetryEvent): TrainingLessonSnapshot {
    const config = getTrainingDifficultyConfig(this.difficulty);
    switch (event.type) {
      case "movement":
        this.distanceMeters += Math.max(0, event.distanceDelta);
        if (event.sprinting && event.distanceDelta > 0.001) this.sprintMs += Math.max(0, event.deltaMs);
        if (event.jumpPressed) this.jumps += 1;
        break;
      case "shot": {
        const now = performance.now();
        const flickWindowMs = this.aimBurstStartedAt === null
          ? Number.POSITIVE_INFINITY
          : now - this.aimBurstStartedAt;
        const recentAim = this.lastAimAt > 0 && now - this.lastAimAt <= 260;
        const wasFlick = this.aimDeltaSinceLastShotDeg >= 8
          && flickWindowMs <= 320
          && recentAim;
        this.aimDeltaSinceLastShotDeg = 0;
        this.aimBurstStartedAt = null;
        this.lastAimAt = 0;
        this.shots += 1;
        if (event.hit) this.hits += 1;
        if (event.movingTargetHit) this.movingTargetHits += 1;
        if (event.reactionMs !== null && Number.isFinite(event.reactionMs) && event.reactionMs >= 0) {
          this.reactionTimes.push(event.reactionMs);
          if (event.hit && wasFlick && event.reactionMs <= config.reactionLimitMs) this.fastFlickHits += 1;
        }
        break;
      }
      case "weapon-switch":
        this.uniqueWeapons.add(event.previousWeaponId);
        this.uniqueWeapons.add(event.weaponId);
        break;
      case "reload-complete":
        if (event.ammoBefore <= event.magazine * 0.4 && event.durationMs <= event.reloadMs + 350) {
          this.successfulReloads += 1;
        }
        break;
      case "cover-enter":
        if (this.coverStartedAt === null) this.coverStartedAt = event.at;
        break;
      case "cover-exit":
        this.coverMs += Math.max(0, event.durationMs);
        this.coverStartedAt = null;
        break;
      case "bot-kill":
        this.botKills = Math.max(this.botKills, event.totalKills);
        break;
      case "damage":
        this.health = Math.max(0, Math.min(100, event.health));
        break;
      case "aim": {
        const now = performance.now();
        const deltaDegrees = Math.hypot(event.yawDelta, event.pitchDelta) * 180 / Math.PI;
        if (deltaDegrees > 0.05) {
          if (this.aimBurstStartedAt === null || now - this.lastAimAt > 130) {
            this.aimBurstStartedAt = now;
            this.aimDeltaSinceLastShotDeg = 0;
          }
          this.aimDeltaSinceLastShotDeg += deltaDegrees;
          this.lastAimAt = now;
        }
        break;
      }
      case "reload-start":
        break;
    }
    return this.getSnapshot();
  }

  recordStats(stats: { health: number; botKills: number }): TrainingLessonSnapshot {
    this.health = Math.max(0, Math.min(100, stats.health));
    this.botKills = Math.max(this.botKills, stats.botKills);
    return this.getSnapshot();
  }

  getSnapshot(): TrainingLessonSnapshot {
    const config = getTrainingDifficultyConfig(this.difficulty);
    const accuracy = this.shots > 0 ? Math.round((this.hits / this.shots) * 100) : 0;
    const averageReactionMs = this.reactionTimes.length > 0
      ? Math.round(this.reactionTimes.reduce((sum, value) => sum + value, 0) / this.reactionTimes.length)
      : null;
    const activeCoverMs = this.coverStartedAt === null ? 0 : Math.max(0, performance.now() - this.coverStartedAt);
    const coverSeconds = (this.coverMs + activeCoverMs) / 1000;
    const sprintSeconds = this.sprintMs / 1000;
    const definitions: ObjectiveDefinition[] = [];
    const add = (id: string, label: string, value: number, target: number, unit: string): void => {
      definitions.push({ id, label, value, target, unit });
    };

    switch (this.lessonId) {
      case "movement-basics":
        add("distance", "Travel through the range", this.distanceMeters, config.movementMeters, "m");
        break;
      case "sprint-jump":
        add("sprint", "Sprint while moving", sprintSeconds, config.sprintSeconds, "s");
        add("jumps", "Complete jumps", this.jumps, config.jumps, "");
        break;
      case "mouse-aim":
        add("hits", "Land target hits", this.hits, config.aimHits, "");
        add("accuracy", "Maintain accuracy", accuracy, config.aimAccuracy, "%");
        break;
      case "flick-aim":
        add("flicks", "Fast target hits", this.fastFlickHits, config.flickHits, "");
        break;
      case "tracking":
        add("moving-hits", "Hit moving targets", this.movingTargetHits, config.trackingHits, "");
        add("accuracy", "Maintain accuracy", accuracy, config.trackingAccuracy, "%");
        break;
      case "recoil-control":
        add("shots", "Fire a controlled sequence", this.shots, config.recoilShots, "");
        add("accuracy", "Maintain accuracy", accuracy, config.recoilAccuracy, "%");
        break;
      case "weapon-switching":
        add("weapons", "Equip different weapon classes", this.uniqueWeapons.size, config.weaponCount, "");
        break;
      case "reload-timing":
        add("reloads", "Complete a low-magazine reload", this.successfulReloads, config.reloads, "");
        break;
      case "using-cover":
        add("cover", "Stay protected behind solid cover", coverSeconds, config.coverSeconds, "s");
        break;
      case "ai-combat":
        add("kills", "Eliminate AI opponents", this.botKills, config.botKills, "");
        add("health", "Finish with health remaining", this.health, config.survivalHealth, "HP");
        break;
    }

    const objectives: TrainingObjectiveSnapshot[] = definitions.map((objective) => {
      const complete = objective.value >= objective.target;
      const progress = objective.target <= 0 ? 100 : Math.min(100, Math.max(0, objective.value / objective.target * 100));
      return {
        id: objective.id,
        label: objective.label,
        value: objective.value,
        target: objective.target,
        unit: objective.unit,
        progress,
        complete,
        displayValue: formatObjectiveValue(objective.value, objective.unit),
        displayTarget: formatObjectiveValue(objective.target, objective.unit)
      };
    });
    const completedObjectives = objectives.filter((objective) => objective.complete).length;
    return {
      lessonId: this.lessonId,
      difficulty: this.difficulty,
      objectives,
      completed: objectives.length > 0 && completedObjectives === objectives.length,
      progressPercent: objectives.length > 0 ? Math.round(completedObjectives / objectives.length * 100) : 0,
      accuracy,
      shots: this.shots,
      hits: this.hits,
      averageReactionMs,
      distanceMeters: this.distanceMeters,
      sprintSeconds,
      jumps: this.jumps,
      movingTargetHits: this.movingTargetHits,
      uniqueWeapons: this.uniqueWeapons.size,
      successfulReloads: this.successfulReloads,
      coverSeconds,
      botKills: this.botKills,
      health: this.health,
      durationMs: performance.now() - this.startedAt
    };
  }
}

export interface TrainingLessonProgress {
  completed: boolean;
  attempts: number;
  bestAccuracy: number;
  bestReactionMs: number | null;
  bestTimeMs: number | null;
  lastCompletedAt: string | null;
}

export type AcademyProgress = Record<TrainingLessonId, TrainingLessonProgress>;

const PROGRESS_KEY = "shotclash.training-academy.v1";

export function createEmptyAcademyProgress(): AcademyProgress {
  return Object.fromEntries(TRAINING_LESSONS.map((lesson) => [lesson.id, {
    completed: false,
    attempts: 0,
    bestAccuracy: 0,
    bestReactionMs: null,
    bestTimeMs: null,
    lastCompletedAt: null
  }])) as AcademyProgress;
}

export function loadAcademyProgress(): AcademyProgress {
  const empty = createEmptyAcademyProgress();
  if (typeof window === "undefined") return empty;
  try {
    const raw = window.localStorage.getItem(PROGRESS_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<Record<TrainingLessonId, Partial<TrainingLessonProgress>>>;
    for (const lesson of TRAINING_LESSONS) {
      const saved = parsed[lesson.id];
      if (!saved || typeof saved !== "object") continue;
      empty[lesson.id] = {
        completed: saved.completed === true,
        attempts: Number.isFinite(saved.attempts) ? Math.max(0, Number(saved.attempts)) : 0,
        bestAccuracy: Number.isFinite(saved.bestAccuracy) ? Math.max(0, Math.min(100, Number(saved.bestAccuracy))) : 0,
        bestReactionMs: Number.isFinite(saved.bestReactionMs) ? Math.max(0, Number(saved.bestReactionMs)) : null,
        bestTimeMs: Number.isFinite(saved.bestTimeMs) ? Math.max(0, Number(saved.bestTimeMs)) : null,
        lastCompletedAt: typeof saved.lastCompletedAt === "string" ? saved.lastCompletedAt : null
      };
    }
  } catch {
    return empty;
  }
  return empty;
}

export function persistAcademyProgress(progress: AcademyProgress): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(PROGRESS_KEY, JSON.stringify(progress));
  } catch {
    // Keep the academy playable if browser storage is unavailable or full.
  }
}

export function recordLessonAttempt(progress: AcademyProgress, lessonId: TrainingLessonId): AcademyProgress {
  return {
    ...progress,
    [lessonId]: { ...progress[lessonId], attempts: progress[lessonId].attempts + 1 }
  };
}

export function recordLessonCompletion(
  progress: AcademyProgress,
  snapshot: TrainingLessonSnapshot
): AcademyProgress {
  const current = progress[snapshot.lessonId];
  const reaction = snapshot.averageReactionMs;
  return {
    ...progress,
    [snapshot.lessonId]: {
      ...current,
      completed: true,
      bestAccuracy: Math.max(current.bestAccuracy, snapshot.accuracy),
      bestReactionMs: reaction === null
        ? current.bestReactionMs
        : current.bestReactionMs === null ? reaction : Math.min(current.bestReactionMs, reaction),
      bestTimeMs: current.bestTimeMs === null
        ? snapshot.durationMs
        : Math.min(current.bestTimeMs, snapshot.durationMs),
      lastCompletedAt: new Date().toISOString()
    }
  };
}