# WhatsApp Contacts API Server (Baileys)

Express + TypeScript API server for loading WhatsApp contacts from multiple WhatsApp accounts using Baileys, plus a small example web client for CRM integrators.

## Scope

- Multi-account WhatsApp session management
- QR pairing flow (polling via REST)
- Cached contact storage per account
- Contact retrieval APIs for CRM integration
- Read-only WhatsApp Business contact tags (chat labels)
- On-demand contact/group avatar URL lookup
- Read-only cached conversation previews for selected contacts
- Verbose development logging for debugging

Out of scope:

- Sending WhatsApp messages
- WebSocket/SSE APIs

## Tech Stack

- Node.js + Express
- TypeScript
- [`baileys` (official package)](https://github.com/WhiskeySockets/Baileys)
- SQLite + `better-sqlite3`
- Pino + pino-http logging
- AppSignal APM for HTTP tracing and automatic 5xx reporting
- Jest + Supertest tests

Runtime note:

- This project targets Node 20+ and is pinned with `asdf` via `.tool-versions`.
- The codebase is ESM (`"type": "module"`). Local TypeScript imports use explicit `.js` specifiers (required for Node ESM + `tsconfig` `NodeNext`).
- The server still applies a Web Crypto polyfill as a compatibility safeguard for Baileys runtime assumptions.
- The npm `baileys` v7 line is currently published as prereleases (`7.0.0-rc.*`), so the dependency is pinned to a v7 RC semver range instead of `^7.0.0`.

## Project Layout

- `/src` API server source
- `/web-client` example static client
- `/data` runtime data (ignored)
- `/logs` optional file logs (ignored)
- `/API.md` endpoint reference for CRM developers

## Setup

1. Install Node.js with `asdf` (required)

```bash
asdf plugin add nodejs || true
asdf install
asdf current nodejs
```

Expected project version:

- `nodejs 20.20.0`

2. Install dependencies

```bash
npm install
```

3. Copy env file

```bash
cp .env.example .env
```

4. Set at least:

- `API_KEY`
- `PORT` (optional, default `3333`)
- `DATA_DIR` (optional, default `./data`)

## Run (Development)

```bash
npm run dev
```

If you have multiple Node versions installed globally, prefer:

```bash
asdf exec npm run dev
```

AppSignal in local development:

- AppSignal stays disabled unless `APPSIGNAL_ACTIVE=true` and both `APPSIGNAL_PUSH_API_KEY` and `APPSIGNAL_APP_NAME` are configured.
- Once those values are present in `.env`, `npm run dev` loads the repo-root `appsignal.cjs` with `NODE_OPTIONS=--require ...` before `tsx` starts the server, matching AppSignal's documented startup pattern.

Server endpoints:

- Health: `GET /health`
- Example client (served by the API): `http://localhost:3333/web-client/`

Important:

- Use the trailing slash (`/web-client/`) or the server will redirect there.
- `GET /web-client/` does **not** require `x-api-key`.
- The demo UI pre-fills API key `changeme`; change it if your `.env` uses a different `API_KEY`.
- If you see `{"error":"unauthorized"}` at `/web-client/`, you are probably hitting a different server/process on port `3333` (this project returns a different error shape) or the wrong port.
- In development/test, `.env` values now override inherited shell env vars to reduce hidden `API_KEY` mismatches.
- Use the `asdf`-pinned Node 20+ runtime for Baileys connection/pairing reliability.

## Build / Run (Production)

```bash
npm run build
npm start
```

`npm run build` now also copies the example client assets from `web-client/` to `dist/web-client/` so `/web-client/` works in compiled (`npm start`) mode.

Or explicitly through `asdf`:

```bash
asdf exec npm run build
asdf exec npm start
```

The production entrypoint is `node --enable-source-maps --require ./appsignal.cjs dist/src/server.js`, which matches AppSignal's documented recommendation to load the AppSignal initializer before the app imports Express.

## Railway Deployment (Dockerfile)

This repository includes a Railway-ready `Dockerfile` and `railway.json` so Railway uses the Docker build path and checks `/health`.

### Prerequisites

- Railway project and service created
- This repository connected to the Railway service
- Railway detects `Dockerfile` (or uses the included `railway.json` config-as-code)

### Railway Variables

Required:

- `API_KEY=<strong secret>`
- `NODE_ENV=production`
- `DATA_DIR=/data`

Recommended:

- `CORS_ORIGIN=<your CRM/web client origin>`
- `LOG_LEVEL=info` (optional; production already defaults to `info`)
- `APPSIGNAL_ACTIVE=true`
- `APPSIGNAL_PUSH_API_KEY=<appsignal push api key>`
- `APPSIGNAL_APP_NAME=wapp-2602`
- `APPSIGNAL_APP_ENV=production`
- `APPSIGNAL_HOSTNAME=<optional host label>`

Do not set:

- `PORT` (Railway injects this automatically and uses it for networking/health checks)

### Railway Volume (Required for Persistent WhatsApp State)

Attach one Railway Volume to this service and mount it at:

- `/data`

With `DATA_DIR=/data`, this preserves across redeploys/restarts:

- WhatsApp auth/session state (`accounts/<accountId>/auth/`)
- app-owned cached data and account state (`app.sqlite`)

Without a volume, the service will still run, but WhatsApp pairing/auth and SQLite-backed caches will be lost on restart/redeploy.

### Healthcheck

- Healthcheck path: `/health` (configured in `railway.json`)
- The app already listens on the Railway-injected `PORT` via `process.env.PORT`

### Runtime Notes on Railway

- v1 behavior still applies: accounts are not auto-connected on startup
- Reconnect/pairing can reuse persisted auth only if the volume is mounted correctly at `/data`
- In production, logs go to stdout by default (`LOG_FILE` defaults to `null`)
- AppSignal traces Express HTTP requests and reports unhandled `500+` errors
- This first AppSignal integration does not add custom spans for Baileys/account background work yet
- The AppSignal initializer lives at the repo root as `appsignal.cjs` so `npx @appsignal/cli diagnose` can inspect the same startup file used by development and production

## Environment Variables

Required:

- `API_KEY`

Core:

- `NODE_ENV` (`development`, `test`, `production`)
- `PORT` (default `3333`)
- `CORS_ORIGIN` (default `*`)
- `DATA_DIR` (default `./data`)
- `STORE_WRITE_MS` (default `10000`)

AppSignal:

- `APPSIGNAL_ACTIVE` (default `false`; APM only turns on when this is `true` and the required AppSignal settings are present)
- `APPSIGNAL_PUSH_API_KEY` (required when AppSignal is active)
- `APPSIGNAL_APP_NAME` (required when AppSignal is active)
- `APPSIGNAL_APP_ENV` (defaults to `NODE_ENV`)
- `APPSIGNAL_HOSTNAME` (optional host label override)

Sync behavior:

- `SYNC_QUIET_WINDOW_MS` (default `2000`)
- `SYNC_TIMEOUT_MS` (default `30000`) request wait timeout before returning `202`

Logging:

- `LOG_LEVEL` (default env-aware: `debug`/`warn`/`info`)
- `LOG_PRETTY` (default `true` in development)
- `LOG_HTTP_BODY` (default `false`)
- `LOG_BAILEYS_EVENTS` (default `true` in development)
- `LOG_BAILEYS_EVENT_PAYLOADS` (default `false`)
- `LOG_FILE` (default `./logs/app.log` in development, optional override)
- `LOG_REDACT_SENSITIVE` (default `true`)

## Data Directory Layout

Within `DATA_DIR/`:

- `app.sqlite` SQLite database for contacts, labels, JID mappings, cached messages, and persisted account status
- `accounts/<accountId>/auth/` Baileys multi-file auth state

## Development Logging (Verbose by Default)

In `NODE_ENV=development`, the server logs at `debug` level and emits detailed events for:

- HTTP requests/responses (with request ID)
- Account lifecycle actions (connect/disconnect/logout/sync)
- Baileys connection and contact events
- Contact cache persistence
- Sync telemetry (duration, counts, event observations)

Sensitive values are redacted by default:

- `x-api-key`
- `authorization`
- `cookie`
- Baileys auth credentials/keys

Log file:

- In `development`, logs are written to `logs/app.log` by default.
- You can inspect them with `tail -f logs/app.log`.

## Example CRM Flow

1. `PUT /accounts/<accountId>`
2. `POST /accounts/<accountId>/connect`
3. Poll `GET /accounts/<accountId>/status` until `connectionState` is `qr`, scan QR
4. Poll until `connectionState` becomes `open`
5. `POST /accounts/<accountId>/sync`
6. `GET /accounts/<accountId>/contacts`
7. Optional: `GET /accounts/<accountId>/contacts/<jid>/avatar?quality=low|high`
8. Optional: `GET /accounts/<accountId>/contacts/<jid>` to read `tags[]` (chat labels with `colorHex`)

The example `/web-client/` now:

- shows contacts ordered by latest activity
- lets you click a contact to view the latest cached conversation (read-only)
- loads the selected contact avatar on demand and lets you switch low/high quality plus refresh (`/contacts/:jid/avatar`)

## Testing

```bash
npm test
```

Or:

```bash
asdf exec npm test
```

Tests cover:

- config defaults
- account ID validation
- logger redaction config
- file repository read/write
- contact store merge/search
- API route auth + contract behavior (mocked account manager)

## Notes / Limitations

- Baileys behavior depends on WhatsApp Web protocol changes.
- Contact availability is event-driven; the sync endpoint now triggers a Baileys app-state resync and then stabilizes/snapshots the cached contacts (there is no direct “fetch all contacts” RPC).
- The server best-effort canonicalizes recoverable LID contacts/chats to PN JIDs (`@s.whatsapp.net`) and accepts mapped LID aliases on contact/conversation reads.
- The same LID alias resolution is used for on-demand avatar fetches (`GET /accounts/:accountId/contacts/:jid/avatar`).
- The same alias resolution behavior is used when reading contact tags from `GET /accounts/:accountId/contacts/:jid`.
- LID<->PN mappings are learned from message key `remoteJidAlt`/`participantAlt`, contact `phoneNumber` fields, Baileys internal mapping cache, and (when emitted) `lid-mapping.update`.
- Contact tags are read-only and event-driven from Baileys label events (`labels.edit` and `labels.association`).
- Tag responses include `colorHex` (not numeric color IDs) and only include chat-level associations (`label_jid`).
- Contact names are primarily populated from WhatsApp/Baileys contact events; when those names are missing, the server may best-effort backfill `displayName` from inbound sender metadata (for example `pushName`) while preserving `notify`/`verifiedName`.
- Avatar URLs are fetched on demand from WhatsApp/Baileys and are not persisted in SQLite contact records (they may expire and can be blocked by contact privacy settings).
- Some contacts may still appear as phone numbers only if no eligible inbound message metadata has been seen for that contact.
- Some contacts/chats may still remain as LIDs if WhatsApp/Baileys has not provided a reliable PN mapping for them yet.
- Sessions are not auto-connected on server startup in v1.
- Running on Node <20 is unsupported for this project (Baileys runtime/handshake failures are likely).

## Troubleshooting

### `/web-client/` shows `{"error":"unauthorized"}`

This is usually one of these issues:

1. You are hitting a different process on port `3333` (common if another `node server.js` is already running).
2. You started a different project in the same terminal tab.
3. You opened the wrong host/port in the browser.

Quick checks:

1. Open `http://localhost:3333/health` and confirm it returns `service: "wapp-contacts-api"`.
2. Start this project with:

```bash
npm run dev
```

or

```bash
npm run build
npm start
```

3. Watch startup logs for `Configured example web client static path` and confirm `webClientExists: true`.
4. If `/web-client/` still fails, the server now logs one of these explicit messages:
   - `web-client request failed because static directory is missing`
   - `web-client request failed because index.html is missing`
   - `web-client asset not found`
5. For API key issues, compare the startup `apiKeyFingerprint` with the `expectedApiKeyFingerprint` / `providedApiKeyFingerprint` shown in auth warning logs (safe hashes, not raw secrets).

After code changes, rebuild/restart the server:

```bash
npm run build
npm start
```
