# API Reference (CRM Integration)

This document is for CRM developers integrating with the WhatsApp Contacts API server.

Scope of this API:

- Manage multiple WhatsApp accounts (connect/disconnect/logout/clear_data)
- Pair accounts via QR (REST polling flow)
- Trigger/stabilize contact sync
- Read normalized cached contacts
- Read WhatsApp Business chat tags for contacts (read-only)
- Read cached conversation messages (read-only)
- Send outbound text messages to a known contact JID
- Fetch on-demand avatar URLs (JSON URL, not image bytes)

Persistence note:

- Cached contacts, labels, JID mappings, messages, and account status are stored in `DATA_DIR/app.sqlite`.
- Baileys auth credentials remain on disk under `DATA_DIR/accounts/<accountId>/auth/`.

For server setup/deployment details, see `README.md`.

## Quick Start (Integration)

This is the shortest reliable flow to get contacts into a CRM.

1. Ensure an account exists
2. Start/connect the WhatsApp session
3. Poll account status until QR is available, then scan it
4. Poll until the account is connected (`connectionState = open`)
5. Trigger contact sync
6. Read contacts from the cache

### Base URL and auth

Base URL examples:

- `http://localhost:3333`
- `https://your-host.example.com`

All API endpoints require:

```http
x-api-key: <API_KEY>
```

Public endpoints:

- `GET /health`
- `GET /web-client/` (example UI served by this API server)

### Quick-start with `curl`

Set variables:

```bash
BASE_URL="http://localhost:3333"
API_KEY="changeme"
ACCOUNT_ID="crm_account_1"
```

1. Create/ensure the account (idempotent)

```bash
curl -sS -X PUT "$BASE_URL/accounts/$ACCOUNT_ID" \
  -H "x-api-key: $API_KEY"
```

2. Start connection (idempotent while already connecting/open)

```bash
curl -sS -X POST "$BASE_URL/accounts/$ACCOUNT_ID/connect" \
  -H "x-api-key: $API_KEY"
```

3. Poll status until QR appears, then scan `account.qrDataUrl` or `account.qr`

```bash
curl -sS "$BASE_URL/accounts/$ACCOUNT_ID/status" \
  -H "x-api-key: $API_KEY"
```

4. Keep polling until `account.connectionState` becomes `open`

5. Trigger sync

```bash
curl -sS -X POST "$BASE_URL/accounts/$ACCOUNT_ID/sync" \
  -H "x-api-key: $API_KEY"
```

6. Read contacts

```bash
curl -sS "$BASE_URL/accounts/$ACCOUNT_ID/contacts?limit=50" \
  -H "x-api-key: $API_KEY"
```

### Quick-start integration flow (recommended polling behavior)

- Poll `GET /accounts/:accountId/status` every `1-2s` during QR/login.
- After calling `POST /sync`:
  - If response is `200`, sync finished during the request.
  - If response is `202`, sync is still running; poll `GET /accounts/:accountId/status` and inspect `account.sync.status`.
- Consider the account ready for CRM reads when:
  - `account.connectionState === "open"`, and
  - `account.sync.status === "completed"` (or you have acceptable cached data already).

## API Conventions

### Request bodies

- Most endpoints are path/query/header driven.
- `POST /accounts/:accountId/contacts/:jid/messages` requires a JSON body.

### Timestamps

All timestamps are ISO 8601 strings in UTC (for example `2026-02-26T14:15:00.000Z`).

### Request ID header

The server returns an `x-request-id` response header on all requests.

- If you send `x-request-id`, the server echoes it.
- Otherwise, the server generates one.

This is useful for support/debugging with server logs.

### Account IDs

`accountId` must match:

```regex
^[a-zA-Z0-9_-]{1,64}$
```

Invalid values return `400 INVALID_ACCOUNT_ID`.

### JIDs and URL encoding

Endpoints that include `:jid` expect URL-encoded values.

Example:

- Raw JID: `123456789@s.whatsapp.net`
- URL path segment: `123456789%40s.whatsapp.net`

Use `encodeURIComponent(jid)` in your client.

### LID aliases and canonical JIDs (important)

The server attempts to canonicalize recoverable LID contacts/chats to PN JIDs (`@s.whatsapp.net`).

- Contact lookup endpoints accept canonical PN JIDs or mapped LID aliases.
- Conversation reads also resolve aliases and merge cached messages when possible.
- Some contacts/chats may still remain as LIDs if no reliable mapping exists yet.

### Pagination and limits

`GET /contacts`:

- `limit` default `50`, max `500`
- `cursor` is an opaque pagination cursor (do not parse)

`GET /conversation`:

- `limit` default `50`, max `200`
- No cursor (returns the most recent `limit` cached messages)

## Error Format

All errors use this JSON envelope:

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Human readable message",
    "details": {}
  }
}
```

Notes:

- HTTP status code is the primary signal (for example `404`, `409`).
- Some `404` responses use `error.code = "BAD_REQUEST"` (for example unknown contact or unknown route).

### Common error codes

- `UNAUTHORIZED` (`401`) invalid or missing `x-api-key`
- `INVALID_ACCOUNT_ID` (`400`) bad `accountId` format
- `ACCOUNT_NOT_FOUND` (`404`) account has not been created/seen before
- `NOT_CONNECTED` (`409`) action requires a live WhatsApp connection
- `BAD_REQUEST` (`400` or `404`) invalid query/path values or missing contact
- `INTERNAL_ERROR` (`500`) unexpected server error

## Data Models

### `AccountStatus`

Returned by most account endpoints inside `{ "account": ... }`.

```json
{
  "accountId": "crm_account_1",
  "createdAt": "2026-02-25T18:00:00.000Z",
  "connectionState": "open",
  "isConnected": true,
  "qr": null,
  "qrDataUrl": null,
  "qrUpdatedAt": null,
  "lastConnectedAt": "2026-02-25T18:08:12.000Z",
  "lastDisconnectedAt": null,
  "lastError": null,
  "contactCount": 187,
  "sync": {
    "syncRunId": "b54f5d8d-2f2a-42e6-a7e9-1e3620f86f7b",
    "status": "completed",
    "startedAt": "2026-02-25T18:10:00.000Z",
    "completedAt": "2026-02-25T18:10:02.400Z",
    "durationMs": 2400,
    "contactsWritten": 187,
    "eventsObserved": 3,
    "error": null
  },
  "updatedAt": "2026-02-25T18:10:02.401Z"
}
```

`connectionState` values (all possible account connection statuses):

- `idle`:
  - Meaning: No active socket connection attempt is running.
  - Typical when: Account was just created/loaded, or app restarted before reconnect.
  - What to do: Call `POST /accounts/:accountId/connect` to start pairing/connection.
- `connecting`:
  - Meaning: Socket startup/handshake is in progress.
  - Typical when: Right after calling `POST /accounts/:accountId/connect`, or during auto-reconnect.
  - What to do: Keep polling `GET /accounts/:accountId/status`.
- `qr`:
  - Meaning: Pairing QR is available in `account.qr` and `account.qrDataUrl`.
  - Typical when: Account is not yet authenticated on WhatsApp.
  - What to do: Show the QR to the user and keep polling until state changes to `open`.
- `open`:
  - Meaning: Session is connected and usable for sync/read operations.
  - Typical when: Pairing/auth succeeded and socket is healthy.
  - What to do: Trigger/poll sync as needed, then read contacts.
- `close`:
  - Meaning: Connection is currently closed.
  - Typical when: Manual `POST /disconnect`, transient network issue, or temporary socket close.
  - What to do: If this was not intentional, keep polling because auto-reconnect may move state back to `connecting`/`open`.
- `logged_out`:
  - Meaning: WhatsApp credentials/session are no longer valid for this account.
  - Typical when: User logged out from device/session or API `POST /logout` was called.
  - What to do: Call `POST /accounts/:accountId/connect` and complete QR pairing again.
- `error`:
  - Meaning: Reconnect attempts were exhausted and session entered a terminal error state.
  - Typical when: Repeated unexpected connection failures.
  - What to do: Call `POST /accounts/:accountId/connect` to start a fresh connect attempt, then monitor status.

`sync.status` values (all possible account sync statuses):

- `idle`:
  - Meaning: No sync run is active.
  - Typical when: Before first sync, or after restart without an in-flight run.
  - What to do: Call `POST /accounts/:accountId/sync` when you need refresh.
- `running`:
  - Meaning: A sync run is in progress and contact cache is being stabilized.
  - Typical when: Shortly after `POST /accounts/:accountId/sync` returns `202`.
  - What to do: Continue polling `GET /accounts/:accountId/status`.
- `completed`:
  - Meaning: Last sync run finished successfully.
  - Typical when: Sync settled and cache snapshot was persisted.
  - What to do: Read contacts from `GET /accounts/:accountId/contacts`.
- `failed`:
  - Meaning: Last sync run ended with an error.
  - Typical when: Unexpected failure during sync flow.
  - What to do: Check `account.sync.error`, ensure `connectionState` is `open`, and retry `POST /accounts/:accountId/sync`.

### `ContactRecord`

```json
{
  "accountId": "crm_account_1",
  "jid": "123456789@s.whatsapp.net",
  "phoneNumber": "123456789",
  "displayName": "Alice",
  "notify": "Alice",
  "verifiedName": null,
  "isBusiness": false,
  "isGroup": false,
  "isMe": false,
  "lastActivityAt": "2026-02-25T18:09:57.000Z",
  "lastMessagePreview": "Hello there",
  "lastMessageType": "conversation",
  "lastMessageFromMe": false,
  "updatedAt": "2026-02-25T18:09:58.000Z",
  "source": "contacts_upsert"
}
```

Notes:

- `displayName` may be best-effort inferred from inbound sender metadata if contact sync did not provide a name.
- `notify` / `verifiedName` are contact-event-derived fields.
- `lastActivityAt` and message preview fields are cached activity metadata (read-only).

### `ConversationMessageRecord`

```json
{
  "accountId": "crm_account_1",
  "chatJid": "123456789@s.whatsapp.net",
  "messageId": "ABCD1234",
  "senderJid": "123456789@s.whatsapp.net",
  "fromMe": false,
  "timestamp": "2026-02-25T18:09:57.000Z",
  "text": "Hello there",
  "messageType": "conversation",
  "source": "messages_upsert"
}
```

Notes:

- Read-only cache of recent messages (used for CRM previews).
- Current implementation stores a bounded recent history per chat (roughly 120 messages max per chat).

## Detailed Endpoint Documentation

### `GET /health`

Public health endpoint (no API key required).

Response:

```json
{
  "ok": true,
  "service": "wapp-contacts-api",
  "time": "2026-02-25T18:00:00.000Z",
  "uptimeSec": 12
}
```

### `GET /accounts`

List known accounts (persisted on disk plus active in-memory sessions).

Headers:

- `x-api-key` required

Response:

```json
{
  "items": [
    {
      "accountId": "crm_account_1",
      "createdAt": "2026-02-25T18:00:00.000Z",
      "connectionState": "idle",
      "contactCount": 0,
      "lastSyncCompletedAt": null
    }
  ]
}
```

### `PUT /accounts/:accountId`

Create or ensure an account and its persisted directories/state.

Headers:

- `x-api-key` required

Behavior:

- Idempotent
- Creates account storage if missing
- Returns current account status

Response:

```json
{
  "account": {
    "accountId": "crm_account_1",
    "connectionState": "idle",
    "isConnected": false
  }
}
```

Common errors:

- `400 INVALID_ACCOUNT_ID`

### `GET /accounts/:accountId/status`

Read current connection/sync status for one account.

Headers:

- `x-api-key` required

Use this endpoint to poll for:

- QR availability (`account.qr`, `account.qrDataUrl`)
- connection readiness (`account.connectionState === "open"`)
- sync progress (`account.sync`)

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`

### `POST /accounts/:accountId/connect`

Start or ensure a WhatsApp socket connection.

Headers:

- `x-api-key` required

Behavior:

- If the account does not exist yet, it is created automatically.
- If already `connecting`, `qr`, or `open`, returns current status (idempotent-ish).
- If not paired/authenticated, status will transition to `qr`.

Recommended flow:

- Call this endpoint once.
- Poll `GET /accounts/:accountId/status` until:
  - `qr` appears, then user scans
  - later `connectionState` becomes `open`

Common errors:

- `400 INVALID_ACCOUNT_ID`

### `POST /accounts/:accountId/disconnect`

Disconnect the current socket without deleting auth state.

Headers:

- `x-api-key` required

Behavior:

- Safe for temporary disconnects
- Future `POST /connect` can reuse existing auth/session state

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`

### `POST /accounts/:accountId/logout`

Log out the WhatsApp session and clear persisted auth state for this account.

Headers:

- `x-api-key` required

Behavior:

- Deletes/clears the account auth state (`DATA_DIR/accounts/<accountId>/auth/`)
- Preserves cached contacts/messages and account metadata
- Next `POST /connect` requires QR pairing again

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`

### `POST /accounts/:accountId/clear_data`

Clear cached CRM/server data for the account without deleting WhatsApp auth state.

Headers:

- `x-api-key` required

Behavior:

- Deletes cached contacts, messages, labels, chat-label associations, and JID mappings from `DATA_DIR/app.sqlite`
- Resets `contactCount` and sync metadata for the account
- Preserves the account auth state (`DATA_DIR/accounts/<accountId>/auth/`)
- Does not disconnect an open WhatsApp socket
- Future `POST /sync` can repopulate cached data from the current authenticated session

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`

### `POST /accounts/:accountId/sync`

Trigger contact cache stabilization and snapshot for a connected account.

Headers:

- `x-api-key` required

What it does (high level):

- Requires the account to be connected
- Requests an app-state resync (`resyncAppState`) in the current Baileys/web-profile flow
- Waits for contact events and a quiet window to stabilize the cached snapshot

Response statuses:

- `200` sync completed during this request
- `202` sync is still running; continue polling status
- `409 NOT_CONNECTED` account is not currently connected

`200` example:

```json
{
  "sync": {
    "syncRunId": "b54f5d8d-2f2a-42e6-a7e9-1e3620f86f7b",
    "status": "completed",
    "startedAt": "2026-02-25T18:10:00.000Z",
    "completedAt": "2026-02-25T18:10:02.400Z",
    "durationMs": 2400,
    "contactsWritten": 187,
    "eventsObserved": 3,
    "error": null
  },
  "account": {
    "accountId": "crm_account_1",
    "contactCount": 187
  }
}
```

`202` handling recommendation:

- Poll `GET /accounts/:accountId/status`
- Watch `account.sync.status`
- Read contacts after `completed` (or earlier if your integration tolerates partial cache updates)

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`
- `409 NOT_CONNECTED`

### `GET /accounts/:accountId/contacts`

Read normalized cached contacts for an account.

Headers:

- `x-api-key` required

Ordering:

- `lastActivityAt` descending (most recent first)
- then by best available name
- then by JID

Query params:

- `q` optional case-insensitive substring search against:
  - `jid`
  - `phoneNumber`
  - `displayName`
  - `notify`
  - `verifiedName`
- `limit` optional, default `50`, max `500`
- `cursor` optional opaque cursor returned by previous page
- `updatedSince` optional ISO timestamp; filters by `updatedAt >= updatedSince`

Response:

```json
{
  "items": [
    {
      "accountId": "crm_account_1",
      "jid": "123456789@s.whatsapp.net",
      "phoneNumber": "123456789",
      "displayName": "Alice",
      "notify": "Alice",
      "verifiedName": null,
      "isBusiness": false,
      "isGroup": false,
      "isMe": false,
      "lastActivityAt": "2026-02-25T18:09:57.000Z",
      "lastMessagePreview": "Hello there",
      "lastMessageType": "conversation",
      "lastMessageFromMe": false,
      "updatedAt": "2026-02-25T18:09:58.000Z",
      "source": "contacts_upsert"
    }
  ],
  "page": {
    "nextCursor": null,
    "limit": 50,
    "total": 1
  }
}
```

Notes:

- `page.total` is the total number of items matching the current filters.
- `page.nextCursor` is `null` when there are no more pages.

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `400 BAD_REQUEST` invalid `limit`, `cursor`, or `updatedSince`
- `404 ACCOUNT_NOT_FOUND`

### `GET /accounts/:accountId/contacts/:jid`

Get one cached contact by JID.

Headers:

- `x-api-key` required

Behavior:

- Accepts canonical PN JID or mapped LID alias
- Resolves to the cached canonical record when possible
- Returns `tags` for chat-level WhatsApp Business labels associated with the contact chat
- Tag data is event-driven (`labels.edit` + `labels.association`) and can be temporarily empty while events are still syncing

Response:

```json
{
  "item": {
    "accountId": "crm_account_1",
    "jid": "123456789@s.whatsapp.net",
    "phoneNumber": "123456789",
    "displayName": "Alice",
    "notify": "Alice",
    "verifiedName": null,
    "isBusiness": false,
    "isGroup": false,
    "isMe": false,
    "lastActivityAt": "2026-02-25T18:09:57.000Z",
    "lastMessagePreview": "Hello there",
    "lastMessageType": "conversation",
    "lastMessageFromMe": false,
    "updatedAt": "2026-02-25T18:09:58.000Z",
    "source": "contacts_upsert"
  },
  "tags": [
    {
      "id": "12",
      "name": "VIP",
      "colorHex": "#25D366",
      "predefinedId": "1"
    }
  ]
}
```

Tag notes:

- `tags` is always present.
- `tags` can be an empty array.
- Only chat-level label associations are returned (`label_jid`).
- Message-level labels (`label_message`) are intentionally not included.
- `colorHex` is returned instead of the numeric WhatsApp label color ID.

URL encoding example:

- `/accounts/crm_account_1/contacts/123456789%40s.whatsapp.net`

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`
- `404 BAD_REQUEST` contact not found

### `GET /accounts/:accountId/contacts/:jid/check`

Verify whether a JID is currently registered on WhatsApp using Baileys `onWhatsApp(jid)`.

Headers:

- `x-api-key` required

Behavior:

- Requires the account to be currently connected (`409 NOT_CONNECTED` otherwise)
- Calls Baileys `onWhatsApp(jid)` live against WhatsApp
- Does not require the contact to exist in the local cache
- Returns the canonical WhatsApp JID when the lookup succeeds

Response:

```json
{
  "exists": true,
  "jid": "123456789@s.whatsapp.net"
}
```

If the JID is not registered, the response is:

```json
{
  "exists": false,
  "jid": null
}
```

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `404 ACCOUNT_NOT_FOUND`
- `409 NOT_CONNECTED`

### `GET /accounts/:accountId/contacts/:jid/avatar`

Fetch a contact or group avatar URL on demand from WhatsApp via Baileys.

Headers:

- `x-api-key` required

Important behavior:

- Requires the account to be currently connected (`409 NOT_CONNECTED` otherwise)
- Accepts canonical PN JID or mapped LID alias
- Resolves aliases to the cached canonical contact before fetching
- Returns a WhatsApp/Baileys-provided URL in JSON (does not proxy image bytes)
- `avatarUrl` can be `null` when no avatar exists or privacy settings block access
- Avatar URLs are not persisted (they may expire)

Query params:

- `quality` optional, default `low`, allowed: `low`, `high`

Response:

```json
{
  "jid": "123456789@s.whatsapp.net",
  "quality": "high",
  "avatarUrl": "https://mmg.whatsapp.net/d/f/AbCdEf...",
  "fetchedAt": "2026-02-26T14:15:00.000Z"
}
```

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `400 BAD_REQUEST` invalid `quality`
- `404 ACCOUNT_NOT_FOUND`
- `404 BAD_REQUEST` contact not found in cache
- `409 NOT_CONNECTED`

### `GET /accounts/:accountId/contacts/:jid/conversation`

Read the cached (read-only) conversation messages for a chat/contact.

Headers:

- `x-api-key` required

Behavior:

- Uses local cache only (does not fetch messages on demand)
- Accepts canonical PN JID or mapped LID alias
- Alias chat buckets may be merged and returned under the canonical `chatJid`
- Returns the most recent `limit` cached messages
- Message order in `items` is ascending by timestamp (oldest to newest within the returned slice)

Query params:

- `limit` optional, default `50`, max `200`

Response:

```json
{
  "chatJid": "123456789@s.whatsapp.net",
  "items": [
    {
      "accountId": "crm_account_1",
      "chatJid": "123456789@s.whatsapp.net",
      "messageId": "ABCD1234",
      "senderJid": "123456789@s.whatsapp.net",
      "fromMe": false,
      "timestamp": "2026-02-25T18:09:57.000Z",
      "text": "Hello there",
      "messageType": "conversation",
      "source": "messages_upsert"
    }
  ],
  "page": {
    "limit": 50,
    "total": 1,
    "hasMore": false
  }
}
```

Notes:

- `page.hasMore = true` means older cached messages exist but were omitted due to `limit`.
- This endpoint can return an empty conversation (`items: []`) if the chat has no cached messages yet.
- This endpoint reads cache and does not require an active connection (unlike `/avatar`).

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `400 BAD_REQUEST` invalid `limit`
- `404 ACCOUNT_NOT_FOUND`

### `POST /accounts/:accountId/contacts/:jid/messages`

Send a text message to the JID provided in the request path,
using stored contact data if available.

Headers:

- `x-api-key` required

Behavior:

- Requires the account to be currently connected (`409 NOT_CONNECTED` otherwise)
- Accepts canonical PN JID or mapped LID alias in the path
- Canonicalizes recoverable aliases before sending
- Supports text messages only in this MVP
- If the message is accepted, the response body contains the normalized cached message record

Request body:

```json
{
  "text": "hola"
}
```

Response (`201 Created`):

```json
{
  "message": {
    "accountId": "crm_account_1",
    "chatJid": "123456789@s.whatsapp.net",
    "messageId": "BAE5123456789",
    "senderJid": null,
    "fromMe": true,
    "timestamp": "2026-03-31T12:00:00.000Z",
    "text": "hola",
    "messageType": "conversation",
    "source": "api_send"
  }
}
```

`curl` example:

```bash
curl -sS -X POST "$BASE_URL/accounts/$ACCOUNT_ID/contacts/123456789%40s.whatsapp.net/messages" \
  -H "x-api-key: $API_KEY" \
  -H "content-type: application/json" \
  -d '{"text":"hola"}'
```

Common errors:

- `400 INVALID_ACCOUNT_ID`
- `400 BAD_REQUEST` invalid JSON body or empty `text`
- `404 ACCOUNT_NOT_FOUND`
- `409 NOT_CONNECTED`

## Integration Checklist (Production CRM)

- Store `accountId` per WhatsApp connection in your CRM.
- Persist the API base URL and API key securely.
- Implement polling for `status` during pairing/login and sync.
- Treat `cursor` as opaque for contacts pagination.
- URL-encode JIDs in path params.
- Handle `409 NOT_CONNECTED` by reconnecting and retrying after `open`.
- Expect partial/empty caches before the first successful sync completes.
- Avoid caching avatar URLs long-term (they may expire).

## Minimal JavaScript Client Example

```js
const baseUrl = "http://localhost:3333";
const apiKey = "changeme";

async function api(path, options = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      "x-api-key": apiKey,
      ...(options.headers || {})
    }
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(`${res.status} ${body?.error?.code || "ERROR"}: ${body?.error?.message || "Request failed"}`);
  }
  return body;
}

async function waitForOpen(accountId) {
  for (;;) {
    const {account} = await api(`/accounts/${encodeURIComponent(accountId)}/status`);
    if (account.connectionState === "open") return account;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

async function bootstrapContacts(accountId) {
  await api(`/accounts/${encodeURIComponent(accountId)}`, {method: "PUT"});
  await api(`/accounts/${encodeURIComponent(accountId)}/connect`, {method: "POST"});
  await waitForOpen(accountId);

  const sync = await api(`/accounts/${encodeURIComponent(accountId)}/sync`, {method: "POST"});
  if (sync?.sync?.status === "running") {
    for (;;) {
      const {account} = await api(`/accounts/${encodeURIComponent(accountId)}/status`);
      if (account.sync.status === "completed") break;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  return api(`/accounts/${encodeURIComponent(accountId)}/contacts?limit=50`);
}
```

## Troubleshooting

### `401 UNAUTHORIZED`

- Ensure `x-api-key` matches the server `API_KEY`.
- Confirm you are calling the correct server/port.

### `404 ACCOUNT_NOT_FOUND`

- Call `PUT /accounts/:accountId` first (or `POST /connect`, which can create the account).

### `409 NOT_CONNECTED`

- Call `POST /accounts/:accountId/connect`
- Poll `GET /accounts/:accountId/status` until `connectionState = open`
- Retry the failed operation (`/sync` or `/avatar`)

### QR never appears

- Poll `GET /accounts/:accountId/status` after `POST /connect`; the QR is only available when `connectionState = qr`.
- If status moves to `error` before `qr`, check server logs for Baileys disconnect details such as `statusCode: 428`.
- After `POST /logout`, the next `POST /connect` starts a fresh pairing attempt with a fresh reconnect budget.
- If the QR is scanned but pairing hangs on a WhatsApp passkey prompt, keep the server on the QR-friendly Chrome browser profile; the optional Baileys Desktop profile can currently trigger 428 disconnects.

### Contacts list is empty after login

- Call `POST /accounts/:accountId/sync`
- If `202`, poll status until `account.sync.status = completed`
- Then call `GET /accounts/:accountId/contacts`
