# SHOTCLASH in-game communication

The chat system is attached to each ArenaRoom without replacing or reusing the kill feed.

## Channels

- Global: all connected players in the same match.
- Team: same-team players in TDM rooms only.
- Party: members registered with the process-wide PartyChatHub, including members connected to different match rooms.

Match and team chat isolate living players from dead players by default. Dead players can communicate with other dead players, but not with living players. Party chat is private to the party and is not subject to match spectator isolation.

## Client/server messages

- Client to server: chat:send with channel and message.
- Server to client: chat:message with server-generated id, senderSessionId, senderName, text, createdAt, and channel.
- Server to client: chat:membership with partyId and memberCount.
- Server to client: chat:error with a stable error code and readable message.
- Client to server: chat:report with targetSessionId, channel, reason, and optional details.
- Server to client: chat:report:ack after a validated report is recorded.

The server normalizes and length-checks every message, filters basic profanity, rate-limits each sender to five messages per five seconds, rejects identical repeats for eight seconds, and validates channel membership before delivery. Reports are rate-limited to two per minute.

## Connecting PartyService

Party chat is bridged through PartyChatHub. After PartyService has authoritatively validated a member, import partyChatHub from server/src/PartyChatHub.js and call setMembership(sessionId, partyId, playerName) when assigned, and removeMembership(sessionId) when removed. Call these only from trusted server-side code; never accept partyId from a chat payload. ArenaRoom re-subscribes the session on reconnect, and the client sends chat:sync after installing its listeners.

The hub is process-local. If SHOTCLASH is deployed across multiple server processes, replace its delivery loop with shared pub/sub while keeping the same interface.

## Reports

ChatReportService keeps a bounded in-memory queue of the most recent 500 reports and emits a structured server log entry. Connect its sink to durable moderation storage before relying on reports across server restarts.
