# API Reference (CRM Integration)

Base URL examples:

- `http://localhost:3000`
- `https://your-host.example.com`

## Authentication

All endpoints except `GET /health` require:

```http
x-api-key: <API_KEY>
```

## Error Format

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Human readable message",
    "details": {}
  }
}
```

## Endpoints

### `GET /health`

Public health endpoint.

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

List known accounts (disk + active in-memory sessions).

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

Create or ensure account directories and persisted state.

Rules:

- `accountId` must match `^[a-zA-Z0-9_-]{1,64}$`
- Idempotent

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

### `GET /accounts/:accountId/status`

Get current status for an account.

Important fields:

- `connectionState`: `idle | connecting | qr | open | close | logged_out | error`
- `qr`: raw QR string (ephemeral, optional)
- `qrDataUrl`: QR image data URL for web clients
- `sync`: current sync run metadata and status

### `POST /accounts/:accountId/connect`

Start or ensure a Baileys socket connection.

Behavior:

- If not paired, status will transition to `qr`
- Poll status until `open`

### `POST /accounts/:accountId/disconnect`

Disconnect current socket without deleting auth state.

### `POST /accounts/:accountId/logout`

Log out session and clear `auth/` for that account.

Notes:

- Cached contacts are preserved
- Reconnect will require QR pairing again

### `POST /accounts/:accountId/sync`

Trigger contact cache stabilization and snapshot.

Notes:

- In the current Baileys v7/web-profile setup, this endpoint also requests an app-state resync (`resyncAppState`) before waiting for contact events.
- This is what populates contacts after a successful QR login when no contact/history events were emitted automatically on connect.

Responses:

- `200` sync completed during request window
- `202` sync still running (poll status)
- `409` account not connected

Example `200`:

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

### `GET /accounts/:accountId/contacts`

Read normalized cached contacts.

Notes:

- Results are ordered by latest observed chat activity first (`lastActivityAt` descending), then by name.
- The server attempts to normalize recoverable LID contacts/chats to PN JIDs (`@s.whatsapp.net`) using message key `*Alt` fields and cached mappings.
- Unresolved contacts may still appear as LIDs when no reliable mapping is available yet.
- `displayName` may be best-effort inferred from inbound sender metadata (for example `pushName`) when contact sync did not provide a name.
- `notify` and `verifiedName` remain contact-event-derived fields; the response schema is unchanged.

Query params:

- `q` (optional search against name/phone/jid)
- `limit` (default `50`, max `500`)
- `cursor` (opaque pagination cursor)
- `updatedSince` (ISO timestamp, optional)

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

### `GET /accounts/:accountId/contacts/:jid`

Get one cached contact by JID.

The server accepts the canonical PN JID or a mapped LID alias and resolves to the cached canonical record when possible.

Use URL encoding for special characters, e.g.:

`/accounts/crm_account_1/contacts/123456789%40s.whatsapp.net`

### `GET /accounts/:accountId/contacts/:jid/conversation`

Read the latest cached conversation messages for a contact/chat (read-only).

Notes:

- Returns the latest messages in chronological order (oldest to newest within the returned page).
- This endpoint reads the local cache only; it does not fetch messages on demand from WhatsApp.
- The cache is populated from history sync and incoming `messages.upsert` events while the account is connected.
- The server accepts the canonical PN JID or a mapped LID alias and reads across known aliases in the local cache.

Query params:

- `limit` (optional, default `50`, max `200`)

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
      "source": "history_sync"
    }
  ],
  "page": {
    "limit": 50,
    "total": 1,
    "hasMore": false
  }
}
```

## Recommended CRM Polling Flow

1. `PUT /accounts/:accountId`
2. `POST /accounts/:accountId/connect`
3. Poll `GET /accounts/:accountId/status` every 2s
4. When `connectionState === "qr"`, display `qrDataUrl` and ask operator to scan
5. Continue polling until `connectionState === "open"`
6. `POST /accounts/:accountId/sync`
7. If sync returns `202`, poll status until `sync.status === "completed"`
8. Read contacts with `GET /accounts/:accountId/contacts`

## Example Client

The repository includes a demo client at `/web-client/`. When the API server is running, open:

- `/web-client/`

It supports:

- account creation
- connect/QR pairing
- status polling
- sync triggering
- contact browsing/search (ordered by latest activity)
- click a contact to view latest cached conversation (read-only)

Troubleshooting:

- `/web-client/` should be public (no API key required).
- If your browser shows `{"error":"unauthorized"}`, verify you are hitting this server by checking `GET /health` returns `service: "wapp-contacts-api"`.
- For Railway deployments, `/health` is the expected healthcheck endpoint and a persistent volume is required to retain WhatsApp auth/session/contact/message cache data across redeploys.
