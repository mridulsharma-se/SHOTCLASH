import { useCallback, useEffect, useState } from "react";
import type { Room } from "@colyseus/sdk";
import {
  MatchmakingError,
  MatchmakingService,
  type PublicGameMode,
  type PublicRoom
} from "../network/MatchmakingService.js";

export interface ServerBrowserProps {
  matchmaking: MatchmakingService;
  playerName: string;
  onJoined: (room: Room) => void;
  refreshIntervalMs?: number;
}

type ModeFilter = "all" | PublicGameMode;

export function ServerBrowser({
  matchmaking,
  playerName,
  onJoined,
  refreshIntervalMs = 8000
}: ServerBrowserProps) {
  const [rooms, setRooms] = useState<PublicRoom[]>([]);
  const [filter, setFilter] = useState<ModeFilter>("all");
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState("");
  const [error, setError] = useState("");
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await matchmaking.listPublicRooms({
        modes: filter === "all" ? ["ffa", "tdm"] : [filter],
        joinableOnly: true
      });
      setRooms(next);
      setLastUpdated(Date.now());
      setError("");
    } catch {
      setError("Unable to reach the public matchmaker. Check your connection and retry.");
    } finally {
      setLoading(false);
    }
  }, [filter, matchmaking]);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const next = await matchmaking.listPublicRooms({
          modes: filter === "all" ? ["ffa", "tdm"] : [filter],
          joinableOnly: true
        });
        if (active) {
          setRooms(next);
          setLastUpdated(Date.now());
          setError("");
        }
      } catch {
        if (active) setError("Unable to reach the public matchmaker. Check your connection and retry.");
      } finally {
        if (active) setLoading(false);
      }
    };
    setLoading(true);
    void load();
    const interval = window.setInterval(() => { void load(); }, Math.max(3000, refreshIntervalMs));
    return () => {
      active = false;
      window.clearInterval(interval);
    };
  }, [filter, matchmaking, refreshIntervalMs]);

  const join = async (roomId: string) => {
    if (joining) return;
    setJoining(roomId);
    setError("");
    try {
      const room = await matchmaking.joinPublicRoom(roomId, playerName);
      onJoined(room);
    } catch (cause) {
      setError(cause instanceof MatchmakingError ? cause.message : "Could not join this match.");
      await refresh();
    } finally {
      setJoining("");
    }
  };

  const quickMatch = async () => {
    if (joining) return;
    setJoining("quick");
    setError("");
    try {
      const room = await matchmaking.quickMatch({
        ...(filter === "all" ? {} : { mode: filter }),
        name: playerName
      });
      onJoined(room);
    } catch (cause) {
      setError(cause instanceof MatchmakingError ? cause.message : "Quick Match could not find a server.");
      await refresh();
    } finally {
      setJoining("");
    }
  };

  const statusLabel = (room: PublicRoom): string => {
    switch (room.status) {
      case "starting": return "STARTING";
      case "live": return "IN MATCH";
      case "finished": return "FINISHED";
      default: return "WAITING";
    }
  };

  return (
    <section className="server-browser" aria-label="Public server browser">
      <header className="server-browser-header">
        <div>
          <span className="server-browser-eyebrow">PUBLIC MATCHMAKING</span>
          <h2>SERVER BROWSER</h2>
          <p>{rooms.length} JOINABLE {rooms.length === 1 ? "SERVER" : "SERVERS"}</p>
        </div>
        <div className="server-browser-actions">
          <button type="button" onClick={() => void refresh()} disabled={loading || Boolean(joining)}>
            {loading ? "SCANNING…" : "REFRESH"}
          </button>
          <button type="button" className="server-browser-quick" onClick={() => void quickMatch()} disabled={loading || Boolean(joining)}>
            {joining === "quick" ? "FINDING MATCH…" : "QUICK MATCH"}
          </button>
        </div>
      </header>

      <nav className="server-browser-filters" aria-label="Filter game mode">
        {(["all", "ffa", "tdm"] as const).map((mode) => (
          <button
            type="button"
            key={mode}
            className={filter === mode ? "active" : ""}
            aria-pressed={filter === mode}
            onClick={() => setFilter(mode)}
          >
            {mode === "all" ? "ALL MODES" : mode.toUpperCase()}
          </button>
        ))}
      </nav>

      {error && <p className="server-browser-error" role="alert">{error}</p>}
      <div className="server-browser-list" aria-live="polite">
        {rooms.map((room) => (
          <article className="server-browser-row" key={room.roomId}>
            <div className="server-browser-map">
              <strong>{room.mapId === "industrial" ? "INDUSTRIAL-01" : "CARGO-02"}</strong>
              <span>{room.mode.toUpperCase()}</span>
            </div>
            <div className="server-browser-room">
              <strong>{room.name.toUpperCase()}</strong>
              <span>{room.roomId}</span>
            </div>
            <div className="server-browser-population">
              <strong>{room.clients}/{room.maxClients}</strong>
              <span>PLAYERS</span>
            </div>
            <div className="server-browser-status">
              <strong>{statusLabel(room)}</strong>
              <span>{room.openSlots} OPEN SLOTS</span>
            </div>
            <button
              type="button"
              onClick={() => void join(room.roomId)}
              disabled={Boolean(joining) || room.openSlots <= 0}
            >
              {joining === room.roomId ? "JOINING…" : "JOIN"}
            </button>
          </article>
        ))}
        {!loading && rooms.length === 0 && (
          <div className="server-browser-empty">
            <strong>NO PUBLIC MATCHES FOUND</strong>
            <span>Try another mode or refresh in a moment.</span>
          </div>
        )}
      </div>
      <footer className="server-browser-footer">
        <span>{loading ? "UPDATING SERVER LIST" : "LIVE SERVER SNAPSHOT"}</span>
        <span>{lastUpdated ? "UPDATED " + new Date(lastUpdated).toLocaleTimeString() : "WAITING FOR MATCHMAKER"}</span>
      </footer>
    </section>
  );
}
