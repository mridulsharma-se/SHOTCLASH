import { useCallback, useEffect, useMemo, useState } from "react";
import { Client } from "@colyseus/sdk";
import type { ArenaMapId } from "../../../shared/gameConfig.js";
import {
  PublicMatchmakingService,
  type PublicGameMode,
  type PublicRoomSummary,
  type SupportedPublicGameMode
} from "./PublicMatchmakingService.js";

interface PublicServerBrowserProps {
  serverUrl: string;
  selectedMode: SupportedPublicGameMode;
  selectedMapId: ArenaMapId;
  disabled?: boolean;
  onQuickMatch: (mode: SupportedPublicGameMode) => void;
  onJoinRoom: (room: PublicRoomSummary) => void;
}

type ModeFilter = "all" | PublicGameMode;

function mapLabel(mapId: ArenaMapId): string {
  return mapId === "cargo" ? "CARGO-02" : "INDUSTRIAL-01";
}

function modeLabel(mode: PublicGameMode): string {
  if (mode === "tdm") return "TEAM DEATHMATCH";
  if (mode === "ffa") return "FREE FOR ALL";
  return mode.replace(/[-_]+/g, " ").toUpperCase();
}

export function PublicServerBrowser({
  serverUrl,
  selectedMode,
  selectedMapId,
  disabled = false,
  onQuickMatch,
  onJoinRoom
}: PublicServerBrowserProps) {
  const service = useMemo(
    () => new PublicMatchmakingService(new Client(serverUrl), serverUrl),
    [serverUrl]
  );
  const [rooms, setRooms] = useState<PublicRoomSummary[]>([]);
  const [filter, setFilter] = useState<ModeFilter>("all");
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [joiningRoomId, setJoiningRoomId] = useState("");
  const [refreshVersion, setRefreshVersion] = useState(0);

  const refresh = useCallback(() => setRefreshVersion((value) => value + 1), []);

  useEffect(() => {
    let mounted = true;
    let requestInFlight = false;

    const load = async (): Promise<void> => {
      if (requestInFlight) return;
      requestInFlight = true;
      if (mounted) setIsRefreshing(true);
      try {
        const nextRooms = await service.listPublicRooms();
        if (!mounted) return;
        setRooms(nextRooms);
        setLoadError("");
      } catch (cause) {
        if (!mounted) return;
        setLoadError(cause instanceof Error ? cause.message : "Unable to load public servers.");
      } finally {
        requestInFlight = false;
        if (mounted) {
          setIsLoading(false);
          setIsRefreshing(false);
        }
      }
    };

    void load();
    const interval = window.setInterval(() => { void load(); }, 5000);
    return () => {
      mounted = false;
      window.clearInterval(interval);
    };
  }, [service, refreshVersion]);

  const availableModes = useMemo(
    () => [...new Set<PublicGameMode>(["ffa", "tdm", ...rooms.map((room) => room.mode)])],
    [rooms]
  );

  const visibleRooms = useMemo(
    () => filter === "all" ? rooms : rooms.filter((room) => room.mode === filter),
    [filter, rooms]
  );

  const startQuickMatch = (): void => {
    if (disabled || joiningRoomId) return;
    onQuickMatch(selectedMode);
  };

  const joinRoom = (room: PublicRoomSummary): void => {
    if (disabled || joiningRoomId || !room.joinable) return;
    setJoiningRoomId(room.roomId);
    onJoinRoom(room);
  };

  return (
    <section className="public-browser" aria-labelledby="public-browser-title">
      <div className="public-browser-heading">
        <div>
          <span className="eyebrow"><span /> PUBLIC MATCHMAKING</span>
          <h2 id="public-browser-title">SERVER BROWSER</h2>
          <p>Find an active arena or let matchmaking place you in the best available room.</p>
        </div>
        <div className="public-browser-actions">
          <button className="browser-quick-match" onClick={startQuickMatch} disabled={disabled || Boolean(joiningRoomId)}>
            <span>QUICK MATCH · {selectedMode.toUpperCase()}</span><b>→</b>
          </button>
          <button className="browser-refresh" onClick={refresh} disabled={isRefreshing} aria-label="Refresh public server list">
            <span className={isRefreshing ? "refresh-icon spinning" : "refresh-icon"}>↻</span>
            {isRefreshing ? "UPDATING" : "REFRESH"}
          </button>
        </div>
      </div>

      <div className="public-browser-toolbar">
        <div className="browser-filter-group" role="group" aria-label="Filter public rooms by mode">
          <span>GAME MODE</span>
          <button className={filter === "all" ? "selected" : ""} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>ALL</button>
          {availableModes.map((mode) => (
            <button key={mode} className={filter === mode ? "selected" : ""} aria-pressed={filter === mode} onClick={() => setFilter(mode)}>
              {mode.toUpperCase()}
            </button>
          ))}
        </div>
        <div className="browser-live-count">
          <i /> {rooms.length.toString().padStart(2, "0")} PUBLIC {rooms.length === 1 ? "ROOM" : "ROOMS"}
        </div>
      </div>

      {loadError && (
        <div className="browser-error" role="status">
          <span>{loadError}</span>
          <button onClick={refresh}>TRY AGAIN</button>
        </div>
      )}

      {isLoading && rooms.length === 0 ? (
        <div className="browser-empty" role="status">
          <span className="loading-spinner" />
          <b>SCANNING PUBLIC ARENAS</b>
          <small>Contacting the Colyseus matchmaker…</small>
        </div>
      ) : visibleRooms.length === 0 ? (
        <div className="browser-empty">
          <b>{rooms.length === 0 ? "NO PUBLIC ROOMS YET" : "NO ROOMS MATCH THIS FILTER"}</b>
          <small>{rooms.length === 0 ? "Quick Match will create a fresh arena when no compatible room is open." : "Try another mode or refresh the server list."}</small>
        </div>
      ) : (
        <div className="public-room-grid">
          {visibleRooms.map((room) => (
            <article className="public-room-card" key={room.roomId}>
              <div className="public-room-card-top">
                <span className={"room-mode-tag " + room.mode}>{room.mode.toUpperCase()}</span>
                <span className={"room-status-tag " + room.status}>{room.status === "waiting" ? "LOBBY" : room.status === "starting" ? "STARTING" : room.status === "finished" ? "FINISHED" : "LIVE MATCH"}</span>
              </div>
              <h3>{modeLabel(room.mode)}</h3>
              <div className="public-room-meta">
                <span><small>MAP</small><b>{mapLabel(room.mapId)}</b></span>
                <span><small>PLAYERS</small><b>{room.clients}<i> / </i>{room.maxClients}</b></span>
                <span><small>OPEN SLOTS</small><b>{room.availableSlots}</b></span>
              </div>
              <div className="public-room-card-bottom">
                <span className="room-id">ROOM {room.roomId.slice(0, 7).toUpperCase()}</span>
                <button onClick={() => joinRoom(room)} disabled={disabled || Boolean(joiningRoomId) || !room.joinable || !room.supported}>
                  {joiningRoomId === room.roomId ? "JOINING…" : room.supported ? "JOIN ARENA" : "CLIENT UPDATE"} <b>→</b>
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      <div className="browser-footnote">
        <span>QUICK MATCH TARGET</span>
        <b>{modeLabel(selectedMode)} · {mapLabel(selectedMapId)}</b>
        <span className="browser-auto-refresh">AUTO-REFRESH · 5 SEC</span>
      </div>
    </section>
  );
}
