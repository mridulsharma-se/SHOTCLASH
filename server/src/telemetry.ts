import { performance } from "node:perf_hooks";

type SafeLogFields = Record<string, string | number | boolean | null>;

const startedAt = performance.now();
const rooms = new Set<string>();
const players = new Map<string, boolean>();
const tickEvents: Array<{ at: number; roomId: string; driftMs: number }> = [];
const messageEvents: number[] = [];
const latencySamples: number[] = [];
const reconnectEvents: number[] = [];
const messageCounts = new Map<string, number>();

let totalMessages = 0;
let invalidMessageCount = 0;
let reconnectCount = 0;
let cpuBaseline = process.cpuUsage();
let cpuBaselineAt = performance.now();
let lastCpuPercent = 0;

function playerKey(roomId: string, sessionId: string): string {
  return roomId + ":" + sessionId;
}

function trimWindow(values: number[], now: number, windowMs = 10_000): void {
  while (values.length > 0 && values[0]! < now - windowMs) values.shift();
}

function percentile(values: number[], fraction: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * fraction) - 1));
  return Number(sorted[index]!.toFixed(2));
}

export function logEvent(event: string, fields: SafeLogFields = {}): void {
  console.info(JSON.stringify({
    timestamp: new Date().toISOString(),
    level: "info",
    service: "shotclash",
    event,
    ...fields
  }));
}

export function recordRoomCreated(roomId: string): void {
  rooms.add(roomId);
  logEvent("room_created", { activeRooms: rooms.size });
}

export function recordRoomDisposed(roomId: string): void {
  rooms.delete(roomId);
  for (const key of players.keys()) {
    if (key.startsWith(roomId + ":")) players.delete(key);
  }
  logEvent("room_disposed", { activeRooms: rooms.size });
}

export function setPlayerConnected(roomId: string, sessionId: string, connected: boolean): void {
  players.set(playerKey(roomId, sessionId), connected);
}

export function removePlayer(roomId: string, sessionId: string): void {
  players.delete(playerKey(roomId, sessionId));
}

export function recordTick(roomId: string, actualIntervalMs: number, expectedIntervalMs: number): void {
  const now = performance.now();
  tickEvents.push({ at: now, roomId, driftMs: Math.abs(actualIntervalMs - expectedIntervalMs) });
  while (tickEvents.length > 6000 || (tickEvents[0]?.at ?? now) < now - 10_000) tickEvents.shift();
}

export function recordMessage(messageType: string): void {
  const now = performance.now();
  totalMessages += 1;
  messageEvents.push(now);
  trimWindow(messageEvents, now);
  messageCounts.set(messageType, (messageCounts.get(messageType) ?? 0) + 1);
}

export function recordInvalidMessage(messageType: string): void {
  invalidMessageCount += 1;
  if (invalidMessageCount === 1 || invalidMessageCount % 100 === 0) {
    logEvent("invalid_message_summary", { messageType, invalidMessageCount });
  }
}

export function recordLatency(milliseconds: number): void {
  if (!Number.isFinite(milliseconds) || milliseconds < 0 || milliseconds > 30_000) return;
  latencySamples.push(milliseconds);
  if (latencySamples.length > 512) latencySamples.shift();
}

export function recordReconnect(): void {
  reconnectCount += 1;
  const now = performance.now();
  reconnectEvents.push(now);
  trimWindow(reconnectEvents, now, 60_000);
}

export interface TelemetrySnapshot {
  status: "ok";
  uptimeSeconds: number;
  activeRooms: number;
  connectedPlayers: number;
  serverTickRate: number;
  averageRoomTickRate: number;
  simulationTickDriftMs: number;
  messageThroughputPerSecond: number;
  messageCounts: Record<string, number>;
  networkLatencyMs: { average: number; p50: number; p95: number; samples: number };
  cpuPercent: number;
  memoryBytes: { rss: number; heapUsed: number; heapTotal: number; external: number };
  reconnectionFrequency: { total: number; perMinute: number };
  invalidMessageCount: number;
  totalMessages: number;
}

export function getTelemetrySnapshot(): TelemetrySnapshot {
  const now = performance.now();
  const elapsedSeconds = Math.max(1, Math.min(10, (now - startedAt) / 1000));
  while (tickEvents.length > 0 && tickEvents[0]!.at < now - 10_000) tickEvents.shift();
  trimWindow(messageEvents, now);
  trimWindow(reconnectEvents, now, 60_000);

  const cpuDelta = process.cpuUsage(cpuBaseline);
  const cpuWallMicroseconds = Math.max(1, (now - cpuBaselineAt) * 1000);
  lastCpuPercent = ((cpuDelta.user + cpuDelta.system) / cpuWallMicroseconds) * 100;
  cpuBaseline = process.cpuUsage();
  cpuBaselineAt = now;

  const memory = process.memoryUsage();
  const drift = tickEvents.map((entry) => entry.driftMs);
  const roomTicks = new Map<string, number>();
  for (const entry of tickEvents) roomTicks.set(entry.roomId, (roomTicks.get(entry.roomId) ?? 0) + 1);
  const averageRoomTicks = roomTicks.size > 0
    ? [...roomTicks.values()].reduce((sum, count) => sum + count, 0) / roomTicks.size
    : 0;
  const reconnectWindowMinutes = Math.max(1 / 60, Math.min(1, (now - startedAt) / 60_000));
  const latencyAverage = latencySamples.length > 0
    ? latencySamples.reduce((sum, value) => sum + value, 0) / latencySamples.length
    : 0;

  return {
    status: "ok",
    uptimeSeconds: Number(((now - startedAt) / 1000).toFixed(1)),
    activeRooms: rooms.size,
    connectedPlayers: [...players.values()].filter(Boolean).length,
    serverTickRate: Number((tickEvents.length / elapsedSeconds).toFixed(2)),
    averageRoomTickRate: Number((averageRoomTicks / elapsedSeconds).toFixed(2)),
    simulationTickDriftMs: drift.length > 0
      ? Number((drift.reduce((sum, value) => sum + value, 0) / drift.length).toFixed(2))
      : 0,
    messageThroughputPerSecond: Number((messageEvents.length / elapsedSeconds).toFixed(2)),
    messageCounts: Object.fromEntries(messageCounts),
    networkLatencyMs: {
      average: Number(latencyAverage.toFixed(2)),
      p50: percentile(latencySamples, 0.5),
      p95: percentile(latencySamples, 0.95),
      samples: latencySamples.length
    },
    cpuPercent: Number(lastCpuPercent.toFixed(2)),
    memoryBytes: {
      rss: memory.rss,
      heapUsed: memory.heapUsed,
      heapTotal: memory.heapTotal,
      external: memory.external
    },
    reconnectionFrequency: {
      total: reconnectCount,
      perMinute: Number((reconnectEvents.length / reconnectWindowMinutes).toFixed(2))
    },
    invalidMessageCount,
    totalMessages
  };
}

export function renderPrometheusMetrics(): string {
  const metrics = getTelemetrySnapshot();
  return [
    "# HELP shotclash_active_rooms Active Colyseus rooms.",
    "# TYPE shotclash_active_rooms gauge",
    "shotclash_active_rooms " + metrics.activeRooms,
    "# HELP shotclash_connected_players Connected players.",
    "# TYPE shotclash_connected_players gauge",
    "shotclash_connected_players " + metrics.connectedPlayers,
    "# HELP shotclash_server_tick_rate Aggregate room simulation ticks per second.",
    "# TYPE shotclash_server_tick_rate gauge",
    "shotclash_server_tick_rate " + metrics.serverTickRate,
    "# HELP shotclash_average_room_tick_rate Average simulation ticks per second per active room.",
    "# TYPE shotclash_average_room_tick_rate gauge",
    "shotclash_average_room_tick_rate " + metrics.averageRoomTickRate,
    "# HELP shotclash_tick_drift_ms Mean absolute simulation tick drift in milliseconds.",
    "# TYPE shotclash_tick_drift_ms gauge",
    "shotclash_tick_drift_ms " + metrics.simulationTickDriftMs,
    "# HELP shotclash_message_throughput_per_second Incoming room messages per second.",
    "# TYPE shotclash_message_throughput_per_second gauge",
    "shotclash_message_throughput_per_second " + metrics.messageThroughputPerSecond,
    "# HELP shotclash_network_latency_average_ms Server-measured ping round-trip average.",
    "# TYPE shotclash_network_latency_average_ms gauge",
    "shotclash_network_latency_average_ms " + metrics.networkLatencyMs.average,
    "# HELP shotclash_network_latency_p50_ms Server-measured ping round-trip p50.",
    "# TYPE shotclash_network_latency_p50_ms gauge",
    "shotclash_network_latency_p50_ms " + metrics.networkLatencyMs.p50,
    "# HELP shotclash_network_latency_p95_ms Server-measured ping round-trip p95.",
    "# TYPE shotclash_network_latency_p95_ms gauge",
    "shotclash_network_latency_p95_ms " + metrics.networkLatencyMs.p95,
    "# HELP shotclash_process_cpu_percent Process CPU percentage over the latest metrics sample.",
    "# TYPE shotclash_process_cpu_percent gauge",
    "shotclash_process_cpu_percent " + metrics.cpuPercent,
    "# HELP shotclash_process_resident_memory_bytes Resident process memory in bytes.",
    "# TYPE shotclash_process_resident_memory_bytes gauge",
    "shotclash_process_resident_memory_bytes " + metrics.memoryBytes.rss,
    "# HELP shotclash_reconnections_total Successful room reconnections.",
    "# TYPE shotclash_reconnections_total counter",
    "shotclash_reconnections_total " + metrics.reconnectionFrequency.total,
    "# HELP shotclash_invalid_messages_total Invalid or rejected malformed messages.",
    "# TYPE shotclash_invalid_messages_total counter",
    "shotclash_invalid_messages_total " + metrics.invalidMessageCount,
    ""
  ].join("\n");
}
