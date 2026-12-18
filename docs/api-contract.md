# Octop API Contract — Mobile Client

Pinned server version: **Octop 1.0.3b4** (upstream `TencentCloud/Octop`, `develop` branch). Source citations are repo-relative paths in the server checkout. The live OpenAPI schema (`GET /api/openapi.json`, requires `enable_api_docs: true`) is regenerable ground truth; this document is the mobile-client scope of it.

## Conventions

- Base URL: user-configured at runtime (self-hosted instance). All paths below are relative to it.
- All bodies are JSON unless noted (multipart for uploads).
- **Error envelope** (every error, server `src/octop/infra/errors.py`):
  ```json
  { "error": { "code": "AUTH_FAILED", "message": "...", "details": {} } }
  ```
- Auth: `Authorization: Bearer <JWT>` (or `?access_token=` for HTTP; `?token=` for WebSockets). JWT claims: `sub`, `uname`, `role`, `purpose`, `mfa_version`, `password_version`; default TTL 24h.
- **Sliding renewal**: when remaining token life < 2/3 TTL, any authenticated response carries a fresh token in response header `X-Octop-Access-Token`. No refresh endpoint — the client replaces its stored token. Password change or MFA enrollment invalidates old tokens.

## Auth (`src/octop/api/routers/auth.py`)

| Method | Path                        | Notes                                                                                                                                                                                                                                                               |
| ------ | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/api/auth/login`           | `{username, password, captcha_token?}` → `{access_token, token_type:"Bearer", expires_in, user:{id, username, role, display_name, locale, permissions}}`. With MFA enrolled → `{mfa_required:true, mfa_token, methods, user_hint, locale}` (challenge token 300 s). |
| POST   | `/api/auth/mfa/verify`      | `{mfa_token, ...factor}` → same access-token payload.                                                                                                                                                                                                               |
| GET    | `/api/auth/me`              | `{id, username, role, display_name, locale, permissions, has_password, avatar_icon, avatar_url, ...}`                                                                                                                                                               |
| PATCH  | `/api/auth/me`              | `{display_name?, locale?, avatar_icon?}`                                                                                                                                                                                                                            |
| POST   | `/api/auth/logout`          | 204 (audit only; stateless JWT).                                                                                                                                                                                                                                    |
| GET    | `/api/auth/captcha`         | `{provider, site_key?}` — check before login; include `captcha_token` if configured.                                                                                                                                                                                |
| POST   | `/api/auth/change-password` | `{old_password, new_password}` → 204 + `X-Octop-Access-Token`.                                                                                                                                                                                                      |

Setup flow (`/api/setup/*`) exists for first-run bootstrap; the mobile app targets already-initialized instances and surfaces `SETUP_REQUIRED` (409 / 503 `{"setup_required":true}`) as "open the web console first". `/api/health` stays open while no user exists, so setup only shows up at login. A 503 without that body (a proxy outage) is not setup.

Session restore: on launch the app checks a stored token with `GET /api/auth/me`. Only 401 (`AUTH_FAILED` / `TOKEN_EXPIRED`) or 403 `USER_DISABLED` (also returned when the account no longer exists) ends the session; network errors, timeouts and 5xx keep it, using the profile cached from the last successful `/me` or login, and the check is retried in the background.

## Agents (`src/octop/api/routers/agents.py`)

| Method           | Path                                         | Notes                                                                                                                                                                                                                                |
| ---------------- | -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| GET              | `/api/agents?scope=mine\|all`                | Items: `{id, agent_id, name, description, persona_mbti, default_model, state, icon_name, icon_url, color, welcome_message, is_shared, owner_username, kind:"expert"\|"team", member_ids, unread_count, ...}`. `mine` = own + shared. |
| POST             | `/api/agents`                                | Create (201).                                                                                                                                                                                                                        |
| GET/PATCH/DELETE | `/api/agents/{id}`                           | Owner-or-admin; 404 `AGENT_NOT_FOUND`, 403 `FORBIDDEN`.                                                                                                                                                                              |
| POST             | `/api/agents/{id}/start` / `stop` / `reload` | 204.                                                                                                                                                                                                                                 |
| GET              | `/api/agents/{id}/status`                    | `{state, last_error, channels[], cron_jobs[], memory_maintenance}`.                                                                                                                                                                  |
| POST             | `/api/agents/{id}/read`                      | 204, clears unread.                                                                                                                                                                                                                  |
| GET/PUT          | `/api/agents/{id}/tool-settings`             | Tool toggles.                                                                                                                                                                                                                        |


## Teams (`src/octop/api/routers/teams.py`) — new in 1.0.x

`GET/POST /api/teams`, `GET/PATCH/DELETE /api/teams/{team_id}`. A team chats through the same `/api/agents/{team_id}/chat/ws`; member messages carry `agent_id`, wrap-up carries `team_wrapup`.


## Bridge links (`src/octop/api/routers/bridge.py`)

The app's roster = local `GET /api/agents?scope=mine` first, then the experts of each `connected` link in connection order, deduplicated by `agent_id` (first wins). The local list failing still fails the roster; a bridge failure never does. Each link's agent list gets a short client-side timeout (6 s, `BRIDGE_AGENTS_TIMEOUT_MS`) — the server waits much longer for a slow peer — and a link that misses it is skipped like a failed one.
## Experts & hub (`src/octop/api/routers/experts.py`)

- `GET /api/experts` (bundled), `GET /api/experts/{expert_id}`.
- `GET /api/experts/hub?q&scene` → `{items, scenes}` (octop.cloud market); `POST /api/experts/hub/{slug}/install` (201).
- `POST /api/agents/from-expert/{expert_id}` — empty `name` + `agent_id` = idempotent "ensure ready".
- Published (private) experts: `GET /api/experts/published…`, `POST /api/agents/{agent_id}/publish-expert`.

## Threads & history (`src/octop/api/routers/chat/history.py`)

| Method | Path                                                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ------ | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/agents/{agent_id}/threads?limit=50`                 | Item: `{thread_id, title, last_active, created_at, pinned, unread_count, turn_active, conversation_mode, model_ref, is_active, has_messages, ...}`. `is_active` is the thread bound to this user's dashboard session. Order: pinned, then recency. `last_active` / `created_at` are integer epoch seconds; `last_active` is `0` until the first turn.                                                                                                                                                                                             |
| PATCH  | `/api/agents/{agent_id}/session`                          | `{thread_id}` → `{session_key, thread_id}`. Rebinds the dashboard session so the next open resumes this thread.                                                                                                                                                                                                                                                                                                                                |
| POST   | `/api/agents/{agent_id}/threads`                          | 201 `{thread_id, session_key}`.                                                                                                                                                                                                                                                                                                                                                                                                                |
| GET    | `…/threads/{thread_id}/history?limit=25&offset=0&cursor=` | limit clamp 1..200. → `{thread_id, messages[], has_more, next_cursor, turn_active, hitl_pending}`; `hitl_pending` is the open pause `{pending_id, action_requests, review_configs}` or `null`. Message: `{id?, role:"user"\|"assistant"\|"tool", content:[blocks], created_at?, timestamp?, status?:"error", error_code?}` (`timestamp`: epoch ms, absent when unknown); blocks: `{type:"text",text}` \| `{type:"thinking",thinking}` \| `{type:"tool_use",name,id,input}` \| `{type:"tool_result",id,name,output,artifact?,error_code?}`. |
| PATCH  | `…/threads/{thread_id}`                                   | `{title?, pinned?, model_ref?, reasoning_mode?, conversation_mode?, hitl_policy?}` → the updated thread; a stored `title` is whitespace-collapsed and clipped to 40 characters ending in `…`.                                                                                                                                                                                                                                                                                                                                                            |
| DELETE | `…/threads/{thread_id}`                                   | 204; **409 `THREAD_TURN_ACTIVE`** while streaming.                                                                                                                                                                                                                                                                                                                                                                                             |
| POST   | `…/threads/{thread_id}/read` / `cancel`                   | read → 204; cancel → `{thread_id, cancelled:true}` (HTTP stop).                                                                                                                                                                                                                                                                                                                                                                                |
| POST   | `…/threads/{thread_id}/fork`                              | 201, `{message_id?}`.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| GET    | `…/threads/{thread_id}/history/export`                    | JSON attachment `octop-history-v2`.                                                                                                                                                                                                                                                                                                                                                                                                            |

### Reopening a thread

The history page also carries `history_loading`, `history_status`, `history_retry_after_ms`, `limit` and `offset`, plus thread settings (`conversation_mode`, `session_mode`, `hitl_policy`, artifacts) the app does not read yet.

- `history_loading: true` — the server is still projecting the thread's history (legacy threads are backfilled off-request). `messages` is empty and `has_more` false; ask again after `history_retry_after_ms` (1500 today). The app polls with the hint clamped to 0.5–5 s, at most 20 times (~30 s), then shows the load as failed with Retry — never as an empty conversation.
- `hitl_pending` — `null`, or the open pause of a paused turn: `{pending_id, action_requests[], review_configs[]}`, the same shape as `hitl_required.request`. The app restores the approval / question card from it and answers through `POST …/chat/hitl/resume` with that `pending_id`. Older servers sent a bare boolean; without a `pending_id` there is nothing to answer, so the app shows no card.
- `turn_active: true` — a turn is still streaming server-side. The app shows the thread as replying (composer locked, Stop available) from the first frame, then subscribes over the chat WebSocket; the `turn_status` reply confirms or clears it. The server stores a turn's rows only when it finishes, so the running turn's prompt is not in `messages` yet: its live frames stream into a new, empty answer below the stored history, and once it ends (`turn.ended`, `done`, `error`, or an inactive `turn_status`) the app reads the newest page again to show the stored prompt and answer.

### Paging older history

- Pages run newest-first over the thread's stored rows: `offset` skips that many of the newest rows, `limit` (default 25, clamp 1..200, echoed back) takes the next ones, and each page is returned oldest-first. `has_more` says older rows remain. `cursor` is accepted but ignored and `next_cursor` is always `null` — page by `offset` only.
- Every stored row counts toward `limit`, including tool calls/results and rows the server drops from the response, so a page can hold far fewer than `limit` messages. The next page starts at `offset + limit`, never `offset + messages.length`.
- Turns written after the first read shift the offsets, so an older page can overlap rows already held. The app keys rows by message `id` (role + `created_at` + content when absent), drops the overlap, and rebuilds the transcript from all rows read so an exchange cut by a page edge comes out whole. It reads 50 rows per page and loads the next one when the user scrolls to the top or taps "Show earlier".

## Chat WebSocket (`src/octop/api/routers/chat/ws.py`)

`WS /api/agents/{agent_id}/chat/ws?token=<JWT>`. Close codes: `4001` bad token, `4003` forbidden, `4404` agent not found, `1011` gateway not ready.

The server sends `4001` / `4003` / `4404` **before** accepting the socket, and a close before accept usually arrives as a codeless `1006`. After a refused handshake the app asks over HTTP why: `GET /api/agents/{agent_id}` for the chat socket (same token and access checks as the handshake; bridge experts `bridge:…` use `GET /api/auth/me`) and `GET /api/auth/me` for the session socket. `401` signs out as for `4001`; `403` / `404` on the agent closes as for `4003` / `4404`; anything else keeps the normal retry. Close codes still win when a server does deliver them.

Client → server (a bare non-JSON string is treated as `user_turn`):

- `{"type":"user_turn", "text"|"messages", "thread_id?", "model"?, "reasoning_mode"?:"auto"|"enabled"|"disabled", "reasoning_effort"?, "conversation_mode"?:"ask"|"plan"|"craft", "knowledge_base_ids"?, "mcp_servers"?, "skills"?, "delivery"?:"auto"|"steer"|"follow_up", "client_pending_id"?, "expected_turn_id"?}` — **attachments must be embedded in `messages[].content`**, not a top-level `attachments` field (Pydantic `ChatTurnBody` drops the latter). Image/file blocks: `{type:"image"|"file", workspace_path, filename?, media_type?, source?, preview_url?}` referencing prior uploads. History replays them as `inbound_attachments: [{filename, media_type, kind, workspace_path}]` on the user message.
- `{"type":"ping"}` → `{"type":"pong"}` (application-level heartbeat; server sends none).
- `{"type":"subscribe","thread_id"}` — (re)attach this connection; replies with `turn_status` (`active` tells whether a turn is streaming), optional steer snapshot, team catch-up.
- `{"type":"cancel","thread_id"}` — disconnect does NOT cancel; this does.
- `{"type":"steer_remove","thread_id","turn_id","client_pending_id","pending_id"}`.

Server → client (broadcast frames carry `thread_id`):

- Lifecycle: `turn.started {turn_id, seq, phase}`, `turn.resumed`, `turn.ended {turn_id, failed, hitl_paused?}`.
- `user {content, message_id?, author, attachments?}` (echo).
- Streaming: `token {content}` (text delta), `reasoning {content}` (thinking delta), `tool_call_chunk {id?, name, args, index, display_name}` (`args` is a partial-JSON string delta; `id` arrives on the first chunk of a call), `tool_result {node, messages:[{type:"tool", content, name, tool_call_id, status, artifact?}]}` (the harness chunk forwarded as is — `content` is a string or a list of content blocks, and one frame can carry several results when parallel calls finish together; the app also accepts a flat `{name, id, output}` form), `state_update {node}`.
- `hitl_required {request:{pending_id, action_requests?, review_configs?, …}}` — turn pauses; resume via SSE below. Action requests include tool confirmation and `ask_user_question` (questions with options); review configs specify `allowed_decisions` (`approve`, `reject`, `respond`, `edit`).
- `done {duration_ms?, conversation_mode?, pending_plan_path?, hitl_paused?, team_member_continuing?}` — errors are always followed by `done`.
- `error {message, error_code?}`, `thread_title {title}`, `attachment {kind, url?, preview_url?, path?, mime_type?, filename?, data?}` (see Files the assistant sends).
- Steering: `steer.ack/queued/drained/discarded/removed/queue_snapshot` (mid-turn steering, 1.0.2b8+).

**Busy-thread rules**: `delivery:"auto"` while busy steers into the running turn (`client_pending_id` required; `expected_turn_id` when the client knows the live turn, otherwise the server binds it; a wrong `expected_turn_id` → `steer.rejected`). `follow_up` while busy is rejected. New steers are rejected while an HITL card is pending. The server counts a turn as busy until `turn.ended` — `done` arrives before the turn is released. Withdraw a steer the model has not consumed with `steer_remove`.

The app follows the web console. Send while a reply or an approval is open parks the draft on the device. Parked drafts go out as ordinary new turns, one at a time, only after `turn.ended` (or an inactive `turn_status`) and an open socket. Each parked draft can instead be steered into the running turn, edited back into the composer, or discarded. A committed steer can be withdrawn until it is drained. Retry and Regenerate use the same queue. After a failed send the queue waits for the socket to reopen. When a stop times out, the app releases the reply locally but the queue keeps waiting and re-sends `subscribe` for `turn_status`. The queue belongs to the open thread and is not persisted.

### Files the assistant sends

Only delivery tools push files (`send_file`, `send_file_to_user`, `generate_image`, `generate_video`, `generate_3d`, `desktop_screenshot`, `mobile_screenshot` — `MEDIA_PUSH_TOOL_BASES` in `infra/gateway/media/tool_media.py`). The web console shows pictures in a preview group, video inline, and other files as a download card (`ToolMediaStrip` / `MessageFileCard`). The app shows pictures inline (tap for a full-screen viewer) and everything else, including video and audio, as a card that downloads with the session token and opens in the system viewer.

- **Live**: an `attachment` frame next to the delivery tool's `tool_result`. Workspace shape: `{kind:"image"|"video"|"audio"|"file", url, preview_url, path?, filename?, mime_type?}`. `url` is server-relative and JWT-protected: `/api/agents/{id}/media/preview?source=…` for pictures, video and audio, `/api/agents/{id}/workspace/download?path=…` for other files. A `kind:"file"` frame is downloaded through `workspace/download?path=<path>` whenever `path` is present, because the preview endpoint serves images and video only. Inline shape when the file could not be copied into the workspace: `{kind, mime_type, data(base64), filename?}`.
- **History**: the same files come back as content blocks `{type, workspace_path, filename?, media_type?}` on the tool row and on assistant rows that stored outbound attachments. The app hangs them under the answer of that exchange. In team rooms the row's `agent_id` names the workspace. Pictures, video and audio load through `media/preview`; other files through `workspace/download`. SVG is offered as a file, not drawn inline.

## HITL resume — SSE (`src/octop/api/routers/chat/routes.py`, `sse.py`)

`POST /api/agents/{agent_id}/chat/hitl/resume` with `{thread_id, decisions[], pending_id?}`; decision = `{"type":"approve"}` | `{"type":"reject","message"?}` | `{"type":"edit","edited_action":{…}}` | `{"type":"respond","message"}`. Response is `text/event-stream`, single event name `chunk`, data = same JSON frames as WS, ending in `done` (or `done {hitl_paused:true}` when another card appears). Legacy `chat/stream` SSE endpoint is gone.

**Stream lifetime**: the server marks the pause resolved before it starts streaming, and a client that disconnects mid-stream does not stop the turn — it finishes and lands in thread history. A second resume for the same `pending_id` therefore gets a single `chunk` `{type:"error", message}` (localized `hitl.expired` text, no error code) instead of an HTTP error. There are no keep-alive comments: one long tool call can leave the stream silent for minutes. The app reads the body incrementally (`expo/fetch` via `src/platform/streaming-fetch.ts`), abandons it only after `HITL_IDLE_TIMEOUT_MS` without a byte, and after an accepted stream breaks off (or ends with `error`) reloads history instead of offering the card again. HTTP errors before the stream (e.g. `400` on a decision-count mismatch) leave the pause pending.

**Decision count**: the server checks `len(decisions) == len(action_requests)` — a resume must carry exactly one decision per action request of the pause. A pause with a single action request (the common case) therefore takes a single decision.

**Question answers**: `ask_user_question` carries 1–4 questions in `action_requests[].args.questions` (`question`, optional `header`, optional `options[{label, description}]`, `multi_select`). `review_configs` for that action allows `respond`; ordinary tools allow `approve` / `reject` (the server also accepts `edit`). A `respond` decision carries the answer in `message` (max 8000 characters) — one answer per question, several answers joined as `Answered: a; b`.

## Uploads & text assist

- `POST /api/agents/{agent_id}/upload` (multipart `file`) → `{workspace_path, url, access_url?, filename, media_type, path?}` — files land in the agent workspace `inbound/`; the WS turn references them by `workspace_path`. `url` / `access_url` is a JWT-protected relative preview path (`/api/agents/{id}/media/preview?source=…&mime_type=…`).
- `POST /api/text/assist` `{kind, text?, context?, locale?}` → `{text}`.
- `GET /api/agents/{agent_id}/chat/welcome` → `{welcome_message:{zh,en}, quick_prompts, task_examples}`. `quick_prompts` is a list of rich items `{title:{zh,en}, description?:{zh,en}, prompt:{zh,en}, color?, icon_name?}` — `title` labels the suggestion, `prompt` is the message body (often a template ending in `…:\n\n`); legacy plain-string / `{zh:[],en:[]}` shapes are still accepted by the client. `task_examples` is `{zh:[],en:[]}` of natural-language routine suggestions. `color` is a light-mode pastel the app ignores (token-only surfaces). The implicit `main` agent has **no** welcome endpoint (404) — clients fall back to their own suggestions.

## Notifications WebSocket (`src/octop/api/routers/chat/notify_ws.py`)

`WS /api/notifications/ws?token=<JWT>` — the **session socket**: user-scoped, one per app while signed in. Pushes `dashboard_push {agent_id, thread_id, text, agent_name}` (cron reminders, proactive care, and — on the `feat/device-tools` branch — a preview of a reply that finished with nobody subscribed to the thread). Inbound `ping` → `pong`. Since `feat/device-tools` it also carries device presence (below), so the app holds one background connection instead of one per concern. Same close codes as chat WS.

## Device presence — multiplexed on the session socket — `feat/device-tools` branch

Not in upstream 1.0.3b4 yet; served by the `feat/device-tools` branch (hub: `src/octop/infra/devices/hub.py`, expert bridge: `src/octop/infra/agents/acp/device_mcp.py` + `src/octop/infra/devices/langchain.py`). The phone is a capability node: it advertises consented device tools; any of the user's sessions can delegate calls to it. Frames ride `WS /api/notifications/ws` (there is no separate device endpoint).

- Client → server:
  - `device_tools.register {tools: [{name, description, input_schema, requires_confirmation}]}` — replaces this connection's advertised set; sent whenever the socket opens and whenever consent changes. Names are dotted (`calendar.list_events`, `sms.send`, …); schemas are JSON Schema objects. A payload whose `tools` is not a list is ignored (it never clears the advertised set).
  - `device_tool_result {call_id, output? , error?}` — answer to a routed call; `error` set means failure/cancel.
- Server → client: `device_tool_call {call_id, name, input, thread_id?}` — `thread_id` is the owning conversation so the client can render the inline approval card in that thread. Calls with `requires_confirmation: true` park on the phone until the user approves/denies; the server waits up to 300 s (`CALL_TIMEOUT_SECONDS`) and then returns a timeout error to the expert. A client that never registered tools (plain dashboard) closes without touching any agent.
- Expert side: managed ACP turns get a loopback MCP server `octop-device` (`/api/internal/mcp/device?token=<scope>`, scoped per user/agent/thread) whose `tools/list` is the live advertised set; native harness experts get the same tools injected in-process as `device_<name with dots → underscores>` (LLM-safe names). Disconnect/unregister refreshes both paths.
- Consent and OS permissions are enforced on the phone only; the server never sees device data except as tool results. The branch's default security policy sets `pii.mask_phones=false` so the numbers users type or receive reach the model intact (API keys and resident IDs stay masked); this needs `octop-harness` ≥ 1.0.12 — older builds ignore the flag and keep masking mobile numbers.

## Knowledge bases (`src/octop/api/routers/knowledge_bases.py`)

- `GET /api/knowledge-bases` → visible KBs (`{knowledge_base_id, name, description, shared, owner_user_id, owner_username, doc_count, …visibility fields}`); `GET /{kb_id}` → one visible base (same shape). The app falls back to the list when `GET /{kb_id}` is missing.
- `GET /{kb_id}/documents?prefix=` → immediate children of that relative path (empty/`omit` = roots). Each row includes `{id, document_id, path, filename, is_dir, byte_size, status, error_message, chunk_count, …}` (`is_dir: true` for folders). `GET /{kb_id}/documents/{doc_id}/preview` → `{id, filename, text}` (extracted text for files only; the server parses — and may OCR — the file during the request and truncates `text` at 200,000 characters, so the app gives this call a 120 s timeout instead of the default 15 s), `GET …/chunks`, `GET …/file?disposition=`, `GET/PUT …/content`.
- Document `status`: `pending` (queued) → `processing` → `ready` | `failed` (`error_message` holds the indexer's text, server wording). Indexing is asynchronous after every upload, text create, content update and reindex; the client polls the listing until no file is `pending`/`processing` (the dashboard polls every 2.5 s). A missing or unknown `status` is shown as nothing.
- Base mutations: `POST /api/knowledge-bases` (201, `{name ≤200, description ≤2000, shared}`; needs the knowledge feature configured, else `KNOWLEDGE_PREREQUISITES_FAILED` / `KNOWLEDGE_FEATURE_DISABLED`), `PATCH /{kb_id}` (`{name?, description?, …}`), `DELETE /{kb_id}` (204, removes every document).
- Document mutations: `POST /{kb_id}/documents` (201, multipart: file field `upload`, optional form field `path` = relative path including the file name — it sets the folder and the document name; the server checks the type by extension and the size against `max_upload_bytes`, answering `KNOWLEDGE_UNSUPPORTED_TYPE` / `KNOWLEDGE_DOC_TOO_LARGE`), `POST …/documents/text` (201, `{name ≤200, format: "md"|"txt", content, path?}` — `path` is the parent folder; the server adds the extension), `POST …/{doc_id}/rename` (`{new_name ≤255}`, full basename, no `/`), `DELETE …/{doc_id}` (204; a folder takes its subtree), `POST …/{doc_id}/reindex` (status back to `pending`).
- `GET /api/knowledge-bases/capability` → `{feature_enabled, usable, limits: {max_bases_per_owner, max_docs_per_kb, max_document_bytes}, …}`; the app reads `limits.max_document_bytes` to fail oversize picks before uploading and treats a failed call as "no known cap".
- Permissions: every mutation requires the `knowledge_bases` module permission (admins hold all) **and** ownership of the base (`owner_user_id == user.id`) or the admin role; shared bases are read-only to everyone else (`KNOWLEDGE_FORBIDDEN`). The app hides write actions instead of letting them fail.
- No HTTP semantic search — retrieval happens via the agent's `search_knowledge` tool during a turn.
- Citations: `search_knowledge` output (live `tool_result` content and history `tool_result.output`) ends with `<!--octop-kb-citations:[{kb_id, kb_name, doc_id, filename, path}]-->`, one row per document whose passages were returned (`src/octop/infra/knowledge/citations.py`). It names documents only — no passage offsets or pages. The app shows the rows as chips under the answer that follows, opens `…/documents/{doc_id}/preview` on tap, and hides the marker wherever text is shown (the model sees the raw output and can echo it). Older servers send no marker, so no chips appear.

## Cron & proactive care (`cron.py`, `proactive_care.py`)

- `GET/POST /api/agents/{agent_id}/cron` (POST 201: `{name?, trigger:"cron:0 9 * * *"|"interval:3600"|"date:…"|"agently:…", prompt, enabled, task_type?:"text"|"agent", ...}`); `task_type` defaults to `text` (the prompt is posted verbatim as a reminder, no model call) — instruction-style routines must send `agent` to run a real assistant turn. `GET/PATCH/DELETE …/cron/{cron_id}` (PATCH is partial — send only changed fields: `enabled` toggles; `name`, `prompt`, `trigger`, `task_type` edit; blank `name` falls back to the prompt prefix; `prompt` ≤ 2000 chars, `name` ≤ 80; `task_type:"script"` jobs carry code or a workspace path in `prompt` and the app never edits that; returns the updated job), `POST …/run-now` (204; the run starts asynchronously); `GET …/cron/{cron_id}/runs?page=&page_size=` (newer servers only — older ones answer 404, and the app hides run history) → `{items:[{run_id, cron_id, thread_id, status:"queued"|"running"|"waiting_approval"|"succeeded"|"failed"|"cancelled"|"timed_out", started_at, finished_at, summary, error, pending_id, created_at, live?}], total, page, page_size}`, newest first, `page` 1-based, `page_size` ≤ 100, times in epoch seconds; an in-progress row carries the conversation's live phase, and a non-empty `thread_id` opens the run's conversation; `GET /api/cron/settings` → `{timezone}`; `GET …/cron/examples`. Job rows: `{id, name, trigger, prompt, session_key, model, fresh_thread, enabled, task_type, mcp_servers, allow_all, script_*, last_run_at, last_status}` plus `agent_id` and `last_error` on list / get. `last_run_at` is epoch seconds; `last_status` is `ok` / `error` / `missed` (a one-shot that never ran). There is **no next-run field** — the app shows the schedule in words instead (cron and naive `date:` times are wall-clock in the `/api/cron/settings` timezone) and does not guess the next run.
- `GET/PUT /api/agents/{agent_id}/proactive-care` → `{enabled, active_hours_start, active_hours_end, min_interval_hours, max_interval_hours}`. Owner-or-admin (403 otherwise); GET returns the defaults (`true`, `09:00`–`22:00`, 5–24 h) for an expert never configured. PUT takes the full object: times are `HH:MM` and must differ (an end before the start crosses midnight), `1 <= min_interval_hours <= max_interval_hours` (whole hours; 422 otherwise). The window is evaluated in the owner's preference timezone (the server default otherwise). The app hides its section on 403 / 404 / 405 (not owner, unknown or bridge expert, older server).

## Token usage (`src/octop/api/routers/usage.py`)

Derived from upstream `develop` on 2026-11-12, after the 1.0.3b4 pin; a server without the usage ledger answers 404, which the client reports as "not supported".

- `GET /api/usage/summary?window=&granularity=&agent_id=` → the caller's own roll-up. `agent_id` narrows to one visible expert (`AGENT_NOT_FOUND` otherwise). An invalid `window` is a 400.
- `window`: `today` | `yesterday` | `last_7d` | `last_30d` (default) | `all` | `day:YYYY-MM-DD` | `month:YYYY-MM` | `range:YYYY-MM-DD:YYYY-MM-DD`. `today`/`yesterday` start at midnight in the server's default timezone; `last_7d`/`last_30d` are rolling (now − N×24 h), so they touch N+1 calendar days.
- `granularity`: `total` (no buckets) | `by_day` (default) | `by_agent` | `by_model` | `by_user`.
- Response: `{window, granularity, range_start, range_end, input_tokens, uncached_input_tokens, cache_read_tokens, cache_write_tokens, output_tokens, reasoning_tokens, total_tokens, model_calls, turns, cache_hit_percent, avg_per_turn, buckets[]}`. `range_*` are unix seconds (`range_start` 0 for `all`); `cache_hit_percent` is a whole percent of input tokens; `turns` counts ledger rows.
- Bucket: `{key, label, …the same counters}`. `by_day`: key = `YYYY-MM-DD`, **newest first**, days without usage omitted, the day boundary is UTC on the default SQLite ledger (session timezone on PostgreSQL). `by_agent`: key = agent id, label = expert name. `by_model`: key = model name, `(unknown)` when the row has none. `by_agent`/`by_model`/`by_user` are sorted by `total_tokens` descending. Every granularity is capped at 100 buckets, so `all` + `by_day` is truncated to the newest 100 active days.
- Not used by mobile: `GET /api/usage/export.xlsx`, `?as_user=` (admin), `/api/admin/usage/*`.

## Preferences, settings, health

- `GET/PATCH /api/preferences` → `{locale, preferred_model?, model_reasoning?, timezone?, sidebar_nav?}`.
- `GET /api/settings/timezone`, `/api/settings/upload {max_upload_mb}`, `/api/settings/hitl {enabled,…}`, `/api/settings/capabilities {mobile:{enabled, backend}}`.
- `GET /api/health` (public) → `{ok:true, started_at, db, users_loaded, agents_running, channels[]}` — use for server-URL validation at login.

## Error codes (mobile-relevant)

`AUTH_FAILED`/`TOKEN_EXPIRED` 401 · `FORBIDDEN` 403 · `NOT_FOUND`/`AGENT_NOT_FOUND`/`KNOWLEDGE_NOT_FOUND` 404 · `SETUP_REQUIRED` 409 · `THREAD_TURN_ACTIVE` 409 (delete while streaming) · `LOGIN_LOCKED` 429 (details `retry_after_seconds`, `minutes`) · `USER_DISABLED` 403 · `CAPTCHA_REQUIRED`/`CAPTCHA_FAILED` 400 · `PASSWORD_TOO_WEAK` (min 8 chars, letters and digits, not a common password) / `PASSWORD_SAME_AS_OLD` / `PASSWORD_NOT_SET` (directory / SSO account) 400 on change-password · `MFA_INVALID` · `KNOWLEDGE_DOC_TOO_LARGE` 413 (details `max_mb`) · `KNOWLEDGE_NAME_TAKEN` 409 · `KNOWLEDGE_NAME_INVALID` / `KNOWLEDGE_UNSUPPORTED_TYPE` 400 · `KNOWLEDGE_DOC_LIMIT` / `KNOWLEDGE_BASE_LIMIT` / `KNOWLEDGE_PREREQUISITES_FAILED` 409 · `KNOWLEDGE_FORBIDDEN` / `KNOWLEDGE_FEATURE_DISABLED` 403. A route the server does not have answers FastAPI's bare `{"detail": …}` 404/405.

## Voice (STT)

Hybrid speech input for the composer. Default active STT is the builtin
`browser` preset (system / on-device recognition on the client). Cloud
providers are optional.

- `GET /api/voice/active` → `{stt, tts, stt_realtime?}`. `stt` / `tts` default to `"browser"`.
- `PUT /api/voice/active` body `{stt?, tts?}` → same shape. Requires the `voice` permission.
- `GET /api/voice/providers` → configured provider rows (`id, name, kind, capability, enabled, …`).
- `POST /api/voice/stt` multipart form `{audio, language?, provider?}` → `{text, confidence?}`. Used when `active.stt` is a cloud provider; `browser` never hits this endpoint.
  The server picks the provider decoder from the `audio` part's Content-Type (default `audio/webm`): Tencent ASR maps it to `VoiceFormat` and runs a `16k_*` engine, Xiaomi MiMo accepts only `audio/wav` or `audio/mpeg`. The client therefore uploads 16 kHz mono 16-bit PCM WAV (`recording.wav`, `audio/wav`), as the web dashboard does. An unsupported MIME type fails with `400 VOICE_KIND_UNSUPPORTED` and `details.mime`; a disabled or missing provider with `VOICE_PROVIDER_DISABLED` / `NOT_FOUND`; an upstream provider failure with `500 INTERNAL_ERROR` (the upstream message stays in the server log).

Realtime `WS /api/voice/stt-stream` and TTS playback are out of scope for mobile v1.

## Cloud collab (`src/octop/api/routers/bridge.py`)

The expert roster merges remote experts the same way the web console does. Requires the `bridge` permission (admins bypass). Chat, history and welcome for a shadow id are the existing `/api/agents/{id}/…` routes; the server tunnels `bridge:{connection_id}:{remote_agent_id}`.

| Method | Path                                             | Notes                                                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/bridge/connections`                        | Rows include `connection_id`, `display_name`, `status` (`connected` when the tunnel is live), `icon_name`, `is_owner`, `owner_display_name`.                                                                                                                  |
| GET    | `/api/bridge/connections/{connection_id}/agents` | Peer `scope=mine` experts, rewritten to shadow ids. Each item carries `agent_id` `bridge:{connection_id}:{remote}`, `bridge: true`, `bridge_connection_id`, `bridge_connection_name`, `state`, `name`, `icon_url`. Only `status=connected` links are queried. |

Creating, editing and disconnecting links stays on the web console.

## Agent browser (`src/octop/api/routers/browser/`) — verified against v1.0.3b11

The agent drives one Chromium profile per user over CDP (`browser_use` /
`browser_control` harness tools); the same session is watchable and drivable
by clients, as the dashboard Workbench does. Requires the server's `browser`
extra (a Chromium binary); the Docker image does not ship one.

| Method | Path                                           | Notes                                                                                                                      |
| ------ | ---------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/api/browser/env-status`                      | `{playwright, browsers_ok, harness_browser, chrome_path?, error}`.                                                         |
| GET    | `/api/browser/harness-sessions`                | `{ok, environment, sessions[]}`; a session carries `session_id`, `state`, `control_owner` (`agent`/`user`), `current_url`. |
| POST   | `/api/browser/sessions/{id}/handoff`           | Body `{target: "agent"\|"user", reason}`; switches who drives.                                                             |
| WS     | `/api/browser-stream/ws?token=&width=&height=` | Screencast + input, below.                                                                                                 |

Stream protocol: client sends `{type:"start", url:"", width, height,
reuse_session:true}` first (attaches to the user's profile session, launching
Chromium if needed; `?listen_only=1` never launches and sends no frames).
Server pushes `{type:"frame", data:<base64 jpeg>}` at ~12 fps,
`{type:"tabs", tabs:[{id,url,title,active}]}`, `{type:"session_update",
session_id, state, control_owner, current_url, conversation_id}`,
`{type:"status", status}` and `{type:"error", message}`. Client input:
`navigate {url}`, `goback`, `goforward`, `reload`, `click`/`mousedown`/
`mousemove`/`mouseup {x,y,button,buttons}`, `scroll {x,y,deltaX,deltaY}`,
`type {text}`, `keydown {key}`, `tab_switch`/`tab_close {tab_id}`, `tab_new`,
`resize {width,height}` — coordinates are remote-viewport pixels. The app
watches read-only until the user takes over via handoff, so phone and agent
never drive at once.

## Out of scope for mobile v1

Admin/user management, provider admin CRUD, IM channels, connectors, memory, workspace files, skills CRUD, bridge link management, update, terminal, plugins, `/api/mobile/*` (capability-gated, revisit later). Available if the design calls for them.
