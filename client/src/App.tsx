import { useEffect, useRef, useState } from "react";
import { Client, type Room } from "@colyseus/sdk";
import { GameEngine, type PlayerSnapshot, type TrainingStats } from "./game/GameEngine.js";
import type { BotDifficulty } from "./game/BotAI.js";
import { WEAPONS, type ArenaMapId, type WeaponId } from "../../shared/gameConfig.js";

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

const SERVER_URL = import.meta.env.VITE_GAME_SERVER_URL || (import.meta.env.PROD ? window.location.origin : "http://localhost:2567");

export default function App() {
  const [screen, setScreen] = useState<Screen>("menu");
  const [nickname, setNickname] = useState("Rookie");
  const [mouseSensitivity, setMouseSensitivity] = useState(0.0021);
  const [masterVolume, setMasterVolume] = useState(0.38);
  const [showSettings, setShowSettings] = useState(false);
  const [connection, setConnection] = useState("SERVER READY");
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
  const [gameMode, setGameMode] = useState<"ffa" | "tdm" | "practice" | "bots">("ffa");
  const [activeMode, setActiveMode] = useState<"ffa" | "tdm" | "practice" | "bots">("ffa");
  const [mapId, setMapId] = useState<ArenaMapId>("industrial");
  const [maxPlayers, setMaxPlayers] = useState(8);
  const [scoreLimit, setScoreLimit] = useState(20);
  const [matchMinutes, setMatchMinutes] = useState(5);
  const [privateAction, setPrivateAction] = useState<"public" | "create" | "join">("public");
  const [roomCode, setRoomCode] = useState("");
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
  const feedId = useRef(0);
  const playersSignature = useRef("");
  const hitMarkerTimers = useRef(new Set<number>());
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

  useEffect(() => {
    if (screen !== "game" || !canvasRef.current) return;

    let cancelled = false;
    const bootController = new AbortController();
    let engine: GameEngine | null = null;
    let room: Room | null = null;

    const boot = async (): Promise<void> => {
      let inviteDetails: { roomId: string; mode: "ffa" | "tdm"; mapId: ArenaMapId } | null = null;
      if (privateAction === "join") {
        const response = await fetch(
          SERVER_URL.replace(/\/$/, "") + "/api/invite/" + encodeURIComponent(roomCode.trim().toUpperCase()),
          { signal: bootController.signal }
        );
        const payload = await response.json() as { roomId?: string; mode?: "ffa" | "tdm"; mapId?: ArenaMapId; error?: string };
        if (cancelled) return;
        if (!response.ok || !payload.roomId) throw new Error(payload.error || "That private invite code is invalid or the room has closed.");
        inviteDetails = { roomId: payload.roomId, mode: payload.mode ?? "ffa", mapId: payload.mapId ?? "industrial" };
      }
      engine = new GameEngine(canvasRef.current!, inviteDetails?.mapId ?? mapId);
      await engine.start();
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
        return;
      }

      setConnection("CONNECTING TO ARENA");
      const client = new Client(SERVER_URL);
      if (privateAction === "create") {
        room = await client.create("private", {
          name: nickname, mode: gameMode === "tdm" ? "tdm" : "ffa",
          privateRoom: true, mapId, settings: { maxPlayers, scoreLimit, matchMinutes }
        });
      } else if (privateAction === "join") {
        if (!inviteDetails) throw new Error("Private room details were not found.");
        room = await client.joinById(inviteDetails.roomId, { name: nickname });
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
      setActiveRoomCode(privateAction === "public" ? "" : (room.state.inviteCode || room.roomId));
      setActiveMaxPlayers(room.state.maxPlayers ?? 8);
      setRedScore(room.state.redScore ?? 0);
      setBlueScore(room.state.blueScore ?? 0);
      setMatchSeconds(room.state.remainingSeconds ?? 300);
      engine.setNetworkHandlers({
        onInput: (input) => { try { room?.send("input", input); } catch { /* reconnect will resume with the next sequence */ } },
        onShoot: (aim) => room?.send("shoot", aim),
        onReload: () => room?.send("reload"),
        onEquip: (selectedWeapon) => room?.send("equip", { weaponId: selectedWeapon })
      });

      const refreshRows = (): void => {
        if (!room) return;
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

      room.state.players.onRemove((_player: any, sessionId: string) => {
        boundPlayers.delete(sessionId);
        engine?.removeRemotePlayer(sessionId);
        refreshRows();
      });

      room.state.onChange(() => {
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
      });

      room.onMessage("hit", () => {
        if (cancelled) return;
        engine?.playHitConfirm();
        showHitMarker();
      });

      room.onMessage("matchEnd", (result: { winner: string }) => {
        setMatchEnd(result.winner + " takes the arena");
        setShowScoreboard(true);
      });

      room.onDrop(() => {
        setConnection("CONNECTION LOST · RECONNECTING");
      });
      room.onReconnect(() => {
        setConnection("RECONNECTED · " + room?.sessionId.slice(0, 6).toUpperCase());
      });
      room.onLeave((code) => {
        if (cancelled || code === 4000) return;
        setConnection("DISCONNECTED");
        setError("Connection lost. Your reconnect window has expired.");
      });

      setConnection("ONLINE · " + room.sessionId.slice(0, 6).toUpperCase());
      refreshRows();
    };

    boot().catch((cause: unknown) => {
      if (cancelled) return;
      const message = cause instanceof Error ? cause.message : "Unable to connect to the game server.";
      setError(message);
      setConnection("SERVER OFFLINE");
      setScreen("menu");
    });

    return () => {
      cancelled = true;
      bootController.abort();
      for (const timer of hitMarkerTimers.current) window.clearTimeout(timer);
      hitMarkerTimers.current.clear();
      if (combatFeedbackTimer.current !== null) window.clearTimeout(combatFeedbackTimer.current);
      combatFeedbackTimer.current = null;
      void room?.leave().catch(() => undefined);
      engine?.dispose();
      roomRef.current = null;
    };
  }, [screen, nickname, gameMode, privateAction, roomCode, mouseSensitivity, masterVolume, mapId, maxPlayers, scoreLimit, matchMinutes, botDifficulty]);

  useEffect(() => {
    if (screen !== "game" || gameMode === "practice" || gameMode === "bots") return;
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
  }, [screen, gameMode]);

  const resetMatchUi = (): void => {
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

  const enterArena = (): void => {
    setPrivateAction("public");
    setActiveMode(gameMode);
    resetMatchUi();
    setScreen("game");
  };

  const createPrivateRoom = (): void => {
    resetMatchUi();
    const mode = gameMode === "tdm" ? "tdm" : "ffa";
    setGameMode(mode);
    setActiveMode(mode);
    setPrivateAction("create");
    setScreen("game");
  };

  const joinPrivateRoom = (): void => {
    if (!roomCode.trim()) {
      setError("Enter a room ID to join.");
      return;
    }
    resetMatchUi();
    setGameMode("ffa");
    setActiveMode("ffa");
    setPrivateAction("join");
    setScreen("game");
  };

  const leaveArena = (): void => {
    roomRef.current?.leave();
    setActiveRoomCode("");
    setPrivateAction("public");
    setActiveMode("ffa");
    setScreen("menu");
  };

  const toggleFullscreen = (): void => {
    if (!document.fullscreenElement) void document.documentElement.requestFullscreen?.();
    else void document.exitFullscreen?.();
  };

  const formattedTime = Math.floor(matchSeconds / 60).toString().padStart(2, "0")
    + ":" + (matchSeconds % 60).toString().padStart(2, "0");

  if (screen === "game") {
    return (
      <main className="game-screen">
        <canvas ref={canvasRef} className="game-canvas" aria-label="SHOTCLASH 3D arena" />
        <div className="game-vignette" />
        <header className="hud-top">
          <div className="hud-brand"><span className="brand-mark small">SC</span><span>SHOTCLASH</span></div>
          <div className="match-clock"><span className="live-dot" /> {activeMode === "practice" || activeMode === "bots" ? "LOCAL" : formattedTime} <small>{activeMode === "tdm" ? "TEAM DEATHMATCH" : activeMode === "practice" ? "TRAINING RANGE" : activeMode === "bots" ? "BOT SKIRMISH · " + botDifficulty : "FREE FOR ALL"}</small></div>
          <div className="hud-actions">
            {activeRoomCode ? <button className="room-code-button" title="Copy six-character private invite code" onClick={() => { void navigator.clipboard?.writeText(activeRoomCode); }}>ROOM {activeRoomCode} · COPY</button> : <span className="connection-pill">{connection}</span>}
            <button className="icon-button" onClick={leaveArena} title="Leave match">×</button>
          </div>
        </header>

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

        <div className={"crosshair " + (hitMarker ? "hit" : "")}>
          <i /><i /><i /><i />
          {hitMarker && <b>×</b>}
        </div>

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

        <div className="game-hint">{activeMode === "practice" ? "PRACTISE ON STATIC + MOVING TARGETS" : activeMode === "bots" ? "ELIMINATE THE BOTS · USE COVER WHEN OUTNUMBERED" : "CLICK TO LOCK MOUSE"} <span>WASD MOVE</span><span>SPACE JUMP</span><span>SHIFT SPRINT</span><span>R RELOAD</span></div>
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
            <div><b>02</b><span>LIVE MAPS</span></div>
            <div><b>∞</b><span>WAYS TO CLASH</span></div>
          </div>
        </div>

        <div className="launch-card">
          <div className="card-topline"><span>QUICK PLAY</span><span className="ready-status"><i /> READY</span></div>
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
            <span>MAP</span>
            <div className="map-options">
              <button className={mapId === "industrial" ? "selected" : ""} onClick={() => setMapId("industrial")}>INDUSTRIAL-01</button>
              <button className={mapId === "cargo" ? "selected" : ""} onClick={() => setMapId("cargo")}>CARGO-02</button>
            </div>
          </div>
          <div className="mode-row">
            <span>GAME MODE</span>
            <div className="mode-options">
              <button className={gameMode === "ffa" ? "selected" : ""} onClick={() => setGameMode("ffa")}>FFA</button>
              <button className={gameMode === "tdm" ? "selected" : ""} onClick={() => setGameMode("tdm")}>TEAM DEATHMATCH</button>
              <button className={gameMode === "practice" ? "selected" : ""} onClick={() => setGameMode("practice")}>PRACTICE</button>
              <button className={gameMode === "bots" ? "selected" : ""} onClick={() => setGameMode("bots")}>BOT SKIRMISH</button>
            </div>
          </div>
          {gameMode === "bots" && (
            <div className="bot-difficulty-row">
              <span>BOT DIFFICULTY</span>
              <div className="bot-difficulty-options">
                {(["EASY", "NORMAL", "HARD"] as const).map((level) => (
                  <button key={level} className={botDifficulty === level ? "selected" : ""} onClick={() => setBotDifficulty(level)}>
                    {level}
                  </button>
                ))}
              </div>
              <small>{botDifficulty === "EASY" ? "Relaxed reactions · forgiving aim" : botDifficulty === "HARD" ? "Sharper aim · tactical cover" : "Balanced reactions · fair firefights"}</small>
            </div>
          )}
          <button className="launch-button" onClick={enterArena}>
            <span>{gameMode === "practice" ? "ENTER TRAINING" : gameMode === "bots" ? "START BOT MATCH" : "DEPLOY NOW"}</span><b>→</b>
          </button>
          <div className="card-foot"><span><i /> PUBLIC ARENA</span><span>UP TO 8 PLAYERS</span></div>
          <div className="private-tools">
            <button className="private-create" onClick={createPrivateRoom}>CREATE PRIVATE {gameMode === "tdm" ? "TDM" : "FFA"} ROOM ↗</button>
            <div className="private-join">
              <input aria-label="Six-character private invite code" maxLength={6} value={roomCode} onChange={(event) => setRoomCode(event.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} placeholder="6-CHARACTER INVITE CODE" />
              <button onClick={joinPrivateRoom}>JOIN</button>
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
          <button className="settings-toggle" onClick={() => setShowSettings((current) => !current)}>
            {showSettings ? "CLOSE SETTINGS −" : "MOUSE / DISPLAY SETTINGS +"}
          </button>
          {showSettings && (
            <div className="settings-panel">
              <label htmlFor="mouse-sensitivity">
                <span>MOUSE SENSITIVITY</span><b>{(mouseSensitivity * 1000).toFixed(1)}</b>
              </label>
              <input id="mouse-sensitivity" type="range" min="0.0005" max="0.005" step="0.0001"
                value={mouseSensitivity} onChange={(event) => setMouseSensitivity(Number(event.target.value))} />
              <label htmlFor="master-volume">
                <span>MASTER VOLUME</span><b>{Math.round(masterVolume * 100)}%</b>
              </label>
              <input id="master-volume" type="range" min="0" max="1" step="0.05"
                value={masterVolume} onChange={(event) => setMasterVolume(Number(event.target.value))} />
              <button onClick={toggleFullscreen}>TOGGLE FULLSCREEN ↗</button>
            </div>
          )}
          {error && <div className="error-message">{error}</div>}
        </div>
      </section>

      <section className="map-strip">
        <div className="map-preview">
          <div className="map-orbit orbit-one" /><div className="map-orbit orbit-two" />
          <div className="map-block block-a" /><div className="map-block block-b" /><div className="map-block block-c" />
          <div className="map-crosshair">+</div>
          <div className="map-tag">MAP 001</div>
        </div>
        <div className="map-info">
          <span className="eyebrow">CURRENT BATTLEFIELD</span>
          <h3>INDUSTRIAL <em>01</em></h3>
          <p>Close quarters. Long sightlines. No safe corners.</p>
        </div>
        <div className="map-detail"><span>ENVIRONMENT</span><b>ABANDONED DEPOT</b></div>
        <div className="map-detail"><span>COMBAT STYLE</span><b>RUN &amp; GUN</b></div>
        <div className="map-index">01 <span>/ 04</span></div>
      </section>

      <footer className="menu-footer">
        <div className="controls-list"><span>CONTROLS</span><b>WASD <small>MOVE</small></b><b>MOUSE <small>AIM</small></b><b>LMB <small>FIRE</small></b><b>R <small>RELOAD</small></b><b>SPACE <small>JUMP</small></b><b>1–5 <small>WEAPON</small></b></div>
        <div className="footer-note">BUILT FOR THE WEB. MADE FOR THE CLASH.</div>
        <div className="version">SHOTCLASH © 2026</div>
      </footer>
    </main>
  );
}
