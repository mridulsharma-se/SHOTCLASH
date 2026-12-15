import { useEffect, useRef, useState } from "react";
import { Client, type Room } from "@colyseus/sdk";
import { GameEngine, type GraphicsQuality, type GraphicsSettings, type PlayerSnapshot, type RuntimeStatus, type ShadowQuality, type TrainingStats } from "./game/GameEngine.js";
import type { BotDifficulty } from "./game/BotAI.js";
import { ARENA_MAPS, ARENA_MAP_IDS, isArenaMapId, WEAPONS, type ArenaMapId, type WeaponId } from "../../shared/gameConfig.js";

type Screen = "menu" | "game";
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
type MapVoteOptionView = { mapId: ArenaMapId; votes: number; rotationRank: number; };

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
type GraphicsPreset = "LOW" | "MEDIUM" | "HIGH" | "CUSTOM";
const GRAPHICS_PRESETS: Record<Exclude<GraphicsPreset, "CUSTOM">, GraphicsSettings> = {
  LOW: { renderScale: 0.75, shadowQuality: "LOW", textureQuality: "LOW", effectsQuality: "LOW", fieldOfView: 90 },
  MEDIUM: { renderScale: 1, shadowQuality: "MEDIUM", textureQuality: "MEDIUM", effectsQuality: "MEDIUM", fieldOfView: 90 },
  HIGH: { renderScale: 1.25, shadowQuality: "HIGH", textureQuality: "HIGH", effectsQuality: "HIGH", fieldOfView: 90 }
};
export default function App() {
  const [screen, setScreen] = useState<Screen>("menu");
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
  const [activeMapId, setActiveMapId] = useState<ArenaMapId>("industrial");
  const [mapVoteOptions, setMapVoteOptions] = useState<MapVoteOptionView[]>([]);
  const [mapVoteSeconds, setMapVoteSeconds] = useState(0);
  const [mapVoteRecentMaps, setMapVoteRecentMaps] = useState<ArenaMapId[]>([]);
  const [mapVoteCount, setMapVoteCount] = useState(0);
  const [eligibleVoters, setEligibleVoters] = useState(0);
  const [myMapVote, setMyMapVote] = useState<ArenaMapId | null>(null);
  const [mapVoteNotice, setMapVoteNotice] = useState("");
  const [gameMode, setGameMode] = useState<"ffa" | "tdm" | "practice" | "bots">("ffa");
  const [activeMode, setActiveMode] = useState<"ffa" | "tdm" | "practice" | "bots">("ffa");
  const [mapId, setMapId] = useState<ArenaMapId>(() => {
    const storedMap = readStoredString("shotclash.map", "industrial");
    return isArenaMapId(storedMap) ? storedMap : "industrial";
  });
  const [maxPlayers, setMaxPlayers] = useState(8);
  const [scoreLimit, setScoreLimit] = useState(20);
  const [matchMinutes, setMatchMinutes] = useState(5);
  const [privateAction, setPrivateAction] = useState<"public" | "create" | "join" | "party">("public");
  const [roomCode, setRoomCode] = useState("");
  const [partyInfo, setPartyInfo] = useState<PartyInfo | null>(null);
  const [partyJoinCode, setPartyJoinCode] = useState("");
  const [partyBusy, setPartyBusy] = useState(false);
  const [partyStatus, setPartyStatus] = useState("NOT IN A PARTY");
  const [activeRoomCode, setActiveRoomCode] = useState("");
  const [activeMaxPlayers, setActiveMaxPlayers] = useState(8);
  const [redScore, setRedScore] = useState(0);
  const [blueScore, setBlueScore] = useState(0);
  const [botDifficulty, setBotDifficulty] = useState<BotDifficulty>("NORMAL");
  const [combatFeedback, setCombatFeedback] = useState<{ text: string; kind: string } | null>(null);
  const [trainingStats, setTrainingStats] = useState<TrainingStats>({
    score: 0, hits: 0, shots: 0, accuracy: 0, ammo: 30, magazine: 30,
    weaponId: "assaultRifle", reloading: false, lastShotHit: false, health: 100,
    botKills: 0, deaths: 0, botsAlive: 0, lastEvent: null, eventId: 0
  });
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const roomRef = useRef<Room | null>(null);
  const partyRoomRef = useRef<Room | null>(null);
  const partyClientRef = useRef<Client | null>(null);
  const pendingPartyReservationRef = useRef<unknown>(null);
  const pendingPartyMatchRef = useRef<PartyMatchMeta | null>(null);
  const serverShuttingDown = useRef(false);
  const engineRef = useRef<GameEngine | null>(null);
  const launchLock = useRef(false);
  const feedId = useRef(0);
  const playersSignature = useRef("");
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
      mapId: isArenaMapId(state.mapId) ? state.mapId : "industrial",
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
    room.state.onChange(refresh);
    const members = (room.state as any).members;
    members?.onAdd?.(refresh);
    members?.onChange?.(refresh);
    members?.onRemove?.(refresh);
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
        mapId: isArenaMapId(state.mapId) ? state.mapId : "industrial"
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
        room = await client.joinOrCreate(gameMode === "tdm" ? "tdm" : "ffa", { name: nickname, mode: gameMode, mapId });
      }
      if (cancelled) {
        room.leave();
        engine.dispose();
        return;
      }

      roomRef.current = room;
      setActiveMode(room.state.mode === "tdm" ? "tdm" : "ffa");
      setActiveRoomCode(privateAction === "public" || privateAction === "party" ? "" : (room.state.inviteCode || room.roomId));
      setActiveMaxPlayers(room.state.maxPlayers ?? 8);
      setRedScore(room.state.redScore ?? 0);
      setBlueScore(room.state.blueScore ?? 0);
      setMatchSeconds(room.state.remainingSeconds ?? 300);
      let shotSequence = 0;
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
        player.onChange(syncPlayer);
      };

      room.state.players.onAdd(bindPlayer);
      // The initial state may arrive before the listener is registered.
      room.state.players.forEach(bindPlayer);
      setActiveMapId(isArenaMapId(room.state.mapId) ? room.state.mapId : mapId);
      const syncMapVoteState = (): void => {
        const options: MapVoteOptionView[] = [];
        room.state.mapVoteOptions?.forEach((option: any, candidateId: string) => {
          if (isArenaMapId(candidateId)) options.push({
            mapId: candidateId, votes: Number(option.votes) || 0, rotationRank: Number(option.rotationRank) || 0
          });
        });
        options.sort((a, b) => a.rotationRank - b.rotationRank);
        setMapVoteOptions(options);
        setMapVoteSeconds(room.state.mapVoteSeconds ?? 0);
        setMapVoteRecentMaps(Array.from(room.state.recentMaps ?? []).filter(isArenaMapId));
        setMapVoteCount(options.reduce((total, option) => total + option.votes, 0));
        setEligibleVoters(room.state.players?.size ?? 0);
      };
      syncMapVoteState();

      room.state.players.onRemove((_player: any, sessionId: string) => {
        boundPlayers.delete(sessionId);
        engine?.removeRemotePlayer(sessionId);
        refreshRows();
      });

      let observedMapId = isArenaMapId(room.state.mapId) ? room.state.mapId : mapId;
      room.state.onChange(() => {
        const nextMapId = room?.state.mapId;
        if (isArenaMapId(nextMapId) && nextMapId !== observedMapId) {
          observedMapId = nextMapId;
          setActiveMapId(nextMapId);
          engine?.switchMap(nextMapId);
          room?.state.players.forEach((player: any, sessionId: string) => {
            const snapshot: PlayerSnapshot = {
              name: player.name, x: player.x, y: player.y, z: player.z, yaw: player.yaw,
              team: player.team, vx: player.vx, vy: player.vy, vz: player.vz,
              grounded: player.grounded, jumpHeld: player.jumpHeld,
              lastProcessedInput: player.lastProcessedInput, serverTick: player.serverTick
            };
            if (sessionId === room?.sessionId) engine?.setLocalPosition(snapshot);
            else engine?.upsertRemotePlayer(sessionId, snapshot);
          });
        }
        setMapVoteSeconds(room?.state.mapVoteSeconds ?? 0);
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
      });

      room.onMessage("shot", (event: { sessionId: string; weaponId: WeaponId; x: number; y: number; z: number }) => {
        if (event.sessionId !== room?.sessionId) engine?.playRemoteShot(event.sessionId, event.weaponId, event);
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

      room.onMessage("mapVoteUpdate", (update: any) => {
        const options: MapVoteOptionView[] = [];
        for (const option of update?.options ?? []) {
          if (isArenaMapId(option?.mapId)) options.push({
            mapId: option.mapId, votes: Math.max(0, Number(option.votes) || 0),
            rotationRank: Number(option.rotationRank) || 0
          });
        }
        options.sort((a, b) => a.rotationRank - b.rotationRank);
        setMapVoteOptions(options);
        setMapVoteSeconds(Math.max(0, Number(update?.secondsRemaining) || 0));
        setMapVoteRecentMaps((update?.recentMaps ?? []).filter(isArenaMapId));
        setMapVoteCount(Math.max(0, Number(update?.votesCast) || 0));
        setEligibleVoters(Math.max(0, Number(update?.eligibleVoters) || 0));
      });
      room.onMessage("mapVoteAccepted", (payload: any) => {
        if (isArenaMapId(payload?.mapId)) {
          setMyMapVote(payload.mapId);
          setMapVoteNotice("VOTE LOCKED · NO CHANGES");
        }
      });
      room.onMessage("mapVoteRejected", (payload: any) => {
        setMyMapVote(isArenaMapId(payload?.mapId) ? payload.mapId : null);
        setMapVoteNotice(typeof payload?.reason === "string" ? payload.reason : "VOTE REJECTED");
      });
      room.onMessage("mapSelected", (payload: any) => {
        if (!isArenaMapId(payload?.mapId)) return;
        setActiveMapId(payload.mapId);
        setMatchEnd("");
        setMapVoteOptions([]);
        setMapVoteSeconds(0);
        setMapVoteCount(0);
        setEligibleVoters(0);
        setMyMapVote(null);
        setMapVoteNotice("");
        setMapVoteRecentMaps((payload?.recentMaps ?? []).filter(isArenaMapId));
        engine?.switchMap(payload.mapId);
        engine?.setPaused(true);
        setIsPaused(false);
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
        if (room?.state.phase === "finished" && room.state.mapVoteSeconds > 0) syncMapVoteState();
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
      });
      room.onLeave((code) => {
        if (cancelled || code === 4000 || serverShuttingDown.current || room?.state.phase === "finished") return;
        setConnection("DISCONNECTED");
        setError("Connection lost. Your reconnect window has expired.");
        setIsPaused(true);
        engine?.setPaused(true);
      });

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
      if(cancelled)return;
      const message=cause instanceof Error?cause.message:"Unable to connect to the game server.";
      engine?.dispose();if(engineRef.current===engine)engineRef.current=null;
      const roomFull=/full|capacity|maximum clients/i.test(message);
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
    };
  }, [screen, nickname, gameMode, privateAction, roomCode, mapId, maxPlayers, scoreLimit, matchMinutes, botDifficulty]);

  useEffect(() => {
    engineRef.current?.setSensitivity(mouseSensitivity);
    engineRef.current?.setAudioVolume(masterVolume);
  }, [mouseSensitivity, masterVolume]);

  useEffect(() => {
    if (screen !== "game" || gameMode === "practice" || gameMode === "bots" || isPaused || matchEnd) return;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code === "Tab") {
        event.preventDefault();
        setShowScoreboard(true);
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
  };

  const beginMatch = (action: "public" | "create" | "join" | "party", mode: "ffa" | "tdm" | "practice" | "bots"): void => {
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
      attachPartyRoom(room, client);
      setGameMode(payload.mode === "tdm" ? "tdm" : "ffa");
      setMapId(isArenaMapId(payload.mapId) ? payload.mapId : "industrial");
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

  const castMapVote = (selectedMapId: ArenaMapId): void => {
    if (myMapVote !== null || mapVoteSeconds <= 0) return;
    const room = roomRef.current;
    if (!room) return;
    setMyMapVote(selectedMapId);
    setMapVoteNotice("SUBMITTING VOTE...");
    room.send("mapVote", { mapId: selectedMapId });
  };

  const leaveArena = (): void => {
    setMapId(activeMapId);
    setMapVoteOptions([]);
    setMapVoteSeconds(0);
    setMapVoteCount(0);
    setEligibleVoters(0);
    setMyMapVote(null);
    setMapVoteNotice("");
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
    setScreen("menu");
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
  const selectedMap = ARENA_MAPS[mapId];
  const displayedMapVoteOptions: MapVoteOptionView[] = mapVoteOptions.length > 0
    ? mapVoteOptions
    : ARENA_MAP_IDS.map((candidateMapId, rotationRank) => ({ mapId: candidateMapId, votes: 0, rotationRank }));
  const highestMapVotes = Math.max(0, ...displayedMapVoteOptions.map((option) => option.votes));
  const isLocalMode = gameMode === "practice" || gameMode === "bots";
  const menuStatusText = isLocalMode ? "LOCAL · NO SERVER REQUIRED"
    : serverStatus === "online" ? "SERVER ONLINE"
      : serverStatus === "offline" ? "SERVER UNAVAILABLE" : "CHECKING SERVER";
  const partySessionId = partyRoomRef.current?.sessionId ?? "";
  const ownPartyMember = partyInfo?.members.find((member) => member.sessionId === partySessionId);
  const isPartyLeader = Boolean(partyInfo && partyInfo.leaderSessionId === partySessionId);
  const partyAllReady = Boolean(partyInfo && partyInfo.members.length > 0
    && partyInfo.members.every((member) => member.ready && member.connected));

  if (screen === "game") {
    return (
      <main className={"game-screen" + (damageDirection !== null ? " damage-active" : "")}>
        <canvas ref={canvasRef} className="game-canvas" tabIndex={0} aria-label="SHOTCLASH 3D arena" />
        <div className="game-vignette" />
        <header className="hud-top">
          <div className="hud-brand"><span className="brand-mark small">SC</span><span>SHOTCLASH</span></div>
          <div className="match-clock"><span className="live-dot" /> {activeMode === "practice" || activeMode === "bots" ? "LOCAL" : formattedTime} <small>{activeMode === "tdm" ? "TEAM DEATHMATCH" : activeMode === "practice" ? "TRAINING RANGE" : activeMode === "bots" ? "BOT SKIRMISH · " + botDifficulty : "FREE FOR ALL"}</small></div>
          {activeMode === "tdm" && <div className="hud-team-score"><b className="red-score">RED {redScore}</b><span>—</span><b className="blue-score">BLUE {blueScore}</b></div>}
          <div className="hud-actions">
            {activeRoomCode && <button className="room-code-button" title="Copy private invite code" aria-label={"Copy room code " + activeRoomCode} onClick={() => { void navigator.clipboard?.writeText(activeRoomCode); }}>ROOM {activeRoomCode} · COPY</button>}
            {gamepadStatus&&<span className="gamepad-pill" title={gamepadStatus}>GAMEPAD READY</span>}
            <span className={"connection-pill " + (connection.startsWith("ONLINE") ? "online" : connection.startsWith("RECONNECTING") ? "reconnecting" : "")}>{connection}</span>
            <button className="icon-button pause-trigger" onClick={pauseArena} title="Pause match" aria-label="Pause match" disabled={mapVoteSeconds > 0}>Ⅱ</button>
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
          <section className="health-panel">
            <div className="hud-label">VITALS <span>{health} HP</span></div>
            <div className="health-track"><div style={{ width: Math.max(0, health) + "%" }} /></div>
            <div className="stat-line"><span>{activeMode === "practice" ? "HITS" : activeMode === "bots" ? "BOT KILLS" : "KILLS"} <b>{activeMode === "practice" ? trainingStats.hits : activeMode === "bots" ? trainingStats.botKills : kills}</b></span><span>{activeMode === "practice" ? "ACCURACY" : "DEATHS"} <b>{activeMode === "practice" ? trainingStats.accuracy + "%" : activeMode === "bots" ? trainingStats.deaths : deaths}</b></span></div>
          </section>
          <section className="weapon-panel">
            <div className="weapon-name">{WEAPONS[weaponId].label}</div>
            <div className="ammo-count">{ammo.toString().padStart(2, "0")}<small>/ {WEAPONS[weaponId].magazine}</small></div>
            <div className="ammo-caption">1–5 SWITCH WEAPON · R RELOAD</div>
          </section>
        </div>

        {showScoreboard && (
          <div className="scoreboard-wrap">
            <section className="scoreboard">
              <div className="scoreboard-heading">
                <div><span className="eyebrow">LIVE MATCH</span><h2>ARENA SCOREBOARD</h2></div>
                <span className="player-count">{players.length} / {activeMaxPlayers} PLAYERS</span>
              </div>
              {activeMode === "tdm" && <div className="team-scoreline"><b>RED {redScore}</b><b>BLUE {blueScore}</b></div>}
              <div className="scoreboard-columns"><span>PLAYER</span><span>K</span><span>D</span><span>STATUS</span></div>
              {players.map((player) => (
                <div className={"scoreboard-row " + (player.name === nickname ? "self" : "")} key={player.sessionId}>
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

        {!matchEnd && isPaused && !isBooting && (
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

        {mapVoteSeconds > 0 && (
          <div className="map-vote-overlay">
            <section className="map-vote-panel" role="dialog" aria-modal="true" aria-labelledby="map-vote-title">
              <div className="map-vote-topline"><span>MATCH COMPLETE · NEXT DEPLOYMENT</span><strong>{mapVoteSeconds.toString().padStart(2, "0")}s</strong></div>
              <span className="eyebrow">SHOTCLASH MAP ROTATION</span>
              <h2 id="map-vote-title">VOTE FOR THE NEXT <em>BATTLEFIELD</em></h2>
              <p className="map-vote-summary">{matchEnd || "The previous round is complete."} · {mapVoteCount} / {eligibleVoters} operators voted</p>
              <div className="map-vote-grid">
                {displayedMapVoteOptions.map((option) => (
                  <button key={option.mapId} className={"map-vote-card" + (myMapVote === option.mapId ? " selected" : "")}
                    onClick={() => castMapVote(option.mapId)} disabled={myMapVote !== null || mapVoteSeconds <= 0}
                    aria-pressed={myMapVote === option.mapId}>
                    <div className={"map-vote-preview " + ARENA_MAPS[option.mapId].theme + "-preview"><span>{ARENA_MAPS[option.mapId].label}</span></div>
                    <div className="map-vote-card-copy"><strong>{ARENA_MAPS[option.mapId].label}</strong><small>{ARENA_MAPS[option.mapId].subtitle}</small></div>
                    <div className="map-vote-meter"><span style={{ width: (highestMapVotes > 0 ? Math.round((option.votes / highestMapVotes) * 100) : 0) + "%" }} /></div>
                    <div className="map-vote-card-meta"><b>{option.votes}</b><span>{option.votes === 1 ? "VOTE" : "VOTES"}</span>
                      {mapVoteRecentMaps.includes(option.mapId) && <small>RECENT</small>}
                      {myMapVote === option.mapId && <small className="your-map-vote">YOUR VOTE</small>}
                    </div>
                  </button>
                ))}
              </div>
              <div className="map-vote-footer"><span>{myMapVote ? "VOTE LOCKED · " + ARENA_MAPS[myMapVote].label : "ONE VOTE PER OPERATOR · VOTES CANNOT BE CHANGED"}</span><button onClick={leaveArena}>LEAVE MATCH</button></div>
              {mapVoteNotice && <p className="map-vote-notice" role="status">{mapVoteNotice}</p>}
              <div className="map-vote-recent">RECENT ROTATION: {mapVoteRecentMaps.length > 0 ? mapVoteRecentMaps.map((recentMap) => ARENA_MAPS[recentMap].label).join(" → ") : "NO PREVIOUS MAPS"}</div>
            </section>
          </div>
        )}

        {matchEnd && mapVoteSeconds <= 0 && (
          <div className="match-end-overlay">
            <section className="match-end-panel" role="dialog" aria-modal="true" aria-labelledby="match-end-title">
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
              <button className="overlay-primary" onClick={leaveArena}>RETURN TO MENU <b>→</b></button>
            </section>
          </div>
        )}

        <div className="game-hint">{activeMode === "practice" ? "PRACTISE ON STATIC + MOVING TARGETS" : activeMode === "bots" ? "ELIMINATE THE BOTS · USE COVER WHEN OUTNUMBERED" : "CLICK TO LOCK MOUSE"} <span>WASD MOVE</span><span>SPACE JUMP</span><span>SHIFT SPRINT</span><span>R RELOAD</span><span>ESC PAUSE</span>{gamepadStatus&&<span>RT FIRE · LT AIM · A JUMP · B RELOAD · Y / D-PAD WEAPON</span>}</div>
      </main>
    );
  }

  return (
    <main className="menu-screen">
      <div className="menu-grid" />
      <div className="menu-glow glow-orange" />
      <div className="menu-glow glow-blue" />
      <header className="menu-header">
        <a className="wordmark" href="/" aria-label="SHOTCLASH home">
          <span className="brand-mark">SC</span><span>SHOT<span className="wordmark-light">CLASH</span></span>
        </a>
        <div className="header-meta"><span className="live-dot" /> BROWSER FPS <i /> EARLY ACCESS BUILD 0.1</div>
        <a className="header-link" href="https://github.com/mridulsharma-se/SHOTCLASH" target="_blank" rel="noreferrer">GITHUB ↗</a>
      </header>

      <section className="menu-content">
        <div className="hero-copy">
          <div className="eyebrow"><span /> INDUSTRIAL ARENA · SECTOR 01</div>
          <h1>DROP IN.<br /><em>LOCK ON.</em><br />DOMINATE.</h1>
          <p className="hero-description">No downloads. No waiting around.<br />Just you, your aim, and the arena.</p>
          <div className="hero-stats">
            <div><b>08</b><span>PLAYER LOBBY</span></div>
            <div><b>{String(ARENA_MAP_IDS.length).padStart(2, "0")}</b><span>LIVE MAPS</span></div>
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
{ARENA_MAP_IDS.map((candidateMapId) => {
                const map = ARENA_MAPS[candidateMapId];
                return <button key={candidateMapId} className={mapId === candidateMapId ? "selected" : ""}
                  aria-pressed={mapId === candidateMapId} onClick={() => setMapId(candidateMapId)}>
                  <span className={"map-swatch " + map.theme + "-swatch"} /><span><b>{map.label}</b><small>{map.subtitle}</small></span>
                </button>;
              })}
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
                        {ARENA_MAP_IDS.map((candidateMapId) => <option key={candidateMapId} value={candidateMapId}>{ARENA_MAPS[candidateMapId].label}</option>)}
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
                <button className="party-leave-button" onClick={leaveParty}>LEAVE PARTY</button>
              </>
            )}
          </section>
          <button className="settings-toggle" onClick={() => setShowSettings((current) => !current)}>
            {showSettings ? "CLOSE SETTINGS −" : "MOUSE / DISPLAY SETTINGS +"}
          </button>
          {showSettings&&renderSettingsPanel("menu")}
          {error&&<div className="error-message" role="alert" aria-live="assertive">{error}</div>}
          {runtimeStatus?.kind==="error"&&<div className="runtime-status error" role="alert">{runtimeStatus.message}</div>}
        </div>
      </section>

      <section className="map-strip">
        <div className={"map-preview " + mapId + "-preview"} aria-hidden="true">
          <div className="map-orbit orbit-one" /><div className="map-orbit orbit-two" />
          <div className="map-block block-a" /><div className="map-block block-b" /><div className="map-block block-c" />
          <div className="map-crosshair">+</div>
          <div className="map-tag">{selectedMap.label}</div>
        </div>
        <div className="map-info">
          <span className="eyebrow">CURRENT BATTLEFIELD</span>
          <h3>{selectedMap.label}</h3>
          <p>{selectedMap.description}</p>
        </div>
        <div className="map-detail"><span>ENVIRONMENT</span><b>{selectedMap.environment}</b></div>
        <div className="map-detail"><span>COMBAT STYLE</span><b>{selectedMap.combatStyle}</b></div>
        <div className="map-index">{String(ARENA_MAP_IDS.indexOf(mapId) + 1).padStart(2, "0")} <span>/ {String(ARENA_MAP_IDS.length).padStart(2, "0")}</span></div>
      </section>

      <footer className="menu-footer">
        <div className="controls-list"><span>CONTROLS</span><b>WASD <small>MOVE</small></b><b>MOUSE <small>AIM</small></b><b>LMB <small>FIRE</small></b><b>R <small>RELOAD</small></b><b>SPACE <small>JUMP</small></b><b>1–5 <small>WEAPON</small></b></div>
        <div className="footer-note">BUILT FOR THE WEB. MADE FOR THE CLASH.</div>
        <div className="version">SHOTCLASH © 2026</div>
      </footer>
    </main>
  );
}
