import { SCORESTREAKS, SCORESTREAK_ORDER, SCORESTREAK_POINTS, type ScorestreakId } from "../../shared/scorestreaks.js";
import { ChatPanel } from "./ChatPanel";
import { useEffect, useMemo, useRef, useState } from "react";
import { Client, type Room } from "@colyseus/sdk";
import { Callbacks } from "@colyseus/schema";
import { GameEngine, type GraphicsQuality, type GraphicsSettings, type PlayerSnapshot, type RuntimeStatus, type ShadowQuality, type TrainingStats } from "./game/GameEngine.js";
import type { BotDifficulty } from "./game/BotAI.js";
import { PublicMatchmakingService, type PublicRoomSummary } from "./matchmaking/PublicMatchmakingService.js";
import { PublicServerBrowser } from "./matchmaking/PublicServerBrowser.js";
import { WEAPONS, type ArenaMapId, type WeaponId } from "../../shared/gameConfig.js";
import { TrainingAcademy, TrainingLessonHUD } from "./components/TrainingAcademy.js";
import {
  TrainingAcademySession, getNextTrainingLesson, getTrainingDifficultyConfig, getTrainingLesson,
  loadAcademyProgress, persistAcademyProgress, recordLessonAttempt, recordLessonCompletion,
  type AcademyProgress
} from "./training/TrainingAcademySession.js";
import type { TrainingDifficulty, TrainingLessonId, TrainingLessonSnapshot, TrainingTelemetryEvent } from "./training/academyTypes.js";

import { ReplayLibrary } from "./components/ReplayLibrary.js";
import { ReplayRecorder } from "./game/ReplayRecorder.js";
import { ReplayPlayer } from "./game/ReplayPlayer.js";
import { loadReplay } from "./game/ReplayStorage.js";
import type { ReplayFile } from "../../shared/replay.js";

type Screen = "menu" | "game" | "academy" | "replay";
type FeedEntry = {
  id: number;
  text: string;
  kind: string;
};
type PlayerRow = {
  sessionId: string;
  name: string;
  kills: number;
  deaths: number;
  health: number;
  team: number;
  connected: boolean;
};
type ScorestreakUiState = {
  serverNow: number;
  points: number;
  maxPoints: number;
  cooldownUntil: Partial<Record<ScorestreakId, number>>;
  activeUntil: Partial<Record<ScorestreakId, number>>;
  globalCooldownUntil: number;
};
type ReconContact = { sessionId: string; x: number; z: number };
type ScanContact = { bearing: number; distanceBand: "near" | "medium" | "far" };

declare global {
  interface Window {
    __SHOTCLASH_TEST__?: {
      finishMatch: () => void;
      getPhase: () => string | undefined;
      getPlayerPosition: (name: string) => { x: number; y: number; z: number } | null;
      getPlayerStats: (name: string) => { kills: number; deaths: number; health: number; ammo: number } | null;
      shootAt: (name: string) => boolean;
    };
  }
}

const SERVER_URL = import.meta.env.VITE_GAME_SERVER_URL || (import.meta.env.PROD ? window.location.origin : "http://localhost:2567");

type ServerStatus = "checking" | "online" | "offline";
type PartyMode = "ffa" | "tdm";
type PartyPhase = "lobby" | "searching" | "inMatch";
type PartyMemberRow = {
  sessionId: string;
  name: string;
  ready: boolean;
  connected: boolean;
  joinedAt: number;
};
type PartyInfo = {
  inviteCode: string;
  leaderSessionId: string;
  maxMembers: number;
  phase: PartyPhase;
  mode: PartyMode;
  mapId: ArenaMapId;
  members: PartyMemberRow[];
};
type PartyMatchMeta = { mode: PartyMode; mapId: ArenaMapId };
type MapVoteState = { maps: Array<{ id: string; name: string; description: string; votes: number }>; totalVotes: number; voterCount: number; votedSessionIds: string[]; selectedMapId: string | null; recentMaps: string[] };

function waitForInitialRoomState(
  room: Room,
  collection: "players" | "members",
  signal?: AbortSignal
): Promise<void> {
  const hasCollection = (): boolean => Boolean((room.state as any)?.[collection]);
  if (hasCollection()) return Promise.resolve();

  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const cleanup = (): void => {
      window.clearTimeout(timeout);
      room.onStateChange.remove(onStateChange);
      room.onLeave.remove(onLeave);
      signal?.removeEventListener("abort", onAbort);
    };
    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve();
    };
    const onStateChange = (state: any): void => {
      if (state?.[collection]) finish();
    };
    const onLeave = (code: number, reason?: string): void => {
      finish(new Error(reason || `The room disconnected before its initial ${collection} state arrived (code ${code}).`));
    };
    const onAbort = (): void => finish(new Error("Room connection was cancelled."));
    const timeout = window.setTimeout(
      () => finish(new Error(`Timed out waiting for the room's initial ${collection} state. Please retry.`)),
      10_000
    );

    room.onStateChange(onStateChange);
    room.onLeave(onLeave);
    signal?.addEventListener("abort", onAbort, { once: true });
    // Close the race where the full state arrives as the listeners are attached.
    if (hasCollection()) finish();
    if (signal?.aborted) onAbort();
  });
}

function readStoredString(key: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  try { return window.localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}

function readStoredNumber(key: string, fallback: number, min: number, max: number): number {
  if (typeof window === "undefined") return fallback;
  try { const stored = window.localStorage.getItem(key); if (stored === null) return fallback; const value = Number(stored); return Number.isFinite(value) && value >= min && value <= max ? value : fallback; }
  catch { return fallback; }
}
function readStoredEnum<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  const value = readStoredString(key, fallback); return allowed.includes(value as T) ? value as T : fallback;
}
function formatReplayTime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  return Math.floor(safe / 60).toString().padStart(2, "0") + ":" + (safe % 60).toString().padStart(2, "0");
}
type GraphicsPreset = "LOW" | "MEDIUM" | "HIGH" | "CUSTOM";
const GRAPHICS_PRESETS: Record<Exclude<GraphicsPreset, "CUSTOM">, GraphicsSettings> = {
  LOW: { renderScale: 0.75, shadowQuality: "LOW", textureQuality: "LOW", effectsQuality: "LOW", fieldOfView: 90 },
  MEDIUM: { renderScale: 1, shadowQuality: "MEDIUM", textureQuality: "MEDIUM", effectsQuality: "MEDIUM", fieldOfView: 90 },
  HIGH: { renderScale: 1.25, shadowQuality: "HIGH", textureQuality: "HIGH", effectsQuality: "HIGH", fieldOfView: 90 }
};
export default function App() {
  const [screen, setScreen] = useState<Screen>("menu");
  const [gameSessionKey, setGameSessionKey] = useState(0);
  const [nickname, setNickname] = useState(() => readStoredString("shotclash.nickname", "Rookie").slice(0, 16));
  const [mouseSensitivity, setMouseSensitivity] = useState(() => readStoredNumber("shotclash.sensitivity", 0.0021, 0.0005, 0.005));
  const [masterVolume, setMasterVolume] = useState(() => readStoredNumber("shotclash.volume", 0.38, 0, 1));
  const [graphicsPreset, setGraphicsPreset] = useState<GraphicsPreset>(() => readStoredEnum("shotclash.graphicsPreset", "MEDIUM", ["LOW", "MEDIUM", "HIGH", "CUSTOM"] as const));
  const [renderScale, setRenderScale] = useState(() => readStoredNumber("shotclash.renderScale", 1, 0.5, 1.5));
  const [shadowQuality, setShadowQuality] = useState<ShadowQuality>(() => readStoredEnum("shotclash.shadowQuality", "MEDIUM", ["OFF", "LOW", "MEDIUM", "HIGH"] as const));
  const [textureQuality, setTextureQuality] = useState<GraphicsQuality>(() => readStoredEnum("shotclash.textureQuality", "MEDIUM", ["LOW", "MEDIUM", "HIGH"] as const));
  const [effectsQuality, setEffectsQuality] = useState<GraphicsQuality>(() => readStoredEnum("shotclash.effectsQuality", "MEDIUM", ["LOW", "MEDIUM", "HIGH"] as const));
  const [fieldOfView, setFieldOfView] = useState(() => readStoredNumber("shotclash.fov", 90, 70, 110));
  const [gamepadDeadZone, setGamepadDeadZone] = useState(() => readStoredNumber("shotclash.gamepadDeadZone", 0.16, 0.05, 0.4));
  const [gamepadLookSensitivity, setGamepadLookSensitivity] = useState(() => readStoredNumber("shotclash.gamepadLookSensitivity", 2.2, 0.5, 5));
  const [runtimeStatus, setRuntimeStatus] = useState<RuntimeStatus | null>(null);
  const [gamepadStatus, setGamepadStatus] = useState("");
  const [showSettings, setShowSettings] = useState(false);
  const [connection, setConnection] = useState("CHECKING SERVER");
  const [serverStatus, setServerStatus] = useState<ServerStatus>("checking");
  const [isLaunching, setIsLaunching] = useState(false);
  const [isBooting, setIsBooting] = useState(false);
  const [isPaused, setIsPaused] = useState(false);
  const [damageDirection, setDamageDirection] = useState<number | null>(null);
  const [error, setError] = useState("");
  const [health, setHealth] = useState(100);
  const [ammo, setAmmo] = useState(30);
  const [weaponId, setWeaponId] = useState<WeaponId>("assaultRifle");
  const [kills, setKills] = useState(0);
  const [deaths, setDeaths] = useState(0);
  const [players, setPlayers] = useState<PlayerRow[]>([]);
  const [feed, setFeed] = useState<FeedEntry[]>([]);
  const [showScoreboard, setShowScoreboard] = useState(false);
  const [hitMarker, setHitMarker] = useState(false);
  const [matchSeconds, setMatchSeconds] = useState(300);
  const [matchEnd, setMatchEnd] = useState("");
  const [showReplayLibrary, setShowReplayLibrary] = useState(false);
  const [replayFile, setReplayFile] = useState<ReplayFile | null>(null);
  const [replayTime, setReplayTime] = useState(0);
  const [replayPlaying, setReplayPlaying] = useState(true);
  const [replaySpeed, setReplaySpeed] = useState(1);
  const [replayPerspective, setReplayPerspective] = useState("");
  const [replayView, setReplayView] = useState<"first" | "third">("first");
  const [recordingReady, setRecordingReady] = useState(false);
  const [replayId, setReplayId] = useState<string | null>(null);
  const [replayError, setReplayError] = useState("");
  const [mapVote, setMapVote] = useState<MapVoteState | null>(null);
  const [gameMode, setGameMode] = useState<"ffa" | "tdm" | "practice" | "bots">("ffa");
  const [activeMode, setActiveMode] = useState<"ffa" | "tdm" | "practice" | "bots">("ffa");
  const [mapId, setMapId] = useState<ArenaMapId>(() => readStoredString("shotclash.map", "industrial") === "cargo" ? "cargo" : "industrial");
  const pendingMapVoteSelectionRef = useRef<ArenaMapId | null>(null);
  const [maxPlayers, setMaxPlayers] = useState(8);
  const [scoreLimit, setScoreLimit] = useState(20);
  const [matchMinutes, setMatchMinutes] = useState(5);
  const [privateAction, setPrivateAction] = useState<"public" | "create" | "join" | "party">("public");
  const [publicRoomId, setPublicRoomId] = useState("");
  const [roomCode, setRoomCode] = useState("");
  const [partyInfo, setPartyInfo] = useState<PartyInfo | null>(null);
  const [partyJoinCode, setPartyJoinCode] = useState("");
  const [partyBusy, setPartyBusy] = useState(false);
  const [partyStatus, setPartyStatus] = useState("NOT IN A PARTY");
  const [activeRoomCode, setActiveRoomCode] = useState("");
  const [activeMaxPlayers, setActiveMaxPlayers] = useState(8);
  const [redScore, setRedScore] = useState(0);
  const [blueScore, setBlueScore] = useState(0);
  const [scorestreakState, setScorestreakState] = useState<ScorestreakUiState>({ serverNow: Date.now(), points: 0, maxPoints: SCORESTREAK_POINTS.maximum, cooldownUntil: {}, activeUntil: {}, globalCooldownUntil: 0 });
  const [scorestreakNow, setScorestreakNow] = useState(() => Date.now());
  const [reconContacts, setReconContacts] = useState<ReconContact[]>([]);
  const [scanContacts, setScanContacts] = useState<ScanContact[]>([]);
  const [remoteShots, setRemoteShots] = useState(0);
  const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>("NORMAL");
  const [combatFeedback, setCombatFeedback] = useState<{ text: string; kind: string } | null>(null);
  const [trainingStats, setTrainingStats] = useState<TrainingStats>({
    score: 0, hits: 0, shots: 0, accuracy: 0, ammo: 30, magazine: 30,
    weaponId: "assaultRifle", reloading: false, lastShotHit: false, health: 100,
    botKills: 0, deaths: 0, botsAlive: 0, lastEvent: null, eventId: 0
  });
  const [activeLessonId, setActiveLessonId] = useState<TrainingLessonId | null>(null);
  const [academyDifficulty, setAcademyDifficulty] = useState<TrainingDifficulty>("rookie");
  const [academyProgress, setAcademyProgress] = useState<AcademyProgress>(() => loadAcademyProgress());
  const [academySnapshot, setAcademySnapshot] = useState<TrainingLessonSnapshot | null>(null);
  const activeLessonIdRef = useRef<TrainingLessonId | null>(null);
  const academySessionRef = useRef<TrainingAcademySession | null>(null);
  const academyCompletionRef = useRef(false);
  const lastAcademyUiUpdate = useRef(0);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const roomRef = useRef<Room | null>(null);
  const partyRoomRef = useRef<Room | null>(null);
  const partyClientRef = useRef<Client | null>(null);
  const pendingPartyReservationRef = useRef<unknown>(null);
  const pendingPartyMatchRef = useRef<PartyMatchMeta | null>(null);
  const serverShuttingDown = useRef(false);
  const engineRef = useRef<GameEngine | null>(null);
  const replayRecorderRef = useRef<ReplayRecorder | null>(null);
  const replayPlayerRef = useRef<ReplayPlayer | null>(null);
  const replayPerspectiveRef = useRef("");
  const replayViewRef = useRef<"first" | "third">("first");
  replayPerspectiveRef.current = replayPerspective;
  replayViewRef.current = replayView;
  const replayMarkers = useMemo(() => replayFile?.events.filter((event) => event.type === "kill" || event.type === "death") ?? [], [replayFile]);
  const launchLock = useRef(false);
  const feedId = useRef(0);
  const playersSignature = useRef("");
  const localPoseRef = useRef({ x: 0, z: 0, yaw: 0 });
  const scorestreakClockOffsetRef = useRef(0);
  const hitMarkerTimers = useRef(new Set<number>());
  const feedTimers = useRef(new Set<number>());
  const lastTrainingEventId = useRef(0);
  const combatFeedbackTimer = useRef<number | null>(null);

  const showHitMarker = (): void => {
    setHitMarker(true);
    const timer = window.setTimeout(() => {
      hitMarkerTimers.current.delete(timer);
      setHitMarker(false);
    }, 115);
    hitMarkerTimers.current.add(timer);
  };

  const publishAcademySnapshot = (snapshot: TrainingLessonSnapshot): void => {
    setAcademySnapshot(snapshot);
    const lessonId = activeLessonIdRef.current;
    if (snapshot.completed && lessonId === snapshot.lessonId && !academyCompletionRef.current) {
      academyCompletionRef.current = true;
      setAcademyProgress((current) => {
        const next = recordLessonCompletion(current, snapshot);
        persistAcademyProgress(next);
        return next;
      });
      engineRef.current?.setPaused(true);
    }
  };

  const recordAcademyTelemetry = (event: TrainingTelemetryEvent): void => {
    const session = academySessionRef.current;
    if (!session) return;
    const snapshot = session.record(event);
    const now = performance.now();
    if (snapshot.completed || now - lastAcademyUiUpdate.current >= 120) {
      lastAcademyUiUpdate.current = now;
      publishAcademySnapshot(snapshot);
    }
  };

  const recordAcademyStats = (stats: TrainingStats): void => {
    const session = academySessionRef.current;
    if (!session) return;
    const snapshot = session.recordStats({ health: stats.health, botKills: stats.botKills });
    const now = performance.now();
    if (snapshot.completed || now - lastAcademyUiUpdate.current >= 120) {
      lastAcademyUiUpdate.current = now;
      publishAcademySnapshot(snapshot);
    }
  };

  const applyGraphicsPreset = (preset: Exclude<GraphicsPreset, "CUSTOM">): void => {
    const g=GRAPHICS_PRESETS[preset];setGraphicsPreset(preset);setRenderScale(g.renderScale);setShadowQuality(g.shadowQuality);setTextureQuality(g.textureQuality);setEffectsQuality(g.effectsQuality);setFieldOfView(g.fieldOfView);
  };
  const markGraphicsCustom=():void=>setGraphicsPreset("CUSTOM");
  const renderSettingsPanel=(prefix:string)=>(
    <div className="settings-panel settings-panel-expanded">
      <div className="settings-group"><div className="settings-group-title">INPUT & AUDIO</div>
        <label htmlFor={prefix+"-mouse-sensitivity"}><span>MOUSE SENSITIVITY</span><b>{(mouseSensitivity*1000).toFixed(1)}</b></label>
        <input id={prefix+"-mouse-sensitivity"} type="range" min="0.0005" max="0.005" step="0.0001" value={mouseSensitivity} onChange={e=>setMouseSensitivity(Number(e.target.value))}/>
        <label htmlFor={prefix+"-master-volume"}><span>MASTER VOLUME</span><b>{Math.round(masterVolume*100)}%</b></label>
        <input id={prefix+"-master-volume"} type="range" min="0" max="1" step="0.05" value={masterVolume} onChange={e=>setMasterVolume(Number(e.target.value))}/>
      </div>
      <div className="settings-group"><div className="settings-group-title">GRAPHICS · LOCAL VISUAL QUALITY ONLY</div>
        <label htmlFor={prefix+"-graphics-preset"}><span>PRESET</span><b>{graphicsPreset}</b></label>
        <select id={prefix+"-graphics-preset"} value={graphicsPreset} onChange={e=>{const p=e.target.value as GraphicsPreset;if(p==="CUSTOM")setGraphicsPreset(p);else applyGraphicsPreset(p);}}>
          <option value="LOW">LOW</option><option value="MEDIUM">MEDIUM</option><option value="HIGH">HIGH</option><option value="CUSTOM">CUSTOM</option>
        </select>
        <label htmlFor={prefix+"-render-scale"}><span>RENDER RESOLUTION</span><b>{Math.round(renderScale*100)}%</b></label>
        <input id={prefix+"-render-scale"} type="range" min="0.5" max="1.5" step="0.05" value={renderScale} onChange={e=>{setRenderScale(Number(e.target.value));markGraphicsCustom();}}/>
        <label htmlFor={prefix+"-shadow-quality"}><span>SHADOW QUALITY</span><b>{shadowQuality}</b></label>
        <select id={prefix+"-shadow-quality"} value={shadowQuality} onChange={e=>{setShadowQuality(e.target.value as ShadowQuality);markGraphicsCustom();}}>
          <option value="OFF">OFF</option><option value="LOW">LOW</option><option value="MEDIUM">MEDIUM</option><option value="HIGH">HIGH</option>
        </select>
        <label htmlFor={prefix+"-texture-quality"}><span>TEXTURE FILTERING</span><b>{textureQuality}</b></label>
        <select id={prefix+"-texture-quality"} value={textureQuality} onChange={e=>{setTextureQuality(e.target.value as GraphicsQuality);markGraphicsCustom();}}>
          <option value="LOW">LOW</option><option value="MEDIUM">MEDIUM</option><option value="HIGH">HIGH</option>
        </select>
        <label htmlFor={prefix+"-effects-quality"}><span>EFFECTS QUALITY</span><b>{effectsQuality}</b></label>
        <select id={prefix+"-effects-quality"} value={effectsQuality} onChange={e=>{setEffectsQuality(e.target.value as GraphicsQuality);markGraphicsCustom();}}>
          <option value="LOW">LOW</option><option value="MEDIUM">MEDIUM</option><option value="HIGH">HIGH</option>
        </select>
        <label htmlFor={prefix+"-fov"}><span>FIELD OF VIEW</span><b>{fieldOfView}°</b></label>
        <input id={prefix+"-fov"} type="range" min="70" max="110" step="1" value={fieldOfView} onChange={e=>{setFieldOfView(Number(e.target.value));markGraphicsCustom();}}/>
        <small className="settings-note">Rendering options do not change movement, hitboxes, map geometry or collision.</small>
      </div>
      <div className="settings-group"><div className="settings-group-title">GAMEPAD</div>
        <div className="gamepad-state">{gamepadStatus?"CONNECTED · "+gamepadStatus:"NO CONTROLLER DETECTED · CONNECT A STANDARD GAMEPAD"}</div>
        <label htmlFor={prefix+"-gamepad-deadzone"}><span>STICK DEAD ZONE</span><b>{Math.round(gamepadDeadZone*100)}%</b></label>
        <input id={prefix+"-gamepad-deadzone"} type="range" min="0.05" max="0.4" step="0.01" value={gamepadDeadZone} onChange={e=>setGamepadDeadZone(Number(e.target.value))}/>
        <label htmlFor={prefix+"-gamepad-sensitivity"}><span>LOOK SENSITIVITY</span><b>{gamepadLookSensitivity.toFixed(1)}×</b></label>
        <input id={prefix+"-gamepad-sensitivity"} type="range" min="0.5" max="5" step="0.1" value={gamepadLookSensitivity} onChange={e=>setGamepadLookSensitivity(Number(e.target.value))}/>
        <small className="settings-note">Left stick move · right stick look · RT fire · LT aim · A jump · B reload · Y / D-pad switch weapon.</small>
      </div>
      <button onClick={toggleFullscreen}>TOGGLE FULLSCREEN ↗</button>
    </div>
  );
  const refreshPartyInfo = (room: Room): void => {
    const state = room.state as any;
    if (!state?.members) return;
    const members: PartyMemberRow[] = [];
    state.members.forEach((member: any, sessionId: string) => {
      members.push({
        sessionId,
        name: member.name,
        ready: member.ready,
        connected: member.connected !== false,
        joinedAt: member.joinedAt
      });
    });
    members.sort((a, b) => a.joinedAt - b.joinedAt);
    const phase = state.phase as PartyPhase;
    setPartyInfo({
      inviteCode: state.inviteCode,
      leaderSessionId: state.leaderSessionId,
      maxMembers: state.maxMembers,
      phase,
      mode: state.mode === "tdm" ? "tdm" : "ffa",
      mapId: state.mapId === "cargo" ? "cargo" : "industrial",
      members
    });
    setPartyStatus(members.some((member) => !member.connected)
      ? "RECONNECTING"
      : phase === "searching" ? "SEARCHING FOR SQUAD MATCH"
        : phase === "inMatch" ? "IN MATCH" : "CONNECTED");
  };

  const attachPartyRoom = (room: Room, client: Client): void => {
    partyRoomRef.current = room;
    partyClientRef.current = client;
    setPartyStatus("CONNECTED");
    refreshPartyInfo(room);
    const refresh = (): void => refreshPartyInfo(room);
    const stateCallbacks: any = Callbacks.get(room as any);
    const stateUnsubscribers: Array<() => void> = [];
    const bindMember = (member: any): void => {
      stateUnsubscribers.push(stateCallbacks.onChange(member, refresh));
      refresh();
    };
    stateUnsubscribers.push(stateCallbacks.onChange(room.state as any, refresh));
    stateUnsubscribers.push(stateCallbacks.onAdd("members", bindMember));
    stateUnsubscribers.push(stateCallbacks.onRemove("members", refresh));
    room.onMessage("party:error", (payload: { message?: string }) => {
      setPartyStatus("CONNECTED");
      setError(payload.message || "Party action could not be completed.");
    });
    room.onMessage("party:matchmakingError", (payload: { message?: string }) => {
      setPartyStatus("CONNECTED");
      setError(payload.message || "Party matchmaking could not be completed.");
    });
    room.onMessage("party:kicked", (payload: { message?: string }) => {
      setError(payload.message || "You were removed from the party.");
      if (partyRoomRef.current === room) {
        partyRoomRef.current = null;
        partyClientRef.current = null;
        setPartyInfo(null);
        setPartyStatus("NOT IN A PARTY");
      }
      void room.leave().catch(() => undefined);
    });
    room.onMessage("party:matchFound", (reservation: unknown) => {
      if (launchLock.current || !reservation) return;
      const state = room.state as any;
      const matchMeta: PartyMatchMeta = {
        mode: state.mode === "tdm" ? "tdm" : "ffa",
        mapId: state.mapId === "cargo" ? "cargo" : "industrial"
      };
      pendingPartyReservationRef.current = reservation;
      pendingPartyMatchRef.current = matchMeta;
      setPartyStatus("IN MATCH");
      setGameMode(matchMeta.mode);
      setMapId(matchMeta.mapId);
      beginMatch("party", matchMeta.mode);
    });
    room.onDrop(() => setPartyStatus("RECONNECTING"));
    room.onReconnect(() => setPartyStatus("CONNECTED"));
    room.onLeave((code) => {
      stateUnsubscribers.forEach((unsubscribe) => unsubscribe());
      stateUnsubscribers.length = 0;
      if (partyRoomRef.current !== room) return;
      partyRoomRef.current = null;
      partyClientRef.current = null;
      setPartyInfo(null);
      setPartyStatus("NOT IN A PARTY");
      if (code !== 4000 && code !== 4003) setError("Party connection ended. Create or join the party again.");
    });
  };

  useEffect(() => {
    if (screen !== "menu") return;
    let mounted = true;
    let controller: AbortController | null = null;
    const checkServer = async (): Promise<void> => {
      controller?.abort();
      controller = new AbortController();
      const timeout = window.setTimeout(() => controller?.abort(), 3000);
      try {
        const baseUrl = SERVER_URL.endsWith("/") ? SERVER_URL.slice(0, -1) : SERVER_URL;
        const response = await fetch(baseUrl + "/health", { signal: controller.signal });
        const payload = await response.json() as { status?: string; ok?: boolean; ready?: boolean };
        if (!response.ok || (payload.ready !== true && payload.ok !== true && payload.status !== "ok" && payload.status !== "ready")) {
          throw new Error("Game server health check failed.");
        }
        if (mounted) setServerStatus("online");
      } catch {
        if (mounted) setServerStatus("offline");
      } finally {
        window.clearTimeout(timeout);
      }
    };
    void checkServer();
    const interval = window.setInterval(() => { void checkServer(); }, 15000);
    return () => {
      mounted = false;
      window.clearInterval(interval);
      controller?.abort();
    };
  }, [screen]);

  useEffect(() => {
    try {
      window.localStorage.setItem("shotclash.nickname", nickname);
      window.localStorage.setItem("shotclash.sensitivity", String(mouseSensitivity));
      window.localStorage.setItem("shotclash.volume", String(masterVolume));
      window.localStorage.setItem("shotclash.map", mapId);
      window.localStorage.setItem("shotclash.graphicsPreset",graphicsPreset);
      window.localStorage.setItem("shotclash.renderScale",String(renderScale));
      window.localStorage.setItem("shotclash.shadowQuality",shadowQuality);
      window.localStorage.setItem("shotclash.textureQuality",textureQuality);
      window.localStorage.setItem("shotclash.effectsQuality",effectsQuality);
      window.localStorage.setItem("shotclash.fov",String(fieldOfView));
      window.localStorage.setItem("shotclash.gamepadDeadZone",String(gamepadDeadZone));
      window.localStorage.setItem("shotclash.gamepadLookSensitivity",String(gamepadLookSensitivity));
    } catch { /* Browser storage may be unavailable. */ }
  }, [nickname,mouseSensitivity,masterVolume,mapId,graphicsPreset,renderScale,shadowQuality,textureQuality,effectsQuality,fieldOfView,gamepadDeadZone,gamepadLookSensitivity]);
  useEffect(()=>{
    engineRef.current?.setGraphicsSettings({renderScale,shadowQuality,textureQuality,effectsQuality,fieldOfView});
    engineRef.current?.setGamepadSettings({deadZone:gamepadDeadZone,lookSensitivity:gamepadLookSensitivity});
  },[renderScale,shadowQuality,textureQuality,effectsQuality,fieldOfView,gamepadDeadZone,gamepadLookSensitivity]);

  useEffect(() => {
    if (screen !== "game" || !canvasRef.current) return;
    setIsBooting(true);
    setIsPaused(false);
    setConnection("INITIALIZING GAME");

    let cancelled = false;
    const bootController = new AbortController();
    let engine: GameEngine | null = null;
    let room: Room | null = null;

    const boot = async (): Promise<void> => {
      let inviteDetails: { roomId: string; mode: "ffa" | "tdm"; mapId: ArenaMapId } | null = null;
      const partyMatchMeta = privateAction === "party" ? pendingPartyMatchRef.current : null;
      const partyReservation = privateAction === "party" ? pendingPartyReservationRef.current : null;
      if (privateAction === "party" && (!partyMatchMeta || !partyReservation)) {
        throw new Error("The party match reservation has expired. Ask the leader to search again.");
      }
      if (privateAction === "join") {
        setConnection("VALIDATING INVITE CODE");
        const response = await fetch(
          SERVER_URL.replace(/\/$/, "") + "/api/invite/" + encodeURIComponent(roomCode.trim().toUpperCase()),
          { signal: bootController.signal }
        );
        const payload = await response.json() as { roomId?: string; mode?: "ffa" | "tdm"; mapId?: ArenaMapId; error?: string };
        if (cancelled) return;
        if (!response.ok || !payload.roomId) throw new Error(payload.error || "That private invite code is invalid or the room has closed.");
        inviteDetails = { roomId: payload.roomId, mode: payload.mode ?? "ffa", mapId: payload.mapId ?? "industrial" };
      }
      engine = new GameEngine(canvasRef.current!, partyMatchMeta?.mapId ?? inviteDetails?.mapId ?? mapId);
      engine.setPauseHandler(paused=>{setIsPaused(paused);if(paused)setShowScoreboard(false);});
      engine.setDamageDirectionHandler(angle=>{setDamageDirection(angle);window.setTimeout(()=>setDamageDirection(null),520);});
      engine.setTrainingTelemetryHandler(recordAcademyTelemetry);
      engine.setRuntimeStatusHandler(setRuntimeStatus);
      engine.setGamepadStatusHandler((connected,id)=>setGamepadStatus(connected?(id||"CONTROLLER CONNECTED"):""));
      engine.setGraphicsSettings({renderScale,shadowQuality,textureQuality,effectsQuality,fieldOfView});
      engine.setGamepadSettings({deadZone:gamepadDeadZone,lookSensitivity:gamepadLookSensitivity});
      engine.setPaused(true);
      await engine.start();
      engineRef.current=engine;
      engine.setBotDifficulty(botDifficulty);
      engine.setSensitivity(mouseSensitivity);
      engine.setAudioVolume(masterVolume);
      if (cancelled) {
        engine.dispose();
        return;
      }

      if (gameMode === "practice" || gameMode === "bots") {
        setActiveMode(gameMode);
        setConnection(gameMode === "bots" ? "LOCAL BOT SKIRMISH" : "LOCAL TRAINING");
        setActiveRoomCode("");
        setHealth(100);
        engine.setTrainingMode(true, (stats) => {
          setTrainingStats(stats);
          recordAcademyStats(stats);
          setHealth(stats.health);
          setAmmo(stats.ammo);
          setWeaponId(stats.weaponId);
          if (stats.lastShotHit) showHitMarker();
          if (stats.lastEvent && stats.eventId !== lastTrainingEventId.current) {
            lastTrainingEventId.current = stats.eventId;
            const feedback = stats.lastEvent === "kill"
              ? { text: "ELIMINATION", kind: "kill" }
              : stats.lastEvent === "damage"
                ? { text: "TAKING FIRE", kind: "damage" }
                : stats.lastEvent === "respawn"
                  ? { text: "REDEPLOYED", kind: "respawn" }
                  : { text: "HIT CONFIRMED", kind: "hit" };
            setCombatFeedback(feedback);
            if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
            combatFeedbackTimer.current = window.setTimeout(() => {
              setCombatFeedback(null);
              combatFeedbackTimer.current = null;
            }, stats.lastEvent === "damage" ? 620 : 820);
          }
        }, { bots: gameMode === "bots" });
        engine.setPaused(false);
        setIsBooting(false);
        setIsLaunching(false);
        launchLock.current = false;
        return;
      }

      setConnection("CONNECTING TO ARENA");
      const client = privateAction === "party" && partyClientRef.current
        ? partyClientRef.current
        : new Client(SERVER_URL);
      if (privateAction === "party") {
        room = await client.consumeSeatReservation(partyReservation as any);
        pendingPartyReservationRef.current = null;
        pendingPartyMatchRef.current = null;
      } else if (privateAction === "create") {
        room = await client.create("private", {
          name: nickname, mode: gameMode === "tdm" ? "tdm" : "ffa",
          privateRoom: true, mapId, settings: { maxPlayers, scoreLimit, matchMinutes }
        });
      } else if (privateAction === "join") {
        if (!inviteDetails) throw new Error("Private room details were not found.");
        room = await client.joinById(inviteDetails.roomId, { name: nickname, inviteCode: roomCode.trim().toUpperCase() });
      } else {
        const matchmaking = new PublicMatchmakingService(client, SERVER_URL);
        const mode = gameMode === "tdm" ? "tdm" : "ffa";
        room = publicRoomId
          ? await matchmaking.joinListedRoom(publicRoomId, nickname, mode, mapId)
          : await matchmaking.quickMatch({ mode, name: nickname, mapId });
      }
      if (cancelled) {
        await room.leave();
        engine.dispose();
        return;
      }

      // join/create resolves before Colyseus decodes the initial ROOM_STATE.
      // Wait until the authoritative collection exists before touching it.
      if (!(room.state as any)?.players) setConnection("SYNCING ARENA STATE");
      await waitForInitialRoomState(room, "players", bootController.signal);

      if (cancelled) {
        await room.leave();
        engine.dispose();
        return;
      }

      roomRef.current = room;
      replayRecorderRef.current = new ReplayRecorder();
      let shotSequence = 0;
      if (import.meta.env.DEV || import.meta.env.VITE_ENABLE_TEST_HOOKS === "true") {
        window.__SHOTCLASH_TEST__ = {
          finishMatch: () => room?.send("test:finish"),
          getPhase: () => room?.state.phase,
          getPlayerPosition: (name: string) => {
            let position: { x: number; y: number; z: number } | null = null;
            room?.state.players.forEach((player: any) => {
              if (player.name === name) position = { x: player.x, y: player.y, z: player.z };
            });
            return position;
          },
          getPlayerStats: (name: string) => {
            let stats: { kills: number; deaths: number; health: number; ammo: number } | null = null;
            room?.state.players.forEach((player: any) => {
              if (player.name === name) stats = { kills: player.kills, deaths: player.deaths, health: player.health, ammo: player.ammo };
            });
            return stats;
          },
          shootAt: (name: string) => {
            const shooter = room?.state.players.get(room.sessionId);
            let target: any = null;
            room?.state.players.forEach((player: any) => {
              if (player.name === name) target = player;
            });
            if (!shooter || !target || target.health <= 0 || room?.state.phase !== "live") return false;
            const dx = target.x - shooter.x;
            const dy = target.y - shooter.y;
            const dz = target.z - shooter.z;
            const yaw = Math.atan2(-dx, -dz);
            const pitch = Math.atan2(dy, Math.hypot(dx, dz));
            room.send("shoot", { yaw, pitch, sequence: ++shotSequence, clientTimestamp: Date.now() });
            return true;
          }
        };
      }
      room.onMessage("telemetryPing", (payload: { nonce: number }) => {
        room?.send("telemetryPong", { nonce: payload.nonce });
      });
      setActiveMode(room.state.mode === "tdm" ? "tdm" : "ffa");
      setActiveRoomCode(privateAction === "public" || privateAction === "party" ? "" : (room.state.inviteCode || room.roomId));
      setActiveMaxPlayers(room.state.maxPlayers ?? 8);
      setRedScore(room.state.redScore ?? 0);
      setBlueScore(room.state.blueScore ?? 0);
      setRemoteShots(0);
      setMatchSeconds(room.state.remainingSeconds ?? 300);
      engine.setNetworkHandlers({
        onInput: (input) => { try { room?.send("input", input); } catch { /* reconnect will resume with the next sequence */ } },
        onShoot: (aim) => room?.send("shoot", {
          ...aim,
          sequence: ++shotSequence,
          clientTimestamp: Date.now()
        }),
        onReload: () => room?.send("reload"),
        onEquip: (selectedWeapon) => room?.send("equip", { weaponId: selectedWeapon })
      });

      const refreshRows = (): void => {
        if (!room || serverShuttingDown.current) return;
        const rows: PlayerRow[] = [];
        room.state.players.forEach((player: any, sessionId: string) => {
          rows.push({
            sessionId,
            name: player.name,
            kills: player.kills,
            deaths: player.deaths,
            health: player.health,
            team: player.team,
            connected: player.connected !== false
          });
        });
        rows.sort((a, b) => b.kills - a.kills || a.deaths - b.deaths);
        const signature = rows.map((row) => [row.sessionId, row.name, row.kills, row.deaths, row.health, row.team, row.connected].join(":")).join("|");
        if (signature !== playersSignature.current) {
          playersSignature.current = signature;
          setPlayers(rows);
        }
      };

      const stateCallbacks: any = Callbacks.get(room as any);
      const stateUnsubscribers: Array<() => void> = [];
      const boundPlayers = new Set<string>();
      const bindPlayer = (player: any, sessionId: string): void => {
        if (boundPlayers.has(sessionId)) return;
        boundPlayers.add(sessionId);
        let initialized = false;
        let previousHealth = player.health;
        let previousAmmo = player.ammo;
        let previousKills = player.kills;
        let previousDeaths = player.deaths;
        let previousWeaponId = player.weaponId;
        const syncPlayer = (): void => {
          if (!engine) return;
          const snapshot: PlayerSnapshot = {
            name: player.name,
            x: player.x,
            y: player.y,
            z: player.z,
            yaw: player.yaw,
            team: player.team,
            vx: player.vx,
            vy: player.vy,
            vz: player.vz,
            grounded: player.grounded,
            jumpHeld: player.jumpHeld,
            lastProcessedInput: player.lastProcessedInput,
            serverTick: player.serverTick
          };
          if (sessionId === room?.sessionId) {
            localPoseRef.current = { x: player.x, z: player.z, yaw: player.yaw };
            if (!initialized || (previousHealth <= 0 && player.health > 0)) {
              engine.setLocalPosition(snapshot);
            } else {
              engine.reconcileMovement(snapshot);
            }
            if (!initialized || player.health !== previousHealth) setHealth(player.health);
            if (!initialized || player.ammo !== previousAmmo) setAmmo(player.ammo);
            if (!initialized || player.kills !== previousKills) setKills(player.kills);
            if (!initialized || player.deaths !== previousDeaths) setDeaths(player.deaths);
            if (!initialized || player.weaponId !== previousWeaponId) {
              setWeaponId(player.weaponId as WeaponId);
              engine.setWeaponVisual(player.weaponId as WeaponId);
            }
            initialized = true;
            previousHealth = player.health;
            previousAmmo = player.ammo;
            previousKills = player.kills;
            previousDeaths = player.deaths;
            previousWeaponId = player.weaponId;
          } else {
            engine.upsertRemotePlayer(sessionId, snapshot);
          }
          refreshRows();
        };
        syncPlayer();
        stateUnsubscribers.push(stateCallbacks.onChange(player, syncPlayer));
      };

      // Callbacks.get() immediately visits players already present and also
      // subscribes to future additions/removals using the schema v5 API.
      stateUnsubscribers.push(stateCallbacks.onAdd("players", bindPlayer));
      stateUnsubscribers.push(stateCallbacks.onRemove("players", (_player: any, sessionId: string) => {
        boundPlayers.delete(sessionId);
        engine?.removeRemotePlayer(sessionId);
        refreshRows();
      }));

      let observedPhase = room.state.phase;
      stateUnsubscribers.push(stateCallbacks.onChange(room.state as any, () => {
        const nextSeconds = room?.state.remainingSeconds ?? 300;
        const nextRed = room?.state.redScore ?? 0;
        const nextBlue = room?.state.blueScore ?? 0;
        setMatchSeconds((current) => current === nextSeconds ? current : nextSeconds);
        setRedScore((current) => current === nextRed ? current : nextRed);
        setBlueScore((current) => current === nextBlue ? current : nextBlue);
        const inviteCode = room?.state.inviteCode;
        if (privateAction !== "public" && inviteCode) setActiveRoomCode(inviteCode);
        const nextMaxPlayers = room?.state.maxPlayers ?? 8;
        setActiveMaxPlayers((current) => current === nextMaxPlayers ? current : nextMaxPlayers);

        const phase = room?.state.phase;
        // The root callback also fires for score, clock and other state patches.
        // Only react to lifecycle transitions so a normal live tick cannot
        // accidentally resume a player who manually paused the match.
        if (phase && phase !== observedPhase) {
          observedPhase = phase;
          if (phase === "starting") {
            engine?.setPaused(true);
            setIsPaused(false);
            setConnection("MATCH STARTING");
          } else if (phase === "live") {
            engine?.setPaused(false);
            setIsPaused(false);
            setConnection("ONLINE · " + room?.sessionId.slice(0, 6).toUpperCase());
          } else if (phase === "finished") {
            engine?.setPaused(true);
            setIsPaused(true);
            setConnection("MATCH FINISHED");
            setActiveRoomCode("");
            const finalRows = Array.from(room?.state.finalScoreboard ?? []) as PlayerRow[];
            if (finalRows.length > 0) setPlayers(finalRows);
            if (room?.state.matchSummary) {
              setMatchEnd(room.state.matchSummary);
              setShowScoreboard(false);
            }
          }
        }
      }));

      const applyMapVoteSnapshot = (snapshot: MapVoteState): void => {
        setMapVote(snapshot);
        if (snapshot.selectedMapId === "industrial" || snapshot.selectedMapId === "cargo") {
          // Apply the server-selected next map only after leaving this room.
          // mapId is a boot-effect dependency; changing it during the match
          // would tear down the current engine and Colyseus connection.
          pendingMapVoteSelectionRef.current = snapshot.selectedMapId;
        }
      };
      room.onMessage("map-vote:update", applyMapVoteSnapshot);
      room.onMessage("map-vote:result", applyMapVoteSnapshot);
      room.onMessage("map-vote:error", (payload: { message?: string }) => setError(payload.message || "Your map vote was rejected."));
      if (room.state.phase === "finished") room.send("map-vote:state");

      room.onMessage("replayChunk", (chunk: unknown) => {
        const recorder = replayRecorderRef.current;
        if (!recorder) return;
        void recorder.receiveChunk(chunk).then((complete) => {
          if (recorder.replayId) setReplayId(recorder.replayId);
          if (complete) setRecordingReady(true);
        }).catch((cause: unknown) => setReplayError(cause instanceof Error ? cause.message : "Could not save the match replay locally."));
      });
      room.onMessage("shot", (event: { sessionId: string; weaponId: WeaponId; x: number; y: number; z: number }) => {
        if (event.sessionId !== room?.sessionId) {
          setRemoteShots((current) => current + 1);
          engine?.playRemoteShot(event.sessionId, event.weaponId, event);
        }
      });

      room.onMessage("reload", (event: { sessionId: string; weaponId: WeaponId }) => {
        if (event.sessionId === room?.sessionId) {
          engine?.playReloadAnimation(WEAPONS[event.weaponId]?.reloadMs ?? 1000);
        }
      });

      room.onMessage("feed", (entry: { attacker?: string; victim?: string; text?: string; weapon?: string; kind?: string }) => {
        const text = entry.text || (entry.attacker && entry.victim
          ? entry.attacker + " eliminated " + entry.victim
          : "Arena update");
        const next: FeedEntry = { id: ++feedId.current, text, kind: entry.kind || "kill" };
        setFeed((current) => [next, ...current].slice(0, 5));
        const timer = window.setTimeout(() => {
          feedTimers.current.delete(timer);
          setFeed((current) => current.filter((item) => item.id !== next.id));
        }, 5200);
        feedTimers.current.add(timer);
      });

      room.onMessage("hit", (event: { damage?: number; killed?: boolean }) => {
        if (cancelled) return;
        engine?.playHitConfirm();
        showHitMarker();
        if (event.killed) {
          setCombatFeedback({ text: "ELIMINATION", kind: "kill" });
          if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
          combatFeedbackTimer.current = window.setTimeout(() => {
            setCombatFeedback(null);
            combatFeedbackTimer.current = null;
          }, 820);
        }
      });

      room.onMessage("damage", (event: { damage: number; origin: { x: number; y: number; z: number } }) => {
        if (cancelled) return;
        setDamageDirection(engine?.getDamageDirection(event.origin) ?? 0);
        window.setTimeout(() => setDamageDirection(null), 520);
      });
      room.onMessage("scorestreak:update", (snapshot: ScorestreakUiState) => {
        scorestreakClockOffsetRef.current = snapshot.serverNow - Date.now();
        setScorestreakState(snapshot);
      });
      room.onMessage("scorestreak:recon", (event: { contacts?: ReconContact[] }) => setReconContacts(event.contacts ?? []));
      room.onMessage("scorestreak:scan", (event: { contacts?: ScanContact[] }) => setScanContacts(event.contacts ?? []));
      room.onMessage("scorestreak:effectEnd", (event: { sessionId?: string; ability?: ScorestreakId }) => {
        const belongsToLocalPlayer = !event.sessionId || event.sessionId === room?.sessionId;
        const isIntelEffect = !event.ability || event.ability === "reconPulse" || event.ability === "tacticalScan";
        if (belongsToLocalPlayer && isIntelEffect) {
          setReconContacts([]);
          setScanContacts([]);
        }
      });
      room.onMessage("scorestreak:activation", (event: { sessionId: string; ability: ScorestreakId }) => {
        const label = SCORESTREAKS[event.ability]?.label ?? "SCORESTREAK";
        setCombatFeedback({ text: (event.sessionId === room?.sessionId ? "YOU DEPLOYED " : "ENEMY DEPLOYED ") + label, kind: "scorestreak" });
        if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
        combatFeedbackTimer.current = window.setTimeout(() => {
          setCombatFeedback(null);
          combatFeedbackTimer.current = null;
        }, 950);
      });
      room.onMessage("scorestreak:error", (event: { reason?: string }) => {
        const messages: Record<string, string> = {
          "insufficient-points": "NOT ENOUGH STREAK POINTS",
          "cooldown": "SCORESTREAK RECHARGING",
          "global-cooldown": "ABILITY LOCKOUT",
          "intel-active": "INTEL EFFECT ALREADY ACTIVE",
          "dead": "CANNOT DEPLOY WHILE DOWN",
          "player-not-found": "PLAYER STATE UNAVAILABLE",
          "unknown-ability": "UNKNOWN SCORESTREAK"
        };
        setCombatFeedback({ text: messages[event.reason ?? ""] ?? "SCORESTREAK UNAVAILABLE", kind: "damage" });
        if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
        combatFeedbackTimer.current = window.setTimeout(() => {
          setCombatFeedback(null);
          combatFeedbackTimer.current = null;
        }, 950);
      });

      room.onMessage("matchEnd", (result: {
        winner: string;
        summary?: string;
        finalScoreboard?: PlayerRow[];
      }) => {
        if (Array.isArray(result.finalScoreboard) && result.finalScoreboard.length > 0) {
          setPlayers(result.finalScoreboard);
        }
        setMatchEnd(result.summary || result.winner + " takes the arena");
        setActiveRoomCode("");
        setConnection("MATCH FINISHED");
        setShowScoreboard(false);
        setIsPaused(true);
        engine?.setPaused(true);
      });

      room.onMessage("server-shutdown", (event: {
        message?: string;
        summary?: { winner?: string; scoreboard?: PlayerRow[] };
      }) => {
        serverShuttingDown.current = true;
        if (event.summary?.scoreboard) setPlayers(event.summary.scoreboard);
        setConnection("SERVER RESTARTING");
        setServerStatus("offline");
        setMatchEnd(event.summary?.winner
          ? event.summary.winner + " · SERVER RESTARTING"
          : "SERVER RESTARTING");
        setShowScoreboard(true);
        setIsPaused(true);
        engine?.setPaused(true);
        setError(event.message || "The game server is restarting. Your match is closing.");
      });

      room.onDrop(() => {
        setConnection("RECONNECTING · WAITING FOR SERVER");
        setIsPaused(true);
        engine?.setPaused(true);
      });
      room.onReconnect(() => {
        setServerStatus("online");
        if (room?.state.phase === "finished") {
          setConnection("MATCH FINISHED");
          setMatchEnd(room.state.matchSummary || "MATCH FINISHED");
          setShowScoreboard(false);
          engine?.setPaused(true);
          setIsPaused(true);
        } else if (room?.state.phase === "live") {
          setConnection("ONLINE · RECONNECTED");
          engine?.setPaused(false);
          setIsPaused(false);
        } else {
          setConnection("MATCH STARTING");
          engine?.setPaused(true);
          setIsPaused(false);
        }
        room?.send("scorestreak:sync");
      });
      room.onLeave((code) => {
        stateUnsubscribers.forEach((unsubscribe) => unsubscribe());
        stateUnsubscribers.length = 0;
        if (cancelled || code === 4000 || serverShuttingDown.current || room?.state.phase === "finished") return;
        setConnection("DISCONNECTED");
        setError("Connection lost. Your reconnect window has expired.");
        setIsPaused(true);
        engine?.setPaused(true);
      });
      room.send("scorestreak:sync");

      setServerStatus("online");
      if (room.state.phase === "live") {
        setConnection("ONLINE · " + room.sessionId.slice(0, 6).toUpperCase());
        engine.setPaused(false);
        setIsPaused(false);
      } else if (room.state.phase === "finished") {
        setConnection("MATCH FINISHED");
        setMatchEnd(room.state.matchSummary || "MATCH FINISHED");
        setShowScoreboard(false);
        engine.setPaused(true);
        setIsPaused(true);
      } else {
        setConnection("MATCH STARTING");
        engine.setPaused(true);
        setIsPaused(false);
      }
      setIsBooting(false);
      setIsLaunching(false);
      launchLock.current = false;
      refreshRows();
    };

    boot().catch((cause: unknown) => {
      console.error("[SHOTCLASH] Match boot failed:", cause);
      if(cancelled)return;
      const message=cause instanceof Error?cause.message:"Unable to connect to the game server.";
      engine?.dispose();if(engineRef.current===engine)engineRef.current=null;
      const roomFull=/room (?:is )?full|capacity|maximum clients/i.test(message);
      const invalidInvite = /invite code|invite not found|room has closed|room closed/i.test(message);
      const localMode = gameMode === "practice" || gameMode === "bots";
      setError(roomFull
        ? "This room is full. Ask the host for another invite or create a new room."
        : invalidInvite
          ? message
          : localMode ? "The local game engine could not start. Check WebGL support and reload."
            : "The game server is unavailable or could not accept the connection. Please retry.");
      setConnection(roomFull ? "ROOM FULL" : invalidInvite ? "INVALID INVITE CODE" : localMode ? "ENGINE ERROR" : "SERVER UNAVAILABLE");
      setIsBooting(false);
      setIsLaunching(false);
      launchLock.current = false;
      engineRef.current = null;
      setScreen("menu");
    });

    return () => {
      cancelled = true;
      bootController.abort();
      for (const timer of hitMarkerTimers.current) window.clearTimeout(timer);
      hitMarkerTimers.current.clear();
      for (const timer of feedTimers.current) window.clearTimeout(timer);
      feedTimers.current.clear();
      if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
      combatFeedbackTimer.current = null;
      void room?.leave().catch(() => undefined);
      engine?.dispose();
      if (engineRef.current === engine) engineRef.current = null;
      roomRef.current = null;
      if (import.meta.env.DEV || import.meta.env.VITE_ENABLE_TEST_HOOKS === "true") delete window.__SHOTCLASH_TEST__;
    };
  }, [screen, gameSessionKey, nickname, gameMode, privateAction, publicRoomId, roomCode, mapId, maxPlayers, scoreLimit, matchMinutes, botDifficulty]);

  useEffect(() => {
    if (screen !== "replay" || !replayFile || !canvasRef.current) return;
    let cancelled = false; let engine: GameEngine | null = null; let raf = 0; let last = 0; let player: ReplayPlayer | null = null;
    const start = async (): Promise<void> => {
      engine = new GameEngine(canvasRef.current!, replayFile.header.mapId); await engine.start();
      if (cancelled || !engine) { engine?.dispose(); return; }
      engine.setPaused(true); engineRef.current = engine; player = new ReplayPlayer(replayFile); player.setSpeed(replaySpeed); replayPlayerRef.current = player; player.seek(0);
      const render = (): void => { if (engine && player) engine.applyReplayFrame(player.getFrame().players, replayPerspectiveRef.current, replayViewRef.current); };
      render(); last = performance.now();
      const animate = (now: number): void => {
        if (cancelled || !engine || !player) return;
        const delta = Math.min(.1, Math.max(0, (now-last)/1000)); last=now; const previous=player.currentTick; player.advance(delta); render();
        for (const event of player.getEventsBetween(previous,player.currentTick)) {
          if (event.type==="shot") engine.playReplayShot(event.playerId,event.weaponId,{x:event.x,y:event.y,z:event.z},replayPerspectiveRef.current,replayViewRef.current);
          else if(event.type==="reload"&&event.playerId===replayPerspectiveRef.current){engine.setWeaponVisual(event.weaponId);engine.playReloadAnimation(WEAPONS[event.weaponId]?.reloadMs??1000);}
        }
        setReplayTime(player.currentSeconds);setReplayPlaying(player.isPlaying);raf=requestAnimationFrame(animate);
      };
      raf=requestAnimationFrame(animate);
    };
    void start().catch(e=>setReplayError(e instanceof Error?e.message:"Could not start replay playback."));
    return ()=>{cancelled=true;cancelAnimationFrame(raf);player?.pause();replayPlayerRef.current=null;engine?.dispose();if(engineRef.current===engine)engineRef.current=null;};
  }, [screen,replayFile]);

  useEffect(() => {
    engineRef.current?.setSensitivity(mouseSensitivity);
    engineRef.current?.setAudioVolume(masterVolume);
  }, [mouseSensitivity, masterVolume]);

  useEffect(() => {
    if (screen !== "game" || gameMode === "practice" || gameMode === "bots") return;
    const interval = window.setInterval(() => setScorestreakNow(Date.now() + scorestreakClockOffsetRef.current), 250);
    return () => window.clearInterval(interval);
  }, [screen, gameMode]);

  useEffect(() => {
    if (screen !== "game" || gameMode === "practice" || gameMode === "bots" || isPaused || matchEnd) return;
    const scorestreakKeys: Record<string, ScorestreakId> = {
      KeyZ: "reconPulse", KeyX: "supplyDrop", KeyC: "tacticalScan", KeyV: "emergencySupport"
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code === "Tab") {
        event.preventDefault();
        setShowScoreboard(true);
        return;
      }
      const ability = scorestreakKeys[event.code];
      if (ability && !event.repeat && !isPaused && !matchEnd) {
        event.preventDefault();
        roomRef.current?.send("scorestreak:activate", { ability });
      }
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code === "Tab") setShowScoreboard(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [screen, gameMode, isPaused, matchEnd]);

  const resetMatchUi = (): void => {
    serverShuttingDown.current = false;
    setError("");
    setFeed([]);
    setPlayers([]);
    playersSignature.current = "";
    setHealth(100);
    setAmmo(30);
    setWeaponId("assaultRifle");
    setKills(0);
    setDeaths(0);
    setMatchEnd("");
    setHitMarker(false);
    setDamageDirection(null);setIsPaused(false);setRuntimeStatus(null);setGamepadStatus("");
    setIsBooting(false);setIsLaunching(false);setShowSettings(false);
    setRedScore(0);
    setBlueScore(0);
    setScorestreakState({ serverNow: Date.now(), points: 0, maxPoints: SCORESTREAK_POINTS.maximum, cooldownUntil: {}, activeUntil: {}, globalCooldownUntil: 0 });
    setScorestreakNow(Date.now());
    setReconContacts([]);
    setScanContacts([]);
    localPoseRef.current = { x: 0, z: 0, yaw: 0 };
    scorestreakClockOffsetRef.current = 0;
    setRemoteShots(0);
    setTrainingStats({
      score: 0, hits: 0, shots: 0, accuracy: 0, ammo: 30, magazine: 30,
      weaponId: "assaultRifle", reloading: false, lastShotHit: false, health: 100,
      botKills: 0, deaths: 0, botsAlive: 0, lastEvent: null, eventId: 0
    });
    lastTrainingEventId.current = 0;
    if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
    combatFeedbackTimer.current = null;
    setCombatFeedback(null);
    setActiveRoomCode("");
    setActiveMaxPlayers(8);
    setShowScoreboard(false);
    setRecordingReady(false);
    setReplayId(null);
    setReplayError("");
    replayRecorderRef.current = null;
  };

  const beginMatch = (action: "public" | "create" | "join" | "party", mode: "ffa" | "tdm" | "practice" | "bots", selectedRoom?: PublicRoomSummary): void => {
    if (launchLock.current) return;
    const cleanName = nickname.trim().replace(/\s+/g, " ").slice(0, 16);
    if (!cleanName) {
      setError("Enter a callsign before deploying.");
      return;
    }
    if (action === "join" && !/^[A-Z0-9]{6}$/.test(roomCode.trim().toUpperCase())) {
      setError("Enter the complete six-character private-room invite code.");
      return;
    }
    launchLock.current = true;
    setIsLaunching(true);
    setError("");
    setNickname(cleanName);
    resetMatchUi();
    setGameMode(mode);
    setActiveMode(mode);
    setPrivateAction(action);
    setPublicRoomId(action === "public" ? selectedRoom?.roomId ?? "" : "");
    if (selectedRoom) setMapId(selectedRoom.mapId);
    setGameSessionKey((current) => current + 1);
    setScreen("game");
  };

  const enterArena = (): void => beginMatch("public", gameMode);

  const createPrivateRoom = (): void => {
    if (gameMode === "practice" || gameMode === "bots") {
      setError("Private rooms are available for FFA and Team Deathmatch.");
      return;
    }
    beginMatch("create", gameMode === "tdm" ? "tdm" : "ffa");
  };

  const joinPrivateRoom = (): void => beginMatch("join", "ffa");

  const createParty = async (): Promise<void> => {
    if (partyBusy || partyRoomRef.current) return;
    const cleanName = nickname.trim().replace(/\s+/g, " ").slice(0, 16);
    if (!cleanName) {
      setError("Enter a callsign before creating a party.");
      return;
    }
    setPartyBusy(true);
    setError("");
    try {
      const client = new Client(SERVER_URL);
      const mode: PartyMode = gameMode === "tdm" ? "tdm" : "ffa";
      const room = await client.create("party", { name: cleanName, mode, mapId });
      await waitForInitialRoomState(room, "members");
      attachPartyRoom(room, client);
      setGameMode(mode);
      setPartyJoinCode("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to create a party.");
    } finally {
      setPartyBusy(false);
    }
  };

  const joinParty = async (): Promise<void> => {
    if (partyBusy || partyRoomRef.current) return;
    const code = partyJoinCode.trim().toUpperCase();
    if (!/^[A-HJ-NP-Z2-9]{8}$/.test(code)) {
      setError("Enter the complete eight-character party invite code.");
      return;
    }
    const cleanName = nickname.trim().replace(/\s+/g, " ").slice(0, 16);
    if (!cleanName) {
      setError("Enter a callsign before joining a party.");
      return;
    }
    setPartyBusy(true);
    setError("");
    try {
      const response = await fetch(
        SERVER_URL.replace(/\/$/, "") + "/api/party/" + encodeURIComponent(code),
        { cache: "no-store" }
      );
      const payload = await response.json() as {
        roomId?: string; mode?: PartyMode; mapId?: ArenaMapId; error?: string;
      };
      if (!response.ok || !payload.roomId) {
        throw new Error(payload.error || "That party invite code is invalid or the party is full.");
      }
      const client = new Client(SERVER_URL);
      const room = await client.joinById(payload.roomId, { name: cleanName, inviteCode: code });
      await waitForInitialRoomState(room, "members");
      attachPartyRoom(room, client);
      setGameMode(payload.mode === "tdm" ? "tdm" : "ffa");
      setMapId(payload.mapId === "cargo" ? "cargo" : "industrial");
      setPartyJoinCode("");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to join that party.");
    } finally {
      setPartyBusy(false);
    }
  };

  const leaveParty = (): void => {
    const room = partyRoomRef.current;
    partyRoomRef.current = null;
    partyClientRef.current = null;
    setPartyInfo(null);
    setPartyStatus("NOT IN A PARTY");
    if (room) void room.leave().catch(() => undefined);
  };

  const updatePartySettings = (mode: PartyMode, nextMapId: ArenaMapId): void => {
    const room = partyRoomRef.current;
    if (!room || !partyInfo || partyInfo.phase !== "lobby" || partyInfo.leaderSessionId !== room.sessionId) return;
    room.send("party:updateSettings", { mode, mapId: nextMapId });
    setGameMode(mode);
    setMapId(nextMapId);
  };

  const togglePartyReady = (): void => {
    const room = partyRoomRef.current;
    const member = partyInfo?.members.find((entry) => entry.sessionId === room?.sessionId);
    if (!room || !member || partyInfo?.phase !== "lobby") return;
    room.send("party:ready", { ready: !member.ready });
  };

  const startPartyMatchmaking = (): void => {
    const room = partyRoomRef.current;
    if (!room || !partyInfo || partyInfo.leaderSessionId !== room.sessionId) return;
    room.send("party:startMatchmaking");
    setPartyStatus("SEARCHING FOR SQUAD MATCH");
  };

  const cancelPartyMatchmaking = (): void => {
    partyRoomRef.current?.send("party:cancelMatchmaking");
    setPartyStatus("CONNECTED");
  };

  const kickPartyMember = (sessionId: string): void => {
    partyRoomRef.current?.send("party:kick", { sessionId });
  };

  const openReplayFile = (replay: ReplayFile): void => {
    setReplayFile(replay); setReplayPerspective(replay.players[0]?.id ?? ""); setReplayView("first");
    setReplayTime(0); setReplaySpeed(1); setReplayPlaying(true); setShowReplayLibrary(false); setReplayError(""); setScreen("replay");
  };
  const watchLatestReplay = async (): Promise<void> => {
    if (!replayId) return;
    try { const replay = await loadReplay(replayId); if (!replay) throw new Error("The saved replay could not be found."); openReplayFile(replay); }
    catch (cause) { setReplayError(cause instanceof Error ? cause.message : "Could not open the saved replay."); }
  };

  const leaveArena = (): void => {
    const returnToAcademy = activeLessonIdRef.current !== null;
    roomRef.current?.leave();
    roomRef.current = null;
    setActiveRoomCode("");
    setPrivateAction("public");
    setActiveMode("ffa");
    setIsPaused(false);
    setIsBooting(false);
    setIsLaunching(false);
    launchLock.current = false;
    setShowSettings(false);
    if (!returnToAcademy && pendingMapVoteSelectionRef.current) {
      setMapId(pendingMapVoteSelectionRef.current);
      pendingMapVoteSelectionRef.current = null;
    }
    if (returnToAcademy) {
      activeLessonIdRef.current = null;
      academySessionRef.current = null;
      academyCompletionRef.current = false;
      setActiveLessonId(null);
      setAcademySnapshot(null);
      setScreen("academy");
    } else {
      setScreen("menu");
    }
  };

  const startAcademyLesson = (lessonId: TrainingLessonId, difficulty: TrainingDifficulty): void => {
    const session = new TrainingAcademySession(lessonId, difficulty);
    academySessionRef.current = session;
    academyCompletionRef.current = false;
    lastAcademyUiUpdate.current = 0;
    activeLessonIdRef.current = lessonId;
    setActiveLessonId(lessonId);
    setAcademyDifficulty(difficulty);
    setAcademySnapshot(session.getSnapshot());
    setBotDifficulty(getTrainingDifficultyConfig(difficulty).botDifficulty);
    setAcademyProgress((current) => {
      const next = recordLessonAttempt(current, lessonId);
      persistAcademyProgress(next);
      return next;
    });
    beginMatch("public", getTrainingLesson(lessonId).mode === "bots" ? "bots" : "practice");
  };

  const pauseArena = (): void => {
    setShowScoreboard(false);
    setIsPaused(true);
    engineRef.current?.setPaused(true);
  };

  const resumeArena = (): void => {
    engineRef.current?.resume();
  };

  const toggleFullscreen=():void=>{
    try{const op=document.fullscreenElement?document.exitFullscreen?.():document.documentElement.requestFullscreen?.();
      if(!op){setRuntimeStatus({kind:"warning",message:"Fullscreen is unavailable in this browser or document context."});return;}
      void Promise.resolve(op).catch(()=>setRuntimeStatus({kind:"warning",message:"The browser blocked fullscreen. Try again from a direct click."}));
    }catch{setRuntimeStatus({kind:"warning",message:"The browser could not change fullscreen mode."});}
  };

  const formattedTime = Math.floor(matchSeconds / 60).toString().padStart(2, "0")
    + ":" + (matchSeconds % 60).toString().padStart(2, "0");
  const isLocalMode = gameMode === "practice" || gameMode === "bots";
  const menuStatusText = isLocalMode ? "LOCAL · NO SERVER REQUIRED"
    : serverStatus === "online" ? "SERVER ONLINE"
      : serverStatus === "offline" ? "SERVER UNAVAILABLE" : "CHECKING SERVER";
  const partySessionId = partyRoomRef.current?.sessionId ?? "";
  const ownPartyMember = partyInfo?.members.find((member) => member.sessionId === partySessionId);
  const isPartyLeader = Boolean(partyInfo && partyInfo.leaderSessionId === partySessionId);
  const partyAllReady = Boolean(partyInfo && partyInfo.members.length > 0
    && partyInfo.members.every((member) => member.ready && member.connected));

  if (screen === "replay" && replayFile) {
    const durationSeconds=replayFile.durationTicks/replayFile.header.tickRate;
    const selectedPlayer=replayFile.players.find(p=>p.id===replayPerspective);
    const currentReplayFrame=replayPlayerRef.current?.getFrame();
    return <main className="game-screen replay-screen"><canvas ref={canvasRef} className="game-canvas" aria-label="SHOTCLASH match replay"/><div className="game-vignette"/>
      <header className="replay-topbar"><button className="replay-back" onClick={()=>{replayPlayerRef.current?.pause();setReplayFile(null);setScreen("menu");setShowReplayLibrary(true);}}>← REPLAY LIBRARY</button>
       <div className="replay-heading"><b>SHOTCLASH <span>REPLAY</span></b><small>{replayFile.header.mapId==="cargo"?"CARGO-02":"INDUSTRIAL-01"} · {replayFile.header.mode.toUpperCase()} · {replayFile.winner||"MATCH ARCHIVE"}{replayFile.header.mode==="tdm"?" · RED "+(currentReplayFrame?.redScore??0)+" — BLUE "+(currentReplayFrame?.blueScore??0):""}</small></div>
       <div className="replay-view-selectors"><label>PLAYER<select value={replayPerspective} onChange={e=>setReplayPerspective(e.target.value)}>{replayFile.players.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label><label>CAMERA<select value={replayView} onChange={e=>setReplayView(e.target.value as "first"|"third")}><option value="first">FIRST PERSON</option><option value="third">THIRD PERSON</option></select></label></div>
      </header>
      <section className="replay-control-panel"><div className="replay-timeline-heading"><span>TIMELINE <i/> {selectedPlayer?.name??"SPECTATOR VIEW"}</span><b>{formatReplayTime(replayTime)} <small>/ {formatReplayTime(durationSeconds)}</small></b></div>
       <div className="replay-timeline"><input type="range" min={0} max={Math.max(.01,durationSeconds)} step={.05} value={Math.min(replayTime,durationSeconds)} onChange={e=>{const p=replayPlayerRef.current;if(p){const frame=p.seek(Number(e.target.value));engineRef.current?.applyReplayFrame(frame.players,replayPerspectiveRef.current,replayViewRef.current);setReplayTime(p.currentSeconds);setReplayPlaying(p.isPlaying);}}}/>
        {replayMarkers.map((event,index)=><button key={event.tick+":"+event.type+":"+index} className={"replay-marker "+event.type} style={{left:(event.tick/Math.max(1,replayFile.durationTicks)*100)+"%"}} title={event.type==="kill"?"Kill marker":"Death marker"} aria-label={event.type==="kill"?"Jump to kill":"Jump to death"} onClick={()=>{const p=replayPlayerRef.current;if(!p)return;p.pause();const frame=p.seek(event.tick/replayFile.header.tickRate);engineRef.current?.applyReplayFrame(frame.players,replayPerspectiveRef.current,replayViewRef.current);setReplayTime(p.currentSeconds);setReplayPlaying(false);}}/>)}
       </div>
       <div className="replay-controls-row"><div className="replay-transport"><button onClick={()=>{const p=replayPlayerRef.current;if(!p)return;const f=p.seek(Math.max(0,p.currentSeconds-5));engineRef.current?.applyReplayFrame(f.players,replayPerspectiveRef.current,replayViewRef.current);setReplayTime(p.currentSeconds);}}>−5 SEC</button><button className="replay-play-button" onClick={()=>{const p=replayPlayerRef.current;if(!p)return;p.toggle();setReplayPlaying(p.isPlaying);}}>{replayPlaying?"Ⅱ PAUSE":"▶ PLAY"}</button><button onClick={()=>{const p=replayPlayerRef.current;if(!p)return;const f=p.seek(Math.min(p.durationSeconds,p.currentSeconds+5));engineRef.current?.applyReplayFrame(f.players,replayPerspectiveRef.current,replayViewRef.current);setReplayTime(p.currentSeconds);}}>+5 SEC</button></div>
        <label className="replay-speed">SPEED<select value={replaySpeed} onChange={e=>{const speed=Number(e.target.value);setReplaySpeed(speed);replayPlayerRef.current?.setSpeed(speed);}}><option value={.25}>0.25×</option><option value={.5}>0.5×</option><option value={1}>1×</option><option value={2}>2×</option><option value={4}>4×</option></select></label><span className="replay-marker-legend"><i className="kill"/> KILL <i className="death"/> DEATH</span>
       </div>
      </section></main>;
  }

  if (screen === "academy") {
    return (
      <TrainingAcademy
        progress={academyProgress}
        initialDifficulty={academyDifficulty}
        onBack={() => setScreen("menu")}
        onStart={startAcademyLesson}
      />
    );
  }

  if (screen === "game") {
    return (
      <main
        className={"game-screen" + (damageDirection !== null ? " damage-active" : "")}
        data-testid="game-screen"
        data-mode={activeMode}
        data-map={mapId}
        data-player-count={players.length}
        data-remote-player-count={Math.max(0, players.length - 1)}
        data-remote-shots={remoteShots}
        data-match-ended={String(Boolean(matchEnd))}
      >
        <canvas ref={canvasRef} className="game-canvas" data-testid="game-canvas" tabIndex={0} aria-label="SHOTCLASH 3D arena" />
        <div className="game-vignette" />
        <header className="hud-top">
          <div className="hud-brand"><span className="brand-mark small">SC</span><span>SHOTCLASH</span></div>
          <div className="match-clock"><span className="live-dot" /> {activeMode === "practice" || activeMode === "bots" ? "LOCAL" : formattedTime} <small>{activeMode === "tdm" ? "TEAM DEATHMATCH" : activeMode === "practice" ? "TRAINING RANGE" : activeMode === "bots" ? "BOT SKIRMISH · " + botDifficulty : "FREE FOR ALL"}</small></div>
          {activeMode === "tdm" && <div className="hud-team-score"><b className="red-score">RED {redScore}</b><span>—</span><b className="blue-score">BLUE {blueScore}</b></div>}
          <div className="hud-actions">
            {activeRoomCode && <button className="room-code-button" title="Copy private invite code" aria-label={"Copy room code " + activeRoomCode} onClick={() => { void navigator.clipboard?.writeText(activeRoomCode); }}>ROOM {activeRoomCode} · COPY</button>}
            {gamepadStatus&&<span className="gamepad-pill" title={gamepadStatus}>GAMEPAD READY</span>}
            <span className={"connection-pill " + (connection.startsWith("ONLINE") ? "online" : connection.startsWith("RECONNECTING") ? "reconnecting" : "")} data-testid="connection-status">{connection}</span>
            <button className="icon-button pause-trigger" onClick={pauseArena} title="Pause match" aria-label="Pause match">Ⅱ</button>
          </div>
        </header>

        {partyInfo && (
          <div className="party-hud" aria-label="Party squad status">
            <span className="party-hud-title">SQUAD</span>
            {partyInfo.members.map((member) => (
              <span className="party-hud-member" key={member.sessionId}>
                <i className={member.connected ? "connected" : "disconnected"} />
                {member.name}
                {member.sessionId === partyInfo.leaderSessionId ? <b>LEAD</b> : null}
              </span>
            ))}
          </div>
        )}

        {(activeMode === "practice" || activeMode === "bots") && (
          <div className="practice-readout">
            <div><span>{activeMode === "bots" ? "BOT KILLS" : "SCORE"}</span><b>{activeMode === "bots" ? trainingStats.botKills : trainingStats.score.toString().padStart(4, "0")}</b></div>
            <div><span>{activeMode === "bots" ? "BOTS ALIVE" : "HITS"}</span><b>{activeMode === "bots" ? trainingStats.botsAlive : trainingStats.hits + " / " + trainingStats.shots}</b></div>
            <div><span>{activeMode === "bots" ? "DEATHS" : "ACCURACY"}</span><b>{activeMode === "bots" ? trainingStats.deaths : trainingStats.accuracy + "%"}</b></div>
          </div>
        )}

        {roomRef.current && <ChatPanel key={roomRef.current.roomId} room={roomRef.current} channels={activeMode === "tdm" ? (privateAction === "party" ? ["global","team","party"] : ["global","team"]) : (privateAction === "party" ? ["global","party"] : ["global"])} inGame />}
        {(activeMode === "ffa" || activeMode === "tdm") && (
          <section className="scorestreak-panel" aria-label="Match scorestreak controls">
            <div className="scorestreak-heading"><span>STREAK POINTS</span><b>{scorestreakState.points} / {scorestreakState.maxPoints}</b></div>
            <div className="scorestreak-track"><div style={{ width: Math.min(100, scorestreakState.points / SCORESTREAK_POINTS.maximum * 100) + "%" }} /></div>
            <div className="scorestreak-controls">
              {SCORESTREAK_ORDER.map((id) => {
                const definition = SCORESTREAKS[id];
                const cooldownSeconds = Math.max(0, Math.ceil(((scorestreakState.cooldownUntil[id] ?? 0) - scorestreakNow) / 1000));
                const activeSeconds = Math.max(0, Math.ceil(((scorestreakState.activeUntil[id] ?? 0) - scorestreakNow) / 1000));
                const globalSeconds = Math.max(0, Math.ceil((scorestreakState.globalCooldownUntil - scorestreakNow) / 1000));
                const intelActive = (scorestreakState.activeUntil.reconPulse ?? 0) > scorestreakNow
                  || (scorestreakState.activeUntil.tacticalScan ?? 0) > scorestreakNow;
                const intelBlocked = intelActive && (id === "reconPulse" || id === "tacticalScan") && activeSeconds === 0;
                const ready = scorestreakState.points >= definition.cost && cooldownSeconds === 0 && globalSeconds === 0
                  && !intelBlocked && !isPaused && !matchEnd && health > 0;
                const status = activeSeconds > 0 ? "ACTIVE " + activeSeconds + "s"
                  : cooldownSeconds > 0 ? "COOLDOWN " + cooldownSeconds + "s"
                    : scorestreakState.points < definition.cost ? (definition.cost - scorestreakState.points) + " PTS TO GO"
                      : globalSeconds > 0 ? "LOCKOUT " + globalSeconds + "s"
                        : intelBlocked ? "INTEL ACTIVE" : "READY";
                return <button className="scorestreak-button" key={id} type="button" title={definition.description}
                  disabled={!ready} onClick={() => roomRef.current?.send("scorestreak:activate", { ability: id })}>
                  <span>{definition.label}</span><b>{definition.cost} PTS</b><small>{definition.key} · {status}</small>
                </button>;
              })}
            </div>
            {(scorestreakState.activeUntil.emergencySupport ?? 0) > scorestreakNow && (
              <div className="scorestreak-support-active">EMERGENCY SUPPORT ACTIVE · {Math.ceil(((scorestreakState.activeUntil.emergencySupport ?? 0) - scorestreakNow) / 1000)}s</div>
            )}
          </section>
        )}
        {((scorestreakState.activeUntil.reconPulse ?? 0) > scorestreakNow
          || (scorestreakState.activeUntil.tacticalScan ?? 0) > scorestreakNow) && (
          <div className="scorestreak-radar" aria-label="Temporary enemy activity radar">
            <div className="scorestreak-radar-ring" /><i className="scorestreak-radar-center" />
            {reconContacts.map((contact) => {
              const pose = localPoseRef.current;
              const dx = contact.x - pose.x, dz = contact.z - pose.z;
              const relativeX = dx * Math.cos(pose.yaw) - dz * Math.sin(pose.yaw);
              const relativeZ = dx * Math.sin(pose.yaw) + dz * Math.cos(pose.yaw);
              return <i className="scorestreak-radar-dot recon" key={contact.sessionId}
                style={{ left: 70 + Math.max(-54, Math.min(54, relativeX * 1.9)), top: 70 + Math.max(-54, Math.min(54, relativeZ * 1.9)) }} />;
            })}
            {scanContacts.map((contact, index) => {
              const radius = contact.distanceBand === "near" ? 16 : contact.distanceBand === "medium" ? 34 : 50;
              return <i className="scorestreak-radar-dot scan" key={index}
                style={{ left: 70 + Math.sin(contact.bearing) * radius, top: 70 - Math.cos(contact.bearing) * radius }} />;
            })}
            <small>{(scorestreakState.activeUntil.reconPulse ?? 0) > scorestreakNow ? "RECON · LIVE POSITIONS" : "TACTICAL SCAN · ACTIVITY"}</small>
          </div>
        )}

        <div className="kill-feed">
          {feed.map((entry) => (
            <div className={"feed-entry " + entry.kind} key={entry.id}>{entry.text}</div>
          ))}
        </div>

        {combatFeedback && <div className={"combat-feedback " + combatFeedback.kind}>{combatFeedback.text}</div>}

        <div className={"crosshair " + (hitMarker ? "hit" : "")} aria-hidden="true">
          <i /><i /><i /><i />
          {hitMarker && <b>×</b>}
        </div>
        {damageDirection !== null && (
          <div className="damage-direction" style={{ transform: "translate(-50%, -50%) rotate(" + damageDirection + "deg)" }} aria-label="Damage came from this direction">
            <i />
          </div>
        )}

        <div className="hud-bottom">
          <section className="health-panel" data-testid="health-panel">
            <div className="hud-label">VITALS <span>{health} HP</span></div>
            <div className="health-track"><div style={{ width: Math.max(0, health) + "%" }} /></div>
            <div className="stat-line"><span>{activeMode === "practice" ? "HITS" : activeMode === "bots" ? "BOT KILLS" : "KILLS"} <b>{activeMode === "practice" ? trainingStats.hits : activeMode === "bots" ? trainingStats.botKills : kills}</b></span><span>{activeMode === "practice" ? "ACCURACY" : "DEATHS"} <b>{activeMode === "practice" ? trainingStats.accuracy + "%" : activeMode === "bots" ? trainingStats.deaths : deaths}</b></span></div>
          </section>
          <section className="weapon-panel" data-testid="weapon-panel">
            <div className="weapon-name">{WEAPONS[weaponId].label}</div>
            <div className="ammo-count" data-testid="ammo-count">{ammo.toString().padStart(2, "0")}<small>/ {WEAPONS[weaponId].magazine}</small></div>
            <div className="ammo-caption">1–5 SWITCH WEAPON · R RELOAD · I INSPECT</div>
          </section>
        </div>

        {showScoreboard && (
          <div className="scoreboard-wrap">
            <section className="scoreboard" data-testid="scoreboard">
              <div className="scoreboard-heading">
                <div><span className="eyebrow">LIVE MATCH</span><h2>ARENA SCOREBOARD</h2></div>
                <span className="player-count">{players.length} / {activeMaxPlayers} PLAYERS</span>
              </div>
              {activeMode === "tdm" && <div className="team-scoreline"><b>RED {redScore}</b><b>BLUE {blueScore}</b></div>}
              <div className="scoreboard-columns"><span>PLAYER</span><span>K</span><span>D</span><span>STATUS</span></div>
              {players.map((player) => (
                <div
                  className={"scoreboard-row " + (player.name === nickname ? "self" : "")}
                  key={player.sessionId}
                  data-testid="scoreboard-row"
                  data-player-name={player.name}
                  data-team={player.team}
                >
                  <span><i className={player.team === 0 ? "team-orange" : "team-blue"} />{player.name}{player.name === nickname ? " (YOU)" : ""}</span>
                  <b>{player.kills}</b><b>{player.deaths}</b><span>{player.health <= 0 ? "DOWN" : player.connected ? "ACTIVE" : "RECONNECTING"}</span>
                </div>
              ))}
              {matchEnd && <div className="match-result">{matchEnd}</div>}
              <p>HOLD TAB TO VIEW · ESC RELEASE MOUSE</p>
            </section>
          </div>
        )}

        {isBooting && (
          <div className="game-loading" role="status" aria-live="polite">
            <span className="loading-spinner" />
            <b>PREPARING ARENA</b>
            <small>{connection}</small>
          </div>
        )}

        {!matchEnd && isPaused && !isBooting && !academySnapshot?.completed && (
          <div className="overlay-shell">
            <section className="pause-panel" role="dialog" aria-modal="true" aria-labelledby="pause-title">
              <span className="eyebrow">SHOTCLASH · FIELD CONTROL</span>
              <h2 id="pause-title">MATCH PAUSED</h2>
              <p>{connection === "DISCONNECTED" ? "Connection lost. Return to the menu and retry the arena." : "Movement and local simulation are frozen until you resume."}</p>
              {runtimeStatus&&<div className={"runtime-status "+runtimeStatus.kind} role={runtimeStatus.kind==="error"?"alert":"status"} aria-live="polite">{runtimeStatus.message}</div>}
              <button className="overlay-primary" onClick={resumeArena} disabled={connection === "DISCONNECTED"}>RESUME MATCH <b>→</b></button>
              <button className="overlay-secondary" onClick={() => setShowSettings((current) => !current)}>{showSettings ? "CLOSE SETTINGS" : "SETTINGS"}</button>
              {showSettings&&renderSettingsPanel("pause")}
              <button className="overlay-quiet" onClick={leaveArena}>LEAVE MATCH</button>
            </section>
          </div>
        )}

        {matchEnd && (
          <div className="match-end-overlay">
            <section className="match-end-panel" data-testid="match-end-panel" role="dialog" aria-modal="true" aria-labelledby="match-end-title">
              <span className="eyebrow">MATCH COMPLETE</span>
              <h2 id="match-end-title">{matchEnd}</h2>
              {activeMode === "tdm" ? (
                <div className="final-score"><b className="red-score">RED <strong>{redScore}</strong></b><b className="blue-score">BLUE <strong>{blueScore}</strong></b></div>
              ) : (
                <div className="final-score"><b>KILLS <strong>{kills}</strong></b><b>DEATHS <strong>{deaths}</strong></b></div>
              )}
              <div className="match-final-scoreboard">
                <div className="scoreboard-columns"><span>PLAYER</span><span>K</span><span>D</span><span>STATUS</span></div>
                {players.map((player) => (
                  <div className={"scoreboard-row " + (player.name === nickname ? "self" : "")} key={player.sessionId}>
                    <span><i className={player.team === 0 ? "team-orange" : "team-blue"} />{player.name}{player.name === nickname ? " (YOU)" : ""}</span>
                    <b>{player.kills}</b><b>{player.deaths}</b><span>{player.health <= 0 ? "DOWN" : player.connected ? "ACTIVE" : "RECONNECTING"}</span>
                  </div>
                ))}
              </div>
              <section className="map-vote-panel" aria-label="Vote for the next map">
                <div className="map-vote-heading"><span>NEXT BATTLEFIELD</span><small>{mapVote?.selectedMapId ? "VOTE COMPLETE" : "VOTE FOR THE NEXT MAP"}</small></div>
                <div className="map-vote-options">
                  {(mapVote?.maps ?? []).map((map) => (
                    <button key={map.id} data-map-id={map.id} aria-pressed={mapVote?.selectedMapId === map.id} className={"map-vote-option" + (mapVote?.selectedMapId === map.id ? " winner" : "")} onClick={() => roomRef.current?.send("map-vote:cast", { mapId: map.id })} disabled={!mapVote || Boolean(mapVote.selectedMapId) || Boolean(roomRef.current && mapVote.votedSessionIds.includes(roomRef.current.sessionId))}>
                      <span><b>{map.name}</b><small>{map.description}</small></span><strong>{map.votes} VOTE{map.votes === 1 ? "" : "S"}</strong>
                    </button>
                  ))}
                </div>
                <small className="map-vote-foot">{mapVote?.selectedMapId ? "SELECTED: " + (mapVote.maps.find((map) => map.id === mapVote.selectedMapId)?.name ?? mapVote.selectedMapId) : mapVote && roomRef.current && mapVote.votedSessionIds.includes(roomRef.current.sessionId) ? "YOUR VOTE IS LOCKED" : mapVote ? mapVote.totalVotes + " / " + mapVote.voterCount + " PLAYERS VOTED" : "LOADING MAP OPTIONS…"} · TIES ARE RANDOMIZED</small>
              </section>
              {recordingReady && <button className="overlay-secondary" onClick={() => void watchLatestReplay()}>WATCH MATCH REPLAY ↗</button>}
              {replayError && <p className="replay-error">{replayError}</p>}
              <button className="overlay-primary" onClick={leaveArena}>RETURN TO MENU <b>→</b></button>
            </section>
          </div>
        )}

        <div className="game-hint">{activeLessonId ? "TRAINING LESSON ACTIVE · FOLLOW THE OBJECTIVES" : activeMode === "practice" ? "PRACTISE ON STATIC + MOVING TARGETS" : activeMode === "bots" ? "ELIMINATE THE BOTS · USE COVER WHEN OUTNUMBERED" : "CLICK TO LOCK MOUSE"} <span>WASD MOVE</span><span>SPACE JUMP</span><span>SHIFT SPRINT</span><span>R RELOAD</span><span>ESC PAUSE</span>{gamepadStatus&&<span>RT FIRE · LT AIM · A JUMP · B RELOAD · Y / D-PAD WEAPON</span>}</div>
        {activeLessonId && academySnapshot && !isBooting && (
          <TrainingLessonHUD
            lessonId={activeLessonId}
            snapshot={academySnapshot}
            onRepeat={() => startAcademyLesson(activeLessonId, academyDifficulty)}
            onBack={leaveArena}
            onNext={() => {
              const nextLesson = getNextTrainingLesson(activeLessonId);
              if (nextLesson) startAcademyLesson(nextLesson, academyDifficulty);
              else leaveArena();
            }}
            hasNext={getNextTrainingLesson(activeLessonId) !== null}
          />
        )}
      </main>
    );
  }

  return (
    <main className="menu-screen" data-testid="main-menu">
      <div className="menu-grid" />
      <div className="menu-glow glow-orange" />
      <div className="menu-glow glow-blue" />
      <header className="menu-header">
        <a className="wordmark" href="/" aria-label="SHOTCLASH home">
          <span className="brand-mark">SC</span><span>SHOT<span className="wordmark-light">CLASH</span></span>
        </a>
        <div className="header-meta"><span className="live-dot" /> BROWSER FPS <i /> EARLY ACCESS BUILD 0.1</div>
        <button className="header-link replay-library-trigger" onClick={() => setShowReplayLibrary(true)}>REPLAYS</button>
        <div className="menu-header-links">
          <button className="header-academy-link" onClick={() => setScreen("academy")}>TRAINING ACADEMY ↗</button>
          <a className="header-link" href="/weapon-balance">WEAPON LAB ↗</a>
          <a className="header-link" href="https://github.com/mridulsharma-se/SHOTCLASH" target="_blank" rel="noreferrer">GITHUB ↗</a>
        </div>
      </header>

      <section className="menu-content">
        <div className="hero-copy">
          <div className="eyebrow"><span /> INDUSTRIAL ARENA · SECTOR 01</div>
          <h1>DROP IN.<br /><em>LOCK ON.</em><br />DOMINATE.</h1>
          <p className="hero-description">No downloads. No waiting around.<br />Just you, your aim, and the arena.</p>
          <div className="hero-stats">
            <div><b>08</b><span>PLAYER LOBBY</span></div>
            <div><b>02</b><span>LIVE MAPS</span></div>
            <div><b>∞</b><span>WAYS TO CLASH</span></div>
          </div>
        </div>

        <div className="launch-card">
          <div className="card-topline"><span>QUICK PLAY</span><span className={"server-status " + (isLocalMode ? "local" : serverStatus)} role="status" aria-live="polite"><i /> {menuStatusText}</span></div>
          <div className="launch-title">ENTER THE<br /><strong>ARENA</strong></div>
          <label className="field-label" htmlFor="nickname">CALLSIGN</label>
          <input
            id="nickname"
            maxLength={16}
            value={nickname}
            onChange={(event) => setNickname(event.target.value)}
            onKeyDown={(event) => { if (event.key === "Enter") enterArena(); }}
            placeholder="Enter your callsign"
          />
          <div className="map-select-row">
            <span>SELECT MAP</span>
            <div className="map-options" role="group" aria-label="Choose arena map">
              <button className={mapId === "industrial" ? "selected" : ""} aria-pressed={mapId === "industrial"} onClick={() => setMapId("industrial")}>
                <span className="map-swatch industrial-swatch" /><span><b>INDUSTRIAL-01</b><small>WAREHOUSE / CLOSE QUARTERS</small></span>
              </button>
              <button className={mapId === "cargo" ? "selected" : ""} aria-pressed={mapId === "cargo"} onClick={() => setMapId("cargo")}>
                <span className="map-swatch cargo-swatch" /><span><b>CARGO-02</b><small>CONTAINER YARD / OPEN LANES</small></span>
              </button>
            </div>
          </div>
          <div className="mode-row">
            <span>CHOOSE GAME MODE</span>
            <div className="mode-options" role="group" aria-label="Choose game mode">
              <button className={gameMode === "ffa" ? "selected" : ""} aria-pressed={gameMode === "ffa"} onClick={() => setGameMode("ffa")}><strong>FFA</strong><small>Every operator for themselves</small></button>
              <button className={gameMode === "tdm" ? "selected" : ""} aria-pressed={gameMode === "tdm"} onClick={() => setGameMode("tdm")}><strong>TDM</strong><small>Two teams. One scoreline.</small></button>
              <button className={gameMode === "practice" ? "selected" : ""} aria-pressed={gameMode === "practice"} onClick={() => setGameMode("practice")}><strong>PRACTICE</strong><small>Targets and weapon drills</small></button>
              <button className={gameMode === "bots" ? "selected" : ""} aria-pressed={gameMode === "bots"} onClick={() => setGameMode("bots")}><strong>BOT SKIRMISH</strong><small>Three offline opponents</small></button>
            </div>
          </div>
          {gameMode === "bots" && (
            <div className="bot-difficulty-row">
              <span>BOT DIFFICULTY</span>
              <div className="bot-difficulty-options" role="group" aria-label="Bot difficulty">
                {(["EASY", "NORMAL", "HARD"] as const).map((level) => (
                  <button key={level} className={botDifficulty === level ? "selected" : ""} aria-pressed={botDifficulty === level} onClick={() => setBotDifficulty(level)}>
                    {level}
                  </button>
                ))}
              </div>
              <small>{botDifficulty === "EASY" ? "Relaxed reactions · forgiving aim" : botDifficulty === "HARD" ? "Sharper aim · tactical cover" : "Balanced reactions · fair firefights"}</small>
            </div>
          )}
          <button className="launch-button" onClick={enterArena} disabled={isLaunching}>
            <span>{isLaunching ? "CONNECTING..." : isLocalMode ? (gameMode === "practice" ? "ENTER TRAINING" : "START BOT SKIRMISH") : serverStatus === "offline" ? "RETRY SERVER CONNECTION" : "DEPLOY NOW"}</span><b>→</b>
          </button>
          <div className="card-foot"><span><i /> PUBLIC ARENA</span><span>UP TO 8 PLAYERS</span></div>
          <div className="private-tools">
            <div className="private-section-heading"><span>PRIVATE MATCH</span><small>HOST A ROOM OR JOIN BY CODE</small></div>
            <button className="private-create" onClick={createPrivateRoom} disabled={isLaunching || isLocalMode}>CREATE PRIVATE {gameMode === "tdm" ? "TDM" : "FFA"} ROOM <b>↗</b></button>
            <div className="private-join">
              <input aria-label="Six-character private invite code" maxLength={6} disabled={isLaunching} value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} placeholder="6-CHARACTER INVITE CODE" />
              <button onClick={joinPrivateRoom} disabled={isLaunching || roomCode.length !== 6}>JOIN</button>
            </div>
            <div className="private-config">
              <label>PLAYERS
                <select value={maxPlayers} onChange={(event) => setMaxPlayers(Number(event.target.value))}>
                  {[2, 4, 6, 8].map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label>KILL LIMIT
                <select value={scoreLimit} onChange={(event) => setScoreLimit(Number(event.target.value))}>
                  {[5, 10, 15, 20, 30, 40, 50].map((value) => <option key={value} value={value}>{value}</option>)}
                </select>
              </label>
              <label>MATCH
                <select value={matchMinutes} onChange={(event) => setMatchMinutes(Number(event.target.value))}>
                  {[3, 5, 8, 10, 15].map((value) => <option key={value} value={value}>{value} MIN</option>)}
                </select>
              </label>
            </div>
          </div>
          <section className={"party-panel" + (partyInfo ? " party-active" : "")}>
            <div className="party-panel-heading">
              <div><span>PARTY / SQUAD</span><small>UP TO FOUR OPERATORS · STAY TOGETHER</small></div>
              <span className={"party-connection " + (partyStatus === "CONNECTED" ? "online" : partyStatus === "RECONNECTING" ? "reconnecting" : "")}>{partyInfo ? partyStatus : "NO SQUAD"}</span>
            </div>
            {!partyInfo ? (
              <>
                <button className="party-create-button" onClick={() => void createParty()} disabled={partyBusy || isLaunching || isLocalMode || serverStatus !== "online"}>
                  {partyBusy ? "CONNECTING..." : "CREATE PARTY"} <b>+</b>
                </button>
                <div className="party-join-row">
                  <input
                    aria-label="Eight-character party invite code"
                    maxLength={8}
                    value={partyJoinCode}
                    onChange={(event) => setPartyJoinCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                    placeholder="8-CHARACTER PARTY CODE"
                    disabled={partyBusy || isLaunching || serverStatus !== "online"}
                  />
                  <button onClick={() => void joinParty()} disabled={partyBusy || isLaunching || serverStatus !== "online" || partyJoinCode.length !== 8}>JOIN</button>
                </div>
                <p className="party-help">Create a squad, share its invite code, and queue together.</p>
              </>
            ) : (
              <>
                <div className="party-code-row">
                  <div><small>PARTY INVITE CODE</small><strong>{partyInfo.inviteCode}</strong></div>
                  <button onClick={() => { void navigator.clipboard?.writeText(partyInfo.inviteCode); }} title="Copy party invite code">COPY</button>
                </div>
                <div className="party-member-list">
                  {partyInfo.members.map((member) => (
                    <div className="party-member-row" key={member.sessionId}>
                      <div className="party-member-identity">
                        <i className={member.connected ? "connected" : "disconnected"} />
                        <span>{member.name}{member.sessionId === partySessionId ? " (YOU)" : ""}</span>
                        {member.sessionId === partyInfo.leaderSessionId && <b className="party-leader-tag">LEADER</b>}
                      </div>
                      <div className="party-member-state">
                        <small>{!member.connected ? "RECONNECTING" : member.ready ? "READY" : "NOT READY"}</small>
                        {isPartyLeader && member.sessionId !== partySessionId && partyInfo.phase === "lobby" && (
                          <button onClick={() => kickPartyMember(member.sessionId)} title={"Remove " + member.name}>KICK</button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
                {isPartyLeader && partyInfo.phase === "lobby" && (
                  <div className="party-settings-row">
                    <label>MODE
                      <select value={partyInfo.mode} onChange={(event) => updatePartySettings(event.target.value as PartyMode, partyInfo.mapId)}>
                        <option value="ffa">FFA</option>
                        <option value="tdm">TDM</option>
                      </select>
                    </label>
                    <label>MAP
                      <select value={partyInfo.mapId} onChange={(event) => updatePartySettings(partyInfo.mode, event.target.value as ArenaMapId)}>
                        <option value="industrial">INDUSTRIAL-01</option>
                        <option value="cargo">CARGO-02</option>
                      </select>
                    </label>
                  </div>
                )}
                {partyInfo.phase === "lobby" && (
                  <div className="party-action-row">
                    <button className="party-ready-button" onClick={togglePartyReady} disabled={!ownPartyMember || !ownPartyMember.connected}>
                      {ownPartyMember?.ready ? "NOT READY" : "READY UP"}
                    </button>
                    {isPartyLeader ? (
                      <button className="party-start-button" onClick={startPartyMatchmaking} disabled={!partyAllReady}>
                        FIND MATCH <b>→</b>
                      </button>
                    ) : (
                      <span className="party-waiting-label">WAITING FOR LEADER</span>
                    )}
                  </div>
                )}
                {partyInfo.phase === "searching" && (
                  <div className="party-searching-row">
                    <span><i /> SEARCHING FOR SQUAD MATCH</span>
                    {isPartyLeader && <button onClick={cancelPartyMatchmaking}>CANCEL</button>}
                  </div>
                )}
                {partyInfo.phase === "inMatch" && <div className="party-in-match">SQUAD DEPLOYED · STAY TOGETHER</div>}
                {partyRoomRef.current && partyInfo.phase !== "inMatch" && <ChatPanel key={partyRoomRef.current.roomId} room={partyRoomRef.current} channels={["party"]} />}
                <button className="party-leave-button" onClick={leaveParty}>LEAVE PARTY</button>
              </>
            )}
          </section>
          <button className="settings-toggle" onClick={() => setShowSettings((current) => !current)}>
            {showSettings ? "CLOSE SETTINGS −" : "MOUSE / DISPLAY SETTINGS +"}
          </button>
          {showSettings&&renderSettingsPanel("menu")}
          {error&&<div className="error-message" data-testid="error-message" role="alert" aria-live="assertive">{error}</div>}
          {runtimeStatus?.kind==="error"&&<div className="runtime-status error" role="alert">{runtimeStatus.message}</div>}
        </div>
      </section>

      <PublicServerBrowser
        serverUrl={SERVER_URL}
        selectedMode={gameMode === "tdm" ? "tdm" : "ffa"}
        selectedMapId={mapId}
        disabled={serverStatus !== "online" || isLaunching}
        onQuickMatch={(mode) => beginMatch("public", mode === "tdm" ? "tdm" : "ffa")}
        onJoinRoom={(room) => {
          if (room.mode === "ffa" || room.mode === "tdm") beginMatch("public", room.mode === "tdm" ? "tdm" : "ffa", room);
          else setError("This mode is not supported by the current client.");
        }}
      />

      <section className="map-strip">
        <div className={"map-preview " + (mapId === "cargo" ? "cargo-preview" : "industrial-preview")} aria-hidden="true">
          <div className="map-orbit orbit-one" /><div className="map-orbit orbit-two" />
          <div className="map-block block-a" /><div className="map-block block-b" /><div className="map-block block-c" />
          <div className="map-crosshair">+</div>
          <div className="map-tag">{mapId === "cargo" ? "MAP 002" : "MAP 001"}</div>
        </div>
        <div className="map-info">
          <span className="eyebrow">CURRENT BATTLEFIELD</span>
          <h3>{mapId === "cargo" ? <>CARGO <em>02</em></> : <>INDUSTRIAL <em>01</em></>}</h3>
          <p>{mapId === "cargo" ? "Stacked freight lanes. Container sightlines. Elevated routes." : "Close quarters. Long sightlines. No safe corners."}</p>
        </div>
        <div className="map-detail"><span>ENVIRONMENT</span><b>{mapId === "cargo" ? "CONTAINER TERMINAL" : "ABANDONED DEPOT"}</b></div>
        <div className="map-detail"><span>COMBAT STYLE</span><b>{mapId === "cargo" ? "LANE CONTROL" : "RUN &amp; GUN"}</b></div>
        <div className="map-index">{mapId === "cargo" ? "02" : "01"} <span>/ 02</span></div>
      </section>

      <footer className="menu-footer">
        <div className="controls-list"><span>CONTROLS</span><b>WASD <small>MOVE</small></b><b>MOUSE <small>AIM</small></b><b>LMB <small>FIRE</small></b><b>R <small>RELOAD</small></b><b>SPACE <small>JUMP</small></b><b>1–5 <small>WEAPON</small></b></div>
        <div className="footer-note">BUILT FOR THE WEB. MADE FOR THE CLASH.</div>
        <div className="version">SHOTCLASH © 2026</div>
      </footer>
      {showReplayLibrary && <ReplayLibrary onClose={() => setShowReplayLibrary(false)} onOpen={openReplayFile} />}
    </main>
  );
}
