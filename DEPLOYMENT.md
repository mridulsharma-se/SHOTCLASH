# SHOTCLASH production deployment

## Supported topology

Run SHOTCLASH as a persistent Node.js 22 container or service. The process hosts Colyseus multiplayer rooms, private invite lookup, health endpoints, and (by default) the compiled Vite frontend. It must not be deployed as a serverless function.

Single-process mode is the default. When REDIS_URL is configured, the server uses Colyseus RedisPresence and RedisDriver, and private invite lookup is stored in the shared Presence hashes rather than process-local Maps. The server fails fast if SHOTCLASH_REPLICA_COUNT is greater than one without both REDIS_URL and a per-process PUBLIC_SERVER_URL. Each replica must advertise a unique public address reachable by clients so room-owner routing works.

## Local Docker Compose

1. Copy the sample environment file.

       cp .env.example .env

2. For same-origin local hosting, leave VITE_GAME_SERVER_URL as http://localhost:2567 (or empty to use the page origin).

3. Build and start the service.

       docker compose up --build -d

4. Verify health and frontend delivery.

       curl --fail http://127.0.0.1:2567/health/live
       curl --fail http://127.0.0.1:2567/health/ready
       curl --fail http://127.0.0.1:2567/

5. Follow logs and stop cleanly.

       docker compose logs -f shotclash
       docker compose down

Compose binds the host port to 127.0.0.1 by default so a host reverse proxy can expose it. Change SHOTCLASH_PORT to select another local port. The container runs as the unprivileged node user and has a 30-second stop grace period.

## Production container hosting

Use a platform that supports a long-running Node.js/Docker process, persistent TCP/WebSocket connections, health checks, and graceful SIGTERM delivery. Configure exactly one replica until Redis-backed multi-process routing has been verified with the target host.

Build the image with the public game-server URL embedded into the Vite client at build time:

       docker build --build-arg VITE_GAME_SERVER_URL=https://game.example.com -t shotclash:production .

For a same-origin deployment where the frontend is served by this container, leave VITE_GAME_SERVER_URL empty. The client then uses the page origin.

Run the container with these runtime settings (supply the actual domain and allowed frontend origin):

       NODE_ENV=production
       HOST=0.0.0.0
       PORT=2567
       PUBLIC_SERVER_URL=https://game.example.com
       CORS_ORIGINS=https://play.example.com
       SHOTCLASH_REPLICA_COUNT=1

Publish container port 2567 behind a TLS-terminating reverse proxy. The service must remain running for the lifetime of active matches. Do not deploy the Colyseus process to serverless functions.

### Frontend and server origins

- Same origin: serve the Vite frontend and Colyseus server through the same HTTPS hostname. Leave VITE_GAME_SERVER_URL empty; same-origin browser requests and WebSocket upgrades are accepted.
- Separate frontend: set VITE_GAME_SERVER_URL to the public HTTPS game-server origin at build time, for example https://game.example.com. Set CORS_ORIGINS to the exact frontend origin, for example https://play.example.com.
- VITE_GAME_SERVER_URL is compiled into the browser bundle. Changing it requires rebuilding the frontend/image.
- VITE_BUILD_SOURCEMAP defaults to false, so production browser assets do not ship source maps. Set it to true only for a deliberate debug build.
- CORS_ORIGINS is a comma-separated list of exact origins (scheme + hostname + optional port), without paths or trailing slashes. Production browser requests from other origins are rejected. Same-host requests are allowed. Requests without an Origin header remain available for health probes and non-browser clients.

## HTTPS, WSS, and reverse proxy

Terminate TLS at Nginx, Caddy, Traefik, or the hosting platform's HTTPS proxy. The browser connects to an https:// endpoint; the Colyseus SDK upgrades the connection to secure WebSockets (WSS). The application container listens on HTTP inside the private network.

An Nginx example is provided at deploy/nginx/shotclash.conf.example. It includes HTTP-to-HTTPS redirection, WebSocket Upgrade/Connection headers, disabled proxy buffering, and long read/send timeouts. Install valid certificates for the configured hostname before enabling the TLS server block.

For Nginx, preserve these behaviours:

- HTTP/1.1 to the upstream.
- Forward Upgrade and Connection headers.
- Forward the original Host and X-Forwarded-Proto headers.
- Disable proxy buffering for WebSockets.
- Use proxy_read_timeout and proxy_send_timeout longer than the maximum expected match/session duration (the example uses one hour).
- Do not terminate idle WebSocket connections more aggressively than the Colyseus ping/pong settings.

The application does not manage certificates itself. TLS termination and certificate renewal belong to the reverse proxy or hosting platform.

## Environment variables

| Variable | Where | Purpose |
| --- | --- | --- |
| VITE_GAME_SERVER_URL | Build time | Public HTTP(S) game-server origin used by the browser. Leave empty for same-origin. Use https:// in production so the SDK connects over WSS. |
| VITE_BUILD_SOURCEMAP | Build time | Optional browser source maps. Defaults to false; enable only for intentional debug builds. |
| NODE_ENV | Runtime | Set to production for deployed containers. |
| HOST | Runtime | Bind address; use 0.0.0.0 inside a container. |
| PORT | Runtime | Internal HTTP/WebSocket port; default 2567. |
| CORS_ORIGINS | Runtime | Comma-separated exact browser origins allowed to call the server. |
| PUBLIC_SERVER_URL | Runtime | Public Colyseus address for this process. Required and unique per process when replicas exceed one; use HTTPS in production. |
| REDIS_URL | Runtime | Optional shared Redis connection URL. Enables RedisPresence, RedisDriver, and shared invite lookup. |
| SHOTCLASH_REPLICA_COUNT | Runtime | Declared replica count. Defaults to 1; values above 1 require REDIS_URL and PUBLIC_SERVER_URL. |
| SHOTCLASH_PORT | Compose | Host-side port bound to 127.0.0.1; default 2567. |

No deployment credentials or secrets are required by the current game server. Do not commit real secrets or production .env files.

## Health, logs, and monitoring

- GET /health/live returns 200 while the process is alive.
- GET /health/ready returns 200 only after Colyseus has completed startup and the process is accepting connections. It returns 503 during startup or shutdown.
- GET /health is retained as a compatibility alias for liveness.
- Docker and Compose health checks use /health/ready.
- The process writes startup, shutdown, and error messages to stdout/stderr. Collect these through the container platform's log service.
- Alert on sustained readiness failures, repeated restarts, abnormal exit codes, and WebSocket connection failures.

## Graceful shutdown and match state

Colyseus handles SIGTERM and SIGINT. It first invokes the server shutdown hook, removes the process from new matchmaking, locks its rooms, invokes each room's shutdown hook, waits for rooms to dispose, and closes transport/presence/driver resources.

SHOTCLASH marks readiness false at the beginning of that process. Each room sends a shutdown event containing the current winner/scoreboard summary, stops movement and combat input, keeps the state available during an eight-second drain window, and then disconnects its clients. Docker Compose allows 30 seconds for the process to exit.

Current match state is in memory and is not durably saved. The shutdown summary is sent to connected clients; it is not a database-backed match history. Use a persistent match store before promising recovery of active matches after a host crash.

## Redis-backed multi-process deployment

To enable multiple processes, set the same REDIS_URL on every process. This activates Colyseus RedisPresence and RedisDriver and moves private invite registration, lookup, and cleanup into shared Presence hashes. Set SHOTCLASH_REPLICA_COUNT to the actual process count on every instance.

Each process must have its own unique PUBLIC_SERVER_URL that is directly reachable by clients. A single shared load-balanced address is not sufficient for room-owner routing: the initial matchmaking request can enter through the load balancer, but the seat reservation response must direct the WebSocket to the process that owns the room. Configure the load balancer and TLS certificates for those per-process public addresses.

The CI workflow starts two processes against one Redis service and checks cross-process public matchmaking, private invite lookup, private-room joining, and reconnection. Validate the same flows with the actual production network/load balancer before increasing replicas. Redis does not make room state durable if a process crashes; rooms remain owned by their host process.

## Validation

The CI workflow runs dependency audits, TypeScript validation, unit/multiplayer tests, server and frontend production builds, a Docker build, health/static delivery checks, a real SDK WebSocket/private-invite smoke test, Redis multi-process tests, SIGTERM shutdown, and container restart checks.

The application is not considered deployed merely because the image builds. Configure the domain, TLS, persistent hosting, environment variables, and health monitoring in the chosen hosting provider before announcing a live deployment.
