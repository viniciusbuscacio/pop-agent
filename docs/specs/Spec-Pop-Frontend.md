# Pop Agent — frontend and PWA

**Status:** normative
**Legacy coverage:** §14
**Primary implementation:** `web/src`, `web/vite.config.ts`, `web/public`
**Normative set:** all documents under `docs/specs/`, entered through `Spec-Pop-General.md`

> Section numbers are preserved from the former monolithic specification so
> existing code comments remain traceable. Cross-section references resolve
> through the legacy section map in `Spec-Pop-General.md`.

## Scope

The Pop Agent frontend is one React application delivered as a responsive web
app and installable PWA. The same built client runs in phone browsers, installed
standalone windows and wide desktop browsers. There is no separate native
desktop UI or native installer.

The optional [private Edge sidebar launcher demo](../../examples/edge-side-panel/README.md)
opens the same PWA at an owner-entered HTTPS origin or chat. It can display the real PWA in a sandboxed frame on explicit request or open it as a top-level tab, without requesting site access. Sign-in, status and run control
stay in the PWA; native sidebar site pinning, when available, belongs to Edge.
The demo is not part of any client or server release.
Returning users enter the PWA directly. The optional per-site resume grant restores an active chat; otherwise the panel shows Pop home. The Windows session helper never reconnects without an explicit start.

The frontend owns:

- boot presentation, protected routing and browser-session handling;
- responsive navigation and page composition;
- client-side interaction, optimistic presentation and rollback;
- HTTP/SSE service adapters and snapshot reconciliation;
- transient live-run state, device preferences, drafts and caches;
- Markdown/tool/attachment rendering;
- PWA installation, automatic update status/recovery, offline shell and push reception;
- accessibility, i18n and design-system conformance.

The server remains authoritative for product state and policy. The frontend may
cache, predict and reconcile, but it may not become the authority for chats,
messages, queue delivery, permissions, execution mode, Files, tasks, providers
or security decisions.

Focused specifications retain subsystem detail:

- HTTP DTOs, resources and errors: [Spec-Pop-API.md](Spec-Pop-API.md);
- SSE ordering, batching and reconnect recovery:
  [Spec-Pop-Events-Synchronization.md](Spec-Pop-Events-Synchronization.md);
- UI primitives and visual language: [Spec-Pop-Style-Guide.md](Spec-Pop-Style-Guide.md);
- install and update channels: [Spec-Pop-Installation.md](Spec-Pop-Installation.md);
- Files and backup authority: [Spec-Pop-Memory-and-Storage.md](Spec-Pop-Memory-and-Storage.md);
- auth and browser-visible security: [Spec-Pop-Security.md](Spec-Pop-Security.md);
- optional selected-computer access: [Spec-Pop-Local-Access.md](Spec-Pop-Local-Access.md);
- outbound trusted-agent configuration and task views:
  [Spec-Pop-A2A.md](Spec-Pop-A2A.md);
- pi run and queue semantics: [Spec-Pop-Pi-Agent-Integration.md](Spec-Pop-Pi-Agent-Integration.md).

## 14. Frontend architecture

```text
main.tsx
  └── App / BrowserRouter
        ├── routes/       page composition and navigation
        ├── ui/           reusable visual and interaction primitives
        ├── store/        Zustand client projections and device choices
        ├── services/     HTTP, SSE, browser integration and caches
        ├── lib/          framework-light presentation helpers
        ├── i18n/         user-facing strings
        └── styles/       semantic tokens and global layout rules
```

### Layer responsibilities

- **Routes** compose screens, select store slices and coordinate interactions.
  They may own page-local state but do not call browser network primitives.
- **UI components** render reusable controls and specialized chat/file
  surfaces. They receive behavior through props or focused stores.
- **Stores** hold browser projections and interaction state. They may call
  services and reconcile responses/events, but may not define server policy.
- **Services** are the only door to HTTP, SSE, IndexedDB, service workers,
  passkeys, push and other external browser integration.
- **Libraries** hold deterministic presentation helpers such as model
  selection, resend lookup, scroll-follow decisions and time formatting.
- **Shared DTOs** come from `@pop-agent/shared`. The frontend does not redefine
  wire contracts or import backend domain entities.

`eslint.config.js` rejects direct `fetch` and `EventSource` use outside
`web/src/services/`. `tools/check-ui-primitives.ts` rejects private control
skins and forbidden native form controls. Both checks run in the gate.

The frontend has legitimate rules of interaction and synchronization; “the app
only paints” is not the architecture. The actual boundary is that durable
product decisions remain server-owned while the client owns presentation,
device behavior, cache and convergence.

## Runtime and build

- React 19 runs in `StrictMode` with React Router, Zustand and TypeScript.
- Vite builds the production assets into `web/dist`; the Hono server serves
  that exact output from the same origin as the API.
- Development uses `vite build --watch`, not a second public dev-server port.
- Tailwind CSS v4 consumes semantic CSS variables defined by the style system.
- The product version is compiled from root `VERSION`; Settings must show the
  build loaded on this device rather than accidentally substituting the server
  process version.
- Browser history routes require the server's PWA fallback, but `/v1/*`,
  `/healthz` and signed Files views must never be replaced by `index.html`.

## Boot and session lifecycle

`main.tsx` applies mode, theme and font state before rendering and mounts `App`.
The inline script in `index.html` applies mode and theme before the first paint.
`App` keeps global connection, update and toast surfaces above the protected
route tree so login/setup failures still receive honest status.

Boot asks `GET /v1/auth/state` and chooses one of four states:

- `loading` — boot is unresolved;
- `needs-setup` — route to `/setup`;
- `signed-out` — route to `/login`;
- `signed-in` — start the one SSE connection and allow protected routes.

On a fresh guided server, `setupMode: network` makes `/setup` render the
restricted installation sequence before the account sequence. It exchanges the
terminal code, opens the Tailscale authorization URL, polls typed onboarding
state, explains that this browser must share the tailnet, and requires explicit
acceptance of the Certificate Transparency hostname disclosure before enabling
Serve HTTPS. The token stays in `sessionStorage` and never enters a URL. Once
the backend verifies the exact loopback Serve target, the page links to the
generated `https://…ts.net/setup` origin; password fields render only there.

A session rejected with `invalid_session` is cleared once and navigates to
login. A wrong password is an ordinary form failure and must not trigger the
global lost-session path.

### Token storage

- “Keep me signed in” stores the token in `localStorage`.
- Otherwise the token uses `sessionStorage` and ends with the browser session.
- Silent token renewal replaces the token in the selected store.
- If browser storage is denied, an in-memory fallback keeps the current page
  usable but intentionally cannot survive a reload.
- Sign-out/invalid-session clears both token stores and the authenticated
  transcript cache. Cached conversation text must never leak into a later
  session on the same browser profile.
- Session tokens never enter query strings. SSE obtains a one-use ticket through
  the authenticated API.

## Route map

Public/session-establishing routes:

| Route | Purpose |
|---|---|
| `/setup` | first-owner setup |
| `/login` | password/passkey entry |
| `/recover` | recovery-key flow |

Protected application routes:

| Route | Purpose |
|---|---|
| `/` | unselected explorer/list shell |
| `/chat/:chatId` | conversation |
| `/files`, `/files/*` | Files root or folder |
| `/files/trash` | recoverable Garbage entries |
| `/tasks`, `/tasks/new`, `/tasks/:taskId` | task explorer/editor |
| `/skills`, `/skills/new`, `/skills/:slug` | skill explorer/editor |
| `/mcp`, `/mcp/new`, `/mcp/:id` | MCP explorer/editor |
| `/a2a`, `/a2a/new`, `/a2a/:id` | outbound A2A explorer/editor |
| `/settings/*?section=<id>` | Settings index or destination |

Unknown routes replace to `/`. Route order keeps `/files/trash` ahead of the
Files wildcard.

## Responsive shell and navigation

Pop Agent uses route-based navigation, not hidden drawers:

- On narrow screens, the explorer/list is the screen. Selecting a chat, folder,
  task, skill or MCP server navigates to a separate screen, so browser/OS back
  gestures have truthful history.
- On wide screens, the explorer remains in a fixed left pane while the selected
  content occupies the remaining width.
- The sidebar app bar lives at the bottom above the scrolling list and exposes
  wordmark, Settings and degraded-health diagnosis. On wide chat layouts, its
  top divider aligns with the top edge of the one-line composer. The composer
  has no visible divider above it.
- The list reserves bottom space so its last item is never hidden behind the
  app bar.
- Forms do not open in side drawers. Creation/editing uses routes or full page
  content panes.
- Context actions use visible pressable controls. Long-press-only, hover-only
  and touch gestures that compete with native scrolling are not primary UI.
- The document, pane, transcript and composer remain horizontally contained
  before and after focus. Ordinary long text wraps; code and tables own bounded
  horizontal scrollers.

## Settings information architecture

Settings retains allowlisted last-successful display snapshots in a separate
IndexedDB cache (`pop-agent-settings-cache`, schema 1), capped at 2 MiB total and
512 KiB per entry. Oldest snapshots are evicted under the size cap; age alone
never blanks a page. Login/logout clears authenticated snapshots. Storage denial,
corruption and obsolete shapes fall back to online reads. Cache projections omit
credentials and live computer presence/backup operation state. Server diagnostics,
update operations and security records are not persisted.

A shared resource layer deduplicates reads, rejects stale responses after saves
or session changes, hydrates disk independently of the network and retains the
last successful value on failure. The authenticated-app queue owns startup,
manual refresh and revision-based reconnect recovery. Mounted consumers promote
missing reads instead of polling; see [Client synchronization](Spec-Pop-Client-Synchronization.md).
Failed requests time out after 15 seconds and expose Retry. Saved
snapshots carry a last-saved timestamp and unconfirmed-state notice; actions
remain unavailable until required data is verified. Optional subscription usage
failure must not disable provider configuration. Devices never label cached
presence as Online/Offline, and a failed fetch does not erase the machine list.

Authenticated startup queues every server-backed Settings menu after chat
snapshots, warming shared resources and allowed persistent snapshots before
those menus are visited. Navigation promotes missing reads and shares pending
work without revalidating an already verified resource or restarting the batch.
The supported subscription allowance is prefetched after provider discovery,
with session-generation protection. Preloading never starts connection tests,
model requests, downloads, forced upstream update checks, permission prompts or
mutations. Appearance, installation and notification preferences remain
device-owned; security and live-operation snapshots remain memory-only.

Foreground navigation has a priority lane past an already running background
read. Background work is sequential and finite. Navigation does not restart
the queue. Logout cancels authenticated work and rejects late results.
Storage scans, server diagnostics and upstream version checks run after basic
configuration reads. This is client-side scheduling, not server preemption.

Instructions and Memory track server base, local draft and latest remote text
separately. Revalidation never overwrites dirty text; a changed remote base shows
both versions and explicit Use server version/Keep my edits choices. Save needs
a successfully loaded, verified base and changes; it does not queue offline.
The PWA supplies expected original text for synchronous server-side comparison.
A conflict preserves the draft. A successful save only replaces the submitted
draft when the owner has not typed more while it was pending. This is not durable
offline draft storage: the cache contains successful server snapshots only.

Settings is a searchable hierarchy, not a row of tabs:

- **Agent:** Models & Providers, Instructions, Memory, Auto-Skills, Voice;
- **App:** Appearance, Notifications, Devices, Install Pop;
- **Data:** Storage, Backup & Restore;
- **System:** Security, Server, Updates, About.

Model catalog count and provenance belong to Models & Providers, not Instructions.
Provider cards show separate Model, Priority and Access rows in readable small
body text, with primary-theme values and muted labels. Model names come from the
provider catalog, falling back to the configured identifier when unavailable.
Subscription usage retains its last successful local snapshot during refreshes
and temporary failures. The browser-session cache survives navigation and reload,
is replaced after successful refresh, and is cleared on sign-in/sign-out.
Provider editors suppress the repeated section heading below the breadcrumb and
show one provider title with subscription status. A compact Priority selector
comes first, with First choice/Fallback option labels, followed by Chat model,
Service model, Refresh models and paired Save/Cancel actions. Model fields have
one visible label and only Service model needs explanatory text. Subscription
connection actions follow in a collapsed Connection options disclosure, opened
for unconfigured subscriptions so sign-in remains discoverable. Existing
subscriptions offer Reconnect. Editor actions retain the medium Add provider size.

MCP and A2A remain first-class shell explorers beside Skills rather than
Settings destinations.

A destination deep-links as `/settings?section=<id>`. On a phone, Back returns
from destination to Settings index and then to the unselected app list. On a
wide screen, index and destination share a 98%-viewport split view and Back
returns to the chat/explorer that opened Settings. In that split view the
header stays in place and the index and the destination scroll independently,
each in its own pane, so a long destination never carries the index out of
view; opening a destination starts it at its top. The page itself never
scrolls there: both panes are positioned scroll containers, so visually hidden
labels inside them cannot extend the document. On a phone the page scrolls
as one. Route state is preferred;
the session's last active chat is the fallback after reload/direct entry.

Settings navigation uses neutral icons and a subtle neutral selected-row surface,
with stronger selected text and no accent bar. A soft theme-aware blue surface
appears only on hover-capable pointers, not as a persistent mobile tap state.

Binary state uses switches, multiple-choice state uses selects, and buttons
perform actions. Save flows provide Cancel. Large accessibility fonts must not
truncate provider identity, allowance or actions merely to preserve a desktop
row.
Settings and its nested configuration action buttons use the medium Button
size, matching Add provider typography and padding. Breadcrumbs, navigation
arrows and switches retain their dedicated interaction styles.

Devices shows the current client separately from connected computers and their access permissions.
Turning on access to a computer in Devices selects it for this browser only, after
the permission request succeeds. Chat has no computer picker. Connection
commands remain available after Add computer, with a
Back action to the device list. Install Pop owns the server address, PWA
installation and CLI instructions, selected by target platform (defaulting to
this device). It also shows the same-origin Pop Local Access installation card
for Windows and macOS targets, but not Linux, iOS or Android. Only the current
device can invoke its browser-owned installation prompt.
The existing `section=installation` URL opens Install Pop; `section=devices`
opens computer access management.

Installation derives the current same-origin server at runtime. It never embeds
one deployment's URL or advertises a native wrapper that does not exist.

## State ownership

| State | Browser representation | Authority / lifetime |
|---|---|---|
| Chat lists, messages, queue, live runs | Zustand chat store | server snapshots/events; current page |
| Files, tasks, skills, MCP projections | focused Zustand stores | server snapshots; current page |
| Auth routing status | Zustand auth store | current page plus token presence |
| Session token | local/session storage or memory fallback | server-issued credential |
| Transcript warm cache | IndexedDB | disposable device cache |
| Theme, font, thinking visibility | localStorage-backed stores | device preference; thinking visibility covers reasoning, ordinary tools and subagents |
| Update-check preference | localStorage-backed store | device preference |
| Per-chat draft | localStorage | device-local unsent text |
| Last active chat / selected local computer | browser storage | device navigation/context |
| Component menus, dialogs, scroll intent | React local state/refs | mounted component |
| App shell/assets | service-worker Cache Storage | generated build, never product data |

A store must preserve object identity when its selected value did not change.
Streaming one chat must not force unrelated screens or settled history rows to
re-render.

## Service boundary

`services/api.ts` centralizes:

- `/v1` base path;
- bearer token and client/platform headers;
- optional selected-local-connection header;
- JSON encoding and structured `ApiError` mapping;
- renewed-session header handling;
- identical renewal and invalid-session handling for JSON, binary downloads and
  multipart uploads;
- connection-monitor evidence from every success/failure;
- binary download and multipart upload variants.

Feature services expose typed product operations and hide paths/methods from
routes and components. Browser-only integration likewise remains in services:
SSE, health, IndexedDB, push, passkeys, PWA install/update and session storage.

A response of any HTTP status proves that the server is reachable. Only a fetch
that does not land proves transport failure. A 204 or successful empty response
must not be parsed as JSON.

## Synchronization and recovery

One authenticated PWA instance owns one EventSource. Stores subscribe to the
session-wide stream and filter/apply relevant events.

- Initial mount fetches the relevant HTTP snapshot.
- Incremental SSE events update or invalidate that snapshot.
- Reconnect obtains a fresh event ticket and notifies resume subscribers.
- Returning from background reconnects promptly when needed and refreshes
  snapshots because iOS may have dropped events while suspended.
- Consumers guard against an older request overwriting newer state.
- Periodic polling is not a substitute for a missing invalidation/reconnect
  path. Health and update checks are deliberate exceptions with separate
  purposes.

High-rate `delta`, `thinking` and `tool` fragments are queued until at most one
animation-frame delivery, with a bounded queue and independent timer fallback
for background windows as specified in Client synchronization. Every non-fragment event first flushes queued
fragments and then delivers immediately, preserving terminal ordering.

Detailed ticket, retry and event rules live in the Events specification.

## Chat projection and reconciliation

The chat store holds separate records for:

- open and archived chat summaries;
- settled messages by chat;
- one live buffer per active chat;
- complete server-owned pending-input FIFO by chat;
- pending sensitive confirmation;
- latest visible failure.

Events are matched by chat, run and monotonic sequence. A fragment at or below a
snapshot's `seq` is ignored. A run started on another device is adopted when no
local live buffer exists. Recently finished run IDs are remembered in a small
bounded set so delayed terminal fragments are not mistaken for a new run.

Opening/reopening a chat replaces local product history with the server
snapshot, including live and pending state. Optimistic user messages and local
terminal marks improve immediacy, but the next snapshot replaces them with
stored truth.

Chat create, pin and execution-mode updates are idempotent because SSE may beat
the initiating HTTP response. Execution mode updates optimistically and rolls
back only if no newer event/user choice has superseded the attempted value.
Deletion treats server `not_found` as convergence and removes every local cache,
live, queue and routing remnant.

## Persistent transcript cache

`services/chat-cache.ts` provides a best-effort IndexedDB cache named
`pop-agent-chat-cache`, with one `transcripts` record per chat.

- It stores the latest bounded transcript snapshot returned by the server.
- Opening a chat starts cache and server reads together, paints cached content
  when available, then reconciles with the complete current server snapshot.
- Background reads request attachment metadata rather than binary bodies. A
  metadata snapshot retains already loaded bodies for matching attachments of
  the same immutable message, not for editable queued rows. Opening the chat
  hydrates missing bodies in both history and queue. The authenticated
  `/v1/sync` manifest detects missed resource changes.
- Each record stores encoded byte size and last-access time.
- Browser quota bounds total storage; warmup never evicts other chats.
  A single snapshot above 50 MiB retains the previous valid entry and reports
  reduced offline availability. This tail cache is not an offline archive.
- Reading refreshes recency. Chat deletion removes its record. Session clear
  deletes the entire database.
- IndexedDB denial, private browsing, quota pressure and cache corruption must
  degrade to ordinary online loading without breaking chat.
- Cached content is never treated as proof that a chat still exists or that its
  run state is current.

A future lightweight revision API requires coordinated API/Backend design; the
frontend must not assume or simulate one.

## Streaming rendering and scroll

- Settled transcript rows are memoized by stable message object identity.
- The settled transcript subtree is memoized independently of the live answer.
- Historical Markdown must not be reparsed for each streamed fragment.
- Live Markdown code fences show the current plain source and defer syntax
  highlighting until the message settles. Copy always uses the current source.
  Renderer identities, including list ancestors, remain stable across deltas;
  code controls and their horizontal scroller are not remounted by highlighting.
  Settled highlighting is retained on unrelated rerenders. Delayed results for
  obsolete code/language or a resumed stream must never replace current source;
  plain/unsupported languages and highlighting failures remain readable.
- Live text/thinking/tool updates render no more than once per animation frame.
- Run status occupies a permanently reserved line above the composer: 0.875rem of text height
  with one pixel above and below (16px total at default sizing). Queued,
  working and approval status animate locally; SSE does not carry animation
  frames.
- Thinking is visible by default and the device preference redraws live and
  settled answers without deleting reasoning.
- Tool fragments fold into one record per call and consecutive ordinary calls
  present as a compact group. Calls named exactly `delegate_worker` are excluded
  from that group and render in a dedicated quiet, collapsible **Subagents** card
  inline at their first position relative to the ordinary tool group. The card
  uses the existing active, done, failed and interrupted status semantics and
  reveals bounded progress or result detail when expanded.
- Each call named exactly `run_loop` renders its own inline **Loop** card, never
  inside **Ran tools** or **Subagents**. Grouping must not move other calls across
  a Loop card. The thinking visibility preference includes these cards.
  Planning (Planner/Reviewer), execution (Worker) and review (Planner/Reviewer)
  stay visible with pending, active, completed, error, interrupted or unconfirmed
  phase state; correction cycles return execution to active and review to pending.
  Phase completion means the workflow advanced, not that changes were approved.
  Worker completion reads “Worker round finished”, never objective completion.
  Optional safe failure phase/code/reason are visible without expanding raw
  output; final-only history uses the failure phase, while legacy results without
  diagnostics remain readable.
  Only an explicit returned Loop result supplies Approved, Blocked, Correction
  limit reached, Failed or Interrupted; generic tool completion without a valid
  result has an unknown outcome. Settled unfinished calls, including Stop and
  restart recovery, must not keep spinning. Expansion reveals review evidence,
  summary and plain-text progress/final handoff. Old concatenated phase markers
  remain readable; malformed/unknown detail never becomes executable markup or
  invented success. Show correction counts when known, and no duration without
  reliable timing metadata. Cards remain keyboard accessible and horizontally
  contained on narrow screens.
- Markdown, tool output and long paths cannot widen the transcript. Code/table
  surfaces scroll internally when wrapping would destroy meaning.

Autoscroll is polite:

- follow only while the reader is at the latest content;
- upward wheel/touch intent disarms follow before native scroll settles;
- touch listeners remain passive and never take ownership of pan;
- streaming never drags a reader back from older content;
- follow resumes only after returning to the bottom or pressing “jump to
  latest”;
- the floating control overlays rather than resizing the scroller.

## Composer, pending input and voice

The composer owns device-local draft interaction, not delivery authority:

- drafts are keyed by chat in localStorage and survive reload;
- each chat keeps a device-local history of its latest 100 successfully submitted
  composer messages; Arrow Up recalls older entries and Arrow Down returns toward
  newer entries and the preserved draft without taking over multiline caret movement;
- failed sends retain exact text, attachments and Files references; an expired
  reconnect grace reports the selected local machine as offline, while an
  unknown persisted selector reports that the selection was reset instead of
  hiding either typed failure behind the generic send notice;
- Enter sends, Shift+Enter inserts a line, and Escape stops a live run;
- attachment-only input can be sent with blank text, while a completely empty
  composer cannot be submitted;
- drag/drop, picker and paste support attachments, with frontend limits matching
  API limits (eight items across uploads and Files references, 25 MB each and
  100 MB raw in total); pasted clipboard files are read from both item and file
  representations without duplicates. Plain-text pastes over 10,000 UTF-16 code
  units, or taking the resulting text over the API's 32,000-unit limit, become
  UTF-8 `.txt` attachments through the normal tray/send/archive flow. Existing
  draft text is preserved; selection length is accounted for in the threshold.
  Encoding is synchronous to avoid a paste/Enter race. Ordinary text paste stays
  native. Attachment count/byte limits still apply; on refusal show the existing
  limit notice and retain native paste rather than discard clipboard content;
- `@` references existing Files paths without uploading them again;
- model and Plan controls snapshot their current values into each send;
- Plan styling and announcement make mode visible, but only the server enforces
  tool restrictions;
- pending input remains visible as ordinary user bubbles with edit/cancel;
- presentation distinguishes `Sending`, `Waiting` and explicit `Queued` without
  exposing internal queue machinery as another composer panel.

Legacy `pop-agent.queued.*` localStorage entries are read only for one-time
migration into the server-owned queue and are deleted only after accepted
server state proves they are safe to remove.

Voice uses the browser's `MediaRecorder`. In the chat route, completed recordings
are committed to the device outbox before transcription or composer clearing.
The outbox persists the transcription before final message delivery. The composer
retains the raw recording in its attachment tray when local persistence fails.
Capture in progress remains in memory: reload or OS termination can lose it.
Audio is capped at 25 MB; leaving a chat stops its media tracks. Recording offers
Discard recording and Send voice note. Long sessions and background capture are
not part of this feature.

A voice note is sent as a message whose text is the transcript and which
carries the recording itself as an attachment flagged `voice`. The flag is
honoured only on an `audio/*` payload. The transcript bubble shows such a
message as a voice note: a play/pause control drawn with the theme's send
arrow, a seek bar, the time, and a down arrow that opens and closes the
transcript text, which is folded by default. Other attachments of the same
message render as usual. The recording exists for the owner's playback only:
it is stored on the message row, but it is never archived to Files, written to
the agent workspace or sent to a model — the agent reads the transcript. When a
transcript was loaded without attachment payloads the player is disabled until
the full message is fetched; the transcript text stays readable. If adding the
recording would exceed the attachment count or byte limits, the transcript is
sent without it. An attached audio file is treated the same way.

Transcription has two engines, chosen in Settings → Voice (`voiceEngine`):

- `local` (default): FFmpeg and whisper.cpp on the server's own CPU. Audio
  never leaves the server and no provider is needed.
- `openai`: the server forwards the recording, in the container the browser
  produced, to OpenAI's file transcription endpoint with the model in
  `voiceCloudModel` (default `gpt-transcribe`). It exists for speed.

The engine applies to microphone recordings and to attached audio files alike.
Local stays the default across updates, and only an explicit owner choice
enables the cloud engine: a full-document settings save from a client older
than these fields keeps the stored engine and model. There is no fallback in
either direction — a cloud failure never becomes a local run, and a local
failure never sends audio out. The cloud engine uses the OpenAI API key stored
for the `openai` provider, and only after the owner switched on **Audio
transcription** under "Allow use as" in that provider's Edit screen (see
[Spec-Pop-Providers-and-Models.md](Spec-Pop-Providers-and-Models.md)); until
then the OpenAI choice is unavailable in Settings → Voice and a recording fails
with the sentence that says where to allow it. The Codex subscription sign-in
cannot call that endpoint, and choosing the engine never changes the chat model. Settings states
plainly that audio is sent to OpenAI and warns when no API key is configured.
Failures reach the composer as fixed, actionable sentences chosen by status
code; the provider's own message, the key, the audio and the transcript are
never logged or echoed. The upload is bounded by a 60-second timeout and
OpenAI's 25 MB limit.

Every transcription, local or cloud, successful or not, writes one server log
line (`pop transcription: ...`) with measurements only: engine, model,
container format, audio bytes, elapsed milliseconds, and — when the engine
reports them — audio seconds and token counts, plus the estimated price. The
audio and the transcript are never logged. The price is the reported audio
duration times the model's published per-minute rate; it is `unknown` when the
duration or the rate is not known, zero for the local engine, and an estimate
rather than an invoice. A successful cloud transcription is also recorded in the
usage ledger as a `service` row with purpose `voice-transcription`, so its
estimated cost appears in Usage under its model. Measuring never fails a
voice note.

The slash menu and `/help` include `/loop <task>`. Selecting Loop inserts the
prefix for editing; submitting it (including bare `/loop`) uses ordinary message
send/queue/steering, preserving the execution mode. It never calls the native
session-command endpoint. The server owns Loop interpretation and Plan Mode
restrictions, equally for browser and installed PWA clients.

Slash/session commands are recognized client-side only where they invoke a
specific API/UI action. Local command output is visible transcript UI but never
pretends to be durable model context. Each output is anchored to the settled
history boundary at invocation, before any live answer or pending input. Later
messages and snapshot refreshes must not move it to the end of the transcript.

## Voice calls

A voice call is a second way to type and a second way to read the same
conversation. It is not a second agent. Pop Agent keeps the model, memory,
skills, tools and Plan Mode of the chat, and the computer explicitly selected
on the calling device; the voice provider only hears and speaks.

```text
microphone ── WebRTC audio ──▶ OpenAI Realtime ◀── WebRTC audio ── speaker
                                     ▲
                        sideband control WebSocket
                                     │
browser ── SDP offer/answer ──▶ Pop Agent server ──▶ normal run / queue
```

Flow:

1. Start a voice call is an action inside Add, shown only while
   `GET /v1/voice/calls` reports `available`. It asks the browser for the
   microphone from that user gesture.
2. The browser sends only its SDP offer (`POST /v1/voice/calls`,
   `{ chatId, sdp }`). The server opens the provider call with the stored
   OpenAI key and returns the SDP answer and Pop Agent's own call ID.
3. The server attaches to the same provider call over a sideband WebSocket.
   Transcripts arrive there and every instruction to speak leaves from there.
4. Each finished utterance is admitted exactly like a typed message: it starts
   a run, or joins the durable queue as steering when a run is in flight, with
   the chat's execution mode and the client/computer origin captured when the
   call started. A repeated transcript is admitted once.
5. The answer of a run that carries a spoken message is spoken while it is
   written, sentence by sentence. Answers to messages typed during the call
   are not read aloud.

Normative rules:

- **No credential reaches the device.** Neither the permanent key nor an
  ephemeral provider secret is sent to the browser, and the provider's call ID
  stays on the server.
- **The browser carries audio only.** The page opens no WebRTC data channel, so
  it cannot configure or instruct the voice session.
- **The voice model cannot act.** The session has no tools and never responds
  automatically: the end of a turn is detected semantically, so a pause in the
  middle of a sentence does not send half of it, and it creates no response. It speaks
  only when the server sends text, each time outside the session conversation,
  as text to render word for word. Fidelity is tested, not guaranteed; the
  transcript on screen is the authority.
- **Confirmation is never given by voice.** A run that needs approval says so
  and waits for the on-screen confirmation.
- **Half-duplex.** While the call is answering, the microphone is closed: the
  server switches the provider's voice detection off before the first text of
  an answer and back on half a second after the last one finishes playing,
  discarding whatever was captured meanwhile. It stays closed in the silences
  between two pieces of the same answer, including while a tool works: a pause
  in an answer is not the owner's turn, and a remark made to someone else in
  that pause must not become a message. Nothing said, breathed or echoed
  during an answer can cut it short or become a message. There is no way to
  interrupt by talking over it. Until an answer says its first word the
  microphone stays open, so the owner can still add to what they asked.
- **Mute follows the microphone.** The server tells the device on the call
  when the microphone closes and opens (`voice-call-microphone`, sent only to
  clients that can be on a call). While it is closed the bar's Mute control
  reads Unmute, exactly as when the owner muted it by hand, with no other
  wording. Unmute during an answer (`POST /v1/voice/calls/:id/listen`) makes
  the voice go quiet and opens the microphone; nothing is cancelled, and the
  rest of that answer is only written in the chat. What the owner says next
  is spoken to again. A mute the owner chose is never undone by the end of an
  answer.
- **Stop interrupts.** During a call the composer's Stop, and Stop in Add, are
  offered while the voice is audible as well as while a run is working. Stop
  cancels the run if one is working and silences what is being said, queued
  speech included; the microphone reopens. Unmute is the other half: it
  silences the voice and leaves the run working. `POST /v1/chats/:id/stop` does both
  on the server, so Stop on any device has the same effect.
- **One text at a time.** The next text is sent to the provider only when the
  previous one has finished playing, and it carries everything that became
  ready meanwhile, so an answer is heard in a few long breaths rather than
  sentence by sentence with a pause after each.
- **A listening sound is not a message.** A finished utterance made only of
  sounds such as hum, hmm, mm, ah, ahn, uh, eh or hã is dropped. "Uhum" is
  kept: it means yes.
- **Hanging up ends the audio only.** Messages already accepted keep running
  and their answers land in the chat. Closing the page, losing the connection
  and server shutdown all end the provider call.
- **One call per installation**, bound to one chat. Starting a call ends the
  one in progress, so a page that reloaded mid-call can call again at once.
  It survives navigation; a
  bar above the composer on every chat shows the state and elapsed time and
  offers Mute and End call. Its phone icon and state label sit in a badge
  whose background pulses in the accent colour, mixed into the canvas so the
  text keeps its contrast in every theme; under reduced motion the badge holds
  a steady tint.
- **Call sounds.** The device rings with short, high, fading notes while the call connects, plays two
  rising notes when it connects and two falling notes when it ends, however it
  ends. They are synthesised in the browser from the tap that starts the call;
  there are no audio files. A device that cannot play them stays silent and
  the call proceeds.
- **A dropped connection is made again.** A connection that drops gets 8
  seconds to come back by itself. After that the bar says "Reconnecting…" and
  the device negotiates a new connection for the same call
  (`POST /v1/voice/calls` with `resume`), keeping the microphone it already
  holds, every few seconds for up to 60 seconds; then the call ends. The
  server carries the same call on (same limits, same pending answers) when it
  is still up, starts it again when only the provider gave up on it, and
  answers `409 voice_call_ended` when it was ended on purpose (hang-up, idle,
  time limit) or another call took its place, which ends the call on the
  device at once. What was being said when the connection dropped is not said
  again; it is in the conversation.
- **Bounded cost.** A call ends after 2 hours, counted from its first
  connection even when it had to be started again, or after 5 minutes with
  nobody speaking and no spoken message still running. Call starts are rate
  limited.
- **Spoken as it is written.** Each sentence is handed to the voice when it is
  complete, in pieces of about 160 characters or after one second, whichever
  comes first. What the model writes before using a tool is said before the
  tool runs, even without a full stop, so "let me check your files" is heard
  first and the result afterwards. Tool activity itself is never announced.
- **What is said aloud** is prose without Markdown marks or bare links. Code
  blocks and tables are never read. One answer is spoken up to about 1,500
  characters, whole sentences only. When anything was left out, the answer
  ends with one pointer to the screen. The few sentences the call itself says
  use the owner language. Stop ends the speech of the answer being written as
  well as what is already playing.
- **Turn-taking.** The call does not start speaking while the owner is in the
  middle of a sentence: what is ready waits for that sentence to end, for at
  most 20 seconds.
- **Echo guard.** The closed microphone is the main defence; the browser also
  requests echo cancellation. Independently, an utterance that repeats what
  the call spoke in the last 30 seconds is dropped, and so is an utterance of
  up to four words, all of them from the text just spoken, heard within three
  seconds of the microphone reopening.
- **Noise guard.** When the owner language is written in Latin letters, a
  transcript with no Latin letter or digit is noise and is dropped.
- **End of a turn.** What the owner says becomes a message only after a
  pause of silence the owner chooses in Settings → Voice
  (`voiceCallPauseSeconds`: 1, 2, 3 or 4 seconds; 2 by default). It is read at
  every turn, so a change applies to a call in progress. Speech that resumes sooner joins what was already heard
  into one message, and the count starts over, so a pause to think does not
  cut a sentence in two. A sound that begins and never ends stops holding the
  message back after 20 seconds.
- **No filler.** While a task works the call says nothing of its own: there
  is no "one moment". What the model writes is spoken as it is written.
- **Screen kept on.** The device asks for a screen wake lock while the call
  lasts, and asks again whenever the system took it back and the app is
  visible. It cannot keep a call alive in the background.
- **Held audio.** Where the browser allows it, the device holds one second of
  received audio before playing it (`jitterBufferTarget`), so that a network
  hiccup is not heard, and reports that delay when it starts the call
  (`playoutDelayMs`); the server keeps the microphone closed that much longer
  after each answer, because the answer is still being heard.
- **Privacy.** Pop Agent records no call audio. Microphone audio and the text of
  spoken answers go to OpenAI regardless of which provider serves the chat;
  the owner allows this per provider (see Providers and Models). One journal
  line per call carries measurements only — reason, duration, counts, audio
  seconds, tokens and estimated price — and the call is booked in the usage
  ledger as a `service` row with purpose `voice-call`. The price is the voice
  model's audio and text tokens at their published rates plus the transcribed
  minutes; it is `unknown` (booked as zero) when a rate is not known, and an
  estimate rather than an invoice.

Voice calls and voice notes are independent: a call never uploads a recording,
and allowing one does not allow the other. Lock-screen, background and car
audio behavior is device-dependent and outside this contract; CarPlay and
telephony are out of scope.

## Model and provider presentation

The selected model identity is the `(provider, model)` pair. The picker:

- shows configured providers and the global default;
- separates provider choice from large model catalog filtering;
- names the effective provider/model when following the default;
- keeps recent available pairs first;
- never flattens every provider into one unscannable catalog;
- updates only the open chat.

Provider status, authentication, failover and service-model policy remain
server-owned. Frontend catalog failures produce an honest empty/degraded picker,
not invented model data.

## Files and other explorers

Chats, Files, Tasks, Skills, MCP and A2A share the route-based explorer
pattern, but their server authorities remain distinct. A2A lives under the
Agent settings/integration area next to MCP and uses route/full-pane list and
editor flows, never a side drawer. Save always has Cancel. The editor supports
a same-origin relative Agent Card path and Microsoft Entra tenant, client,
scope and write-only client-secret fields, plus a Foundry v1 preset. Its browser
projection shows credential presence and bounded persisted task state; only a
frontend service calls the guarded API, and the browser never contacts a remote
Agent Card or A2A endpoint directly.

Files keeps one best-effort IndexedDB metadata snapshot (`pop-agent-files-cache`,
schema 1), capped at 8 MiB. Its allowlist contains only names, real relative
paths, kinds, sizes, modification times, child metadata and an opaque ETag;
file bodies, thumbnails, preview/download links and credentials are never
persisted. An opaque per-login namespace survives reload and token renewal but
changes on explicit login and is removed on logout. A different namespace
cannot hydrate the old snapshot. Oversized writes retain the last-good entry;
quota, corruption, blocked or denied storage falls back to ordinary online use.

Opening Files paints RAM immediately, otherwise hydrates disk before a silent,
deduplicated authenticated `GET /files` revalidation. Storage operations have
short deadlines so unavailable IndexedDB cannot indefinitely delay the request.
Conditional requests send `If-None-Match`; bodyless 304 retains the exact tree
and validator without parsing JSON. Page/sidebar requests share pending work.
Failures preserve the last-good tree and show Retry; without any snapshot the
page shows loading or a retryable error, never an invented empty listing.
In-place reconciliation preserves selection and scroll. Only a freshly verified
tree can redirect a now-missing folder. Mutation completion invalidates older
reads so its refresh never joins a pre-mutation request; logout invalidates both
late hydration and network results and serializes persistent cleanup.

The Files UI:

- renders the server-owned tree by real path, with last-good metadata while revalidating;
- supports folders, upload, search, preview/download and selection;
- starts uploads immediately after picker/drop, targets the open folder, and
  uploads sequentially with a 100 MB per-file cap;
- retries a transient upload once, supports cancelling the active/remaining
  batch, keeps the failed subset for explicit retry and reloads the
  authoritative tree after every batch;
- moves delete requests to Garbage and shows an immediate undo action using the
  exact returned Garbage handle;
- restores parent selections before separately selected children;
- never uses a stale frontend catalog as Files authority;
- requests file links from the API and fetches bytes with the current bearer
  session, never by unauthenticated navigation or a token in the URL;
- renders image/PDF previews through local object URLs and revokes them on
  close, path change or discarded late loads;
- shows a folder as a list (the default) or as a grid of tiles; the choice is
  remembered per device, and search results are always a list;
- in the grid, shows a thumbnail for PNG, JPEG, WebP, GIF and AVIF files and an
  icon for everything else, and a folder wears the first such image directly
  inside it; thumbnails come from `GET /files/thumbnail`, load only near the
  viewport, at most four at a time, and are kept in memory only (at most 240,
  dropped on session change) -- the grid never downloads an original;
- keeps the same gestures in both views: the tile is inert presentation, so a
  tap, a long press and a context menu reach the row exactly as in the list;
- offers Previous and Next in the viewer, and the left/right arrow keys, to
  walk the images of the folder the open image is in (its real folder, also
  when it was opened from a search);
- treats hidden metadata and path-jail decisions as server policy.

The detailed Files layout, retention, provenance and backup rules live in the
Memory and Storage specification. Task execution, skill policy and MCP protocol
likewise remain in their focused specs; the frontend owns their list/editor
interaction only.

## Health and offline UX

A connection banner above the route tree distinguishes:

- device offline (`navigator.onLine === false`);
- internet available but personal server unreachable;
- recovery (“Back online” briefly).

Brief outages do not show a global banner. After five minutes of a continuously
observed outage, show the existing non-modal reconnect banner. Only an outage
actually announced earns the brief Back online message at recovery. Health
measurement and retries remain immediate, independent of this presentation delay.

Remote controls remain inert during outages. Individually marked local composer
controls and local-delivery Resend remain usable, including attachment selection
and voice capture. Do not mark entire mixed local/remote panels as offline-safe.
Remote commands, model changes, queue edits and run cancellation are not buffered.

Health cadence:

- reachable/degraded: one cheap `/v1/health` keepalive per minute;
- unreachable: retry after 1 second, exponential to a 10-second cap;
- hidden/pagehide: stop polling;
- visible/pageshow/online/offline: probe immediately;
- device definitely offline: skip impossible network requests.

Every ordinary API request also updates reachability evidence immediately.
Fetch transport failures and bare reverse-proxy 502/503/504 responses mean the
Pop server is unreachable; a structured application error at the same status
still proves the server answered. The health probe uses `no-store`; cached
health is not health.

The service worker may keep the shell readable offline, but no UI may imply
that server-owned actions succeeded while disconnected. Arbitrary mutations are not automatically replayed. Existing-chat owner messages
use the dedicated durable outbox and opt-in idempotent acceptance contract below.
Failed send/draft state must remain recoverable.

## PWA installation

The PWA manifest declares standalone display, same-origin scope/start URL,
regular and maskable icons, theme/background colors and HTTPS-secure behavior.
Safe-area and dynamic viewport units support installed mobile windows.

Chromium's one-shot `beforeinstallprompt` is captured at module boot before
Settings mounts. Installation:

- is offered only when the browser reports eligibility;
- starts from an explicit user gesture;
- opens the browser-owned confirmation;
- reports Installed in standalone mode or after `appinstalled`;
- gives honest Add to Home Screen/Dock/menu instructions on Safari/iOS and
  unsupported/ineligible browsers;
- never claims silent installation is possible.

## Service worker and update lifecycle

The generated Workbox service worker precaches only the app shell/assets.
`/v1/*`, health, signed Files views and public installer/runtime downloads are
excluded from navigation fallback. Both `/local-access-installer` and its
immutable `/local-access/*` redirect target must reach the server, never the
cached app shell. The installer link uses native download semantics so clicking
it keeps the current Settings page. Product data is not placed in Workbox runtime caches.

Registration occurs exactly once in `services/pwa-update.ts`. Checks run every
10 minutes, on return to visible and on explicit user action. A ready build is
activated automatically; Settings exposes status and **Check for updates**, not
a device toggle or frequency control. A compact recovery action appears only
when activation fails.

Applying an update must reach the newest available build with one automatic or
manual activation path:

1. call `registration.update()` at click time;
2. if a newer worker is still `installing`, wait for its `statechange` to a
   terminal installation state;
3. select the resulting newest `waiting` worker rather than an older worker
   that was already waiting;
4. send `SKIP_WAITING` only after installation completed;
5. reload at most once per page after the target worker reaches activated;
6. bound check, installation and activation to 15, 60 and 10 seconds respectively.
   A timeout or discarded worker removes listeners/timers and exposes Retry;
   never blindly reload an old worker or retain an infinite Updating indicator.

Concurrent automatic/manual calls share a single activation promise and checks
are deduplicated per registration. Failed attempts release the lock for retry.
Settled no-op attempts clear the Updating indicator. Timed-out phase listeners
cannot later trigger a reload; existing product caches and registration remain
intact. A successful check with no waiting/installing worker is already current,
not a reason to call an unbounded fallback updater.

The active page may still contain an older handler from before this rule shipped;
one final manual browser reload can be necessary to acquire the fixed client.

## Web Push

`push-sw.js` is imported into the generated worker and owns `push` plus
`notificationclick`. A received push always creates a user-visible notification;
clicking focuses an existing client at the deep link or opens one.

The device-scoped opt-in lives under Settings → Notifications. Permission is
requested inside the user's click, then the browser subscription is registered
with the server. Unsupported contexts and iOS not installed to Home Screen show
honest requirements instead of a dead toggle.

Which server events send notifications is server policy, not frontend policy.
The PWA must render any accepted notification safely, keep its deep link
same-origin and never embed credentials in notification URLs.

## Rendering, i18n and accessibility

- User-facing strings come from the lightweight English i18n dictionary.
  Components do not scatter hard-coded translatable prose.
- Markdown uses `react-markdown` plus GFM without raw HTML execution.
- Shiki highlighting follows light/dark themes and provides copy/language UI.
- Untrusted text is rendered as text/Markdown data, never injected as HTML.
- Images use bounded previews; other attachments show readable file identity.
- Lucide and approved product marks provide icons. Emoji are not substitutes
  for control icons.
- Form failures render inline; asynchronous cross-screen outcomes may use the
  owned toast system.
- Interactive controls have accessible names, visible focus and keyboard
  operation. Icon-only controls require `aria-label`.
- Streaming/status changes use appropriate polite live/status semantics and
  sensitive confirmation remains an inline alert dialog.
- Tests prefer role/name semantics. Stable kebab-case `data-testid` is used
  when semantic queries cannot uniquely express the product element and on
  high-value navigation/filter controls such as the Settings search field.

Detailed control variants, tokens, responsive typography and prohibited styles
live in the Style Guide specification and `docs/ui-style-guide.md`.

## Frontend security boundaries

- The browser never enforces Plan Mode, local-access permission, Files jails or
  action authorization; it displays server decisions.
- Session credentials go only in authorization headers or browser storage, not
  URLs, logs, local drafts or IndexedDB transcript metadata.
- Event payloads update presentation but do not authorize follow-up actions.
- External/provider/server text remains data. React escaping and no-raw-HTML
  Markdown are the rendering floor.
- Signed Files URLs are treated as opaque, short-lived links.
- Logout removes authenticated transcript cache as well as credentials.
- Service-worker caches contain public app assets, never API responses.

## Frontend test obligations

Frontend work uses the smallest relevant unit/component tests plus the full
gate. Depending on the concern, coverage includes:

- deterministic lib/store tests for reconciliation, ordering and rollback;
- service tests for API envelopes, health cadence, SSE batching, IndexedDB
  eviction/failure and service-worker lifecycle;
- component tests through accessible roles/names and user events;
- route tests with MemoryRouter for narrow/wide navigation semantics;
- style/token and UI primitive checks;
- production build and smoke from the Hono-served `web/dist`.

Performance-sensitive chat tests must prove:

- a frame batches multiple fragments;
- terminal events flush fragments before immediate delivery;
- settled message rows retain identity across live updates;
- a large prior transcript does not re-render its Markdown for each delta;
- scroll intent disarms follow without blocking native pan;
- cached history paints before server reconciliation;
- oversized/denied-cache paths remain bounded and safe.

PWA update tests must cover an old waiting worker plus a newer slow installing
worker, installation-before-activation, fallback timing and reload-once.

Automated DOM tests cannot prove every installed-device behavior. Release checks
for relevant changes explicitly cover:

- iPhone/iPad installed PWA foreground/background recovery;
- Android/Chromium install prompt and standalone detection;
- service-worker update on a throttled/slow connection;
- microphone permission, recording teardown and transcript send recovery;
- push while the app is closed and notification deep links;
- passkeys in a real secure context;
- phone back gestures and desktop split panes;
- large accessibility fonts and horizontal overflow.

Before completion run `npm run gate`: specs/self-map, lint, typecheck, UI checks,
frontend build, complete tests and smoke.

## REST integrations

Agent navigation includes REST API, presenting inbound Server credentials/reference and outbound Clients configuration on the same responsive page. See [Spec-Pop-REST-API.md](Spec-Pop-REST-API.md).

The live UI bridge enumerates every visible application-owned interactive
element and assigns an ephemeral `controlId`, so complete UI access does not
depend on manually adding test IDs to every future button. Stable test IDs
remain preferred for durable automation targets. The bridge can scroll the
effective app viewport or the nearest scrollable ancestor of an addressed
visible control and returns a fresh state after the movement; controls below
the fold must not require a human-only scroll gesture.


### Provider health refresh

After a provider configuration save succeeds or OAuth credentials are confirmed
by provider status (including recovery from a lost flow), request fresh server
health immediately, then ten more times at ten-second intervals before returning
to the normal sixty-second keepalive (or outage retry policy if unreachable).
A new provider change restarts one window; hidden pages do not poll or replay
missed checks. Do not wait for the periodic keepalive or assume saving a
provider proves database or provider health. A previous in-flight health probe
must not overwrite the newer check. Failed saves and unconfirmed sign-ins must
not announce recovery.

## Agent overview layout

Tasks, Skills, MCP, A2A and REST API share `AgentPageHeader`: left-aligned
`text-xl font-semibold` title, a short muted `text-sm` description separated by
`mt-1`, and `mb-5` before content. Overview panes use `p-6` and the available pane
width, following MCP/A2A. Overview lists use `grid gap-3`; cards place identifying
information on the left and actions on the right, wrapping on narrow screens.
REST API presents Server and Client as full-width rows with toggles and Edit.
Tasks and Skills show existing entries with Edit links to their existing editors.
Sidebar navigation and editor workflows remain canonical.

The shell and Settings refresh wheel share the finite client-data queue. They
refresh content in place, preserving route, scroll, drafts and service-worker
registration. They never perform document navigation or software installation.
Explicit browser reload and PWA software recovery remain separate operations.

Task creation is offered in the task explorer (sidebar on desktop, list screen on mobile); the Tasks overview does not duplicate New task.

The explicit `/skills/new` route has no `slug` parameter. Skills must identify creation from the pathname as well as the dynamic parameter, and render the blank editor on desktop and mobile.

Task and MCP editor state is keyed by the selected item ID (or new), preventing unsaved values from a previous route from appearing or being saved under another item.

Agent creation and editing forms for Skills, Tasks, MCP and A2A use the available pane width (`w-full p-6`), without a centered fixed maximum width. Their outer spacing matches overview pages, including on ultra-wide displays.

Agent and provider editor back controls share the Settings `BackButton` primitive: the same filled 20px SVG arrow as go-notepad Settings, accessible Back label, minimum 40px touch target, semantic neutral colors, and button type that never submits a form. Navigation destinations and Cancel actions remain explicit.

Agent New/Edit pages share `AgentPageHeader`, with the Back action before the heading, 24px outer spacing and consistent card field gaps. Skills and MCP use `SwitchField` for Enabled, matching A2A and REST API. All Agent editors expose the same secondary navigation on mobile; compact spacing keeps the five destinations together at the standard sidebar width.

Files selection is available through a visible Select action on desktop and mobile, or a 500ms touch/pen hold on a folder/file row. Movement over 10px, pointer cancellation, navigation and unmount cancel a pending hold. The release click must not reopen or deselect the held item. In selection mode rows toggle selection; Select all, Cancel and confirmed batch Trash remain available. Batch deletion prevents duplicate submission, announces successfully trashed items for undo, and retains failed items selected for retry. Search remains outside folder-scoped selection.

The Files viewer offers Edit for supported UTF-8 text (including TXT, MD, JSON and SPEC), up to 1 MiB. The editor uses the shared Card/TextArea and Save/Cancel controls; it never executes or renders file markup. Empty content is valid. Cancel, Close and Escape confirm discarding changed drafts; failed or conflicting saves preserve the draft. Saved content replaces the preview and refreshes the file list.

Files folder listings distinguish the actual pointer type rather than viewport width. Mouse: one click starts/toggles selection, double click opens files/folders without the second click toggling again. Touch/pen: tap opens outside selection, hold starts selection, taps toggle while selecting. Enter opens and Space toggles selection. Checkboxes and row menus keep their own actions.

Selection must not move rows between the first and second mouse clicks: reserve checkbox space, retain toolbar geometry, and place batch actions at the bottom without inserting them above the list. The list reserves bottom scroll space for those actions.

The Files top toolbar changes Select to Select all items while selection mode is active, in addition to the bottom batch actions. Its reserved width stays fixed so selecting a checkbox does not shift rows. Select all includes files and folders in the current folder and is disabled when they are all selected.

The Files top bin is explicitly labelled Trash and opens the trash when no items are checked, including in selection mode. With one or more items checked, the same fixed-width slot becomes Delete and runs confirmed batch deletion without navigation; it is disabled while deletion is running. Cancelling confirmation retains the selection.

Files previews render raster images and SVG as images fitted to the pane, never executable SVG documents. HTML/HTM has Preview and Source modes: downloaded content is rendered in an opaque sandbox without scripts, forms or parent navigation; its CSP permits inline styles and embedded images/fonts but no remote resources. Relative companion assets are not resolved. The server continues to refuse inline HTML/SVG. PDF retains the native browser viewer with explicit Open in browser and Download fallbacks; text editing remains unchanged. Object URLs are revoked on close/path change, including late loads.

A manual data refresh shares concurrent callers, bounds every read and stops
after its finite batch. Failure retains content and permits a new manual attempt.

Files accepts dropped folders and mixed files/folders. Capture entry handles synchronously during drop, read every directory batch until exhausted, and preserve the root folder name and nested paths under the folder open at drop time, including empty directories. Reading shows progress and allows cancellation; simultaneous uploads are blocked throughout traversal and upload. Files use the existing sequential upload/retry/limit pipeline. A traversal error is visible and never reported as success.

## Contextual action menus

Context menus belong to the clicked object, then its existing multi-selection, then the surrounding view. Files supports file/folder rows, blank space and selected groups; Chat supports settled messages, message-local text selection and transcript background; conversation/folder/skill sidebars and Agent task/skill/MCP/A2A/REST overview cards share the same menu primitive. Trash offers existing restore and confirmed permanent-delete actions. Only existing server operations are exposed: no synthetic duplicate/ZIP/clipboard-file operations. REST server/client cards have Edit and enabled-state actions, never Delete.

Right-click is supplemental: visible overflow buttons remain on touch devices, except Chat transcript/header overflow buttons, which are not rendered on any viewport or display mode (web, installed PWA, desktop or mobile) at the owner's request. Messages do not reserve a gutter for overflow controls; the transcript context-menu handler and native text selection remain available. File long-press remains selection, not a replacement menu gesture. Right-click on an already-selected file/folder preserves its group; an unselected target replaces that selection. Opening menus never navigates, sends a message, or mutates server state. Inputs, textareas, contenteditable, transcript links/images and embedded previews keep native browser menus.

Messages capture selected text before moving menu focus and offer Copy/Quote. Quotes append to the originating chat draft, preserve attachments/mentions, persist the result and focus the composer; requests from another chat are ignored. Resend uses the existing resend-source rule and is absent during active/queued/compacting work. Settled transcript memoization remains intact during streaming.

Menus render in a portal at viewport coordinates, fit within its edges, scroll when needed and allow only one open surface. Shift+F10/Context Menu key, Up/Down, Home/End, Enter, Escape and Tab are supported. Escape restores trigger focus without bubbling into composer stop handling. Outside pointer, scrolling the surrounding view, resize, blur and navigation close the menu. Menu actions reuse resource services/stores and existing confirmation/permission rules.

Enabled A2A agents expose Start conversation through the existing send endpoint only after a nonempty user-entered message; cancellation sends nothing. Successful sends open the agent details and refresh its task history. Enabled REST API Server cards expose the existing health test and show its result as a notification.

Blank space below the conversation list offers New chat and Refresh. Blank space in the folder tree offers Files, New folder (inside the current directory), and Refresh. These surfaces fill the remaining sidebar height even when empty; row menus and native text-field menus retain precedence.

The shell shows an 8px green REST API Server dot beside Settings when enabled and the server is reachable. It follows go-calc/go-apps: a 2.4-second glow pulse, static under reduced motion, with an accessible tooltip and click through to server configuration. Successful settings writes update it immediately; shared reads reconcile every 60 seconds while visible and on returning to the page. Unknown or disconnected state hides it.

## Composer action surface

The composer has exactly two persistent action buttons: Add (+) outside the
message box on its left, bottom-aligned with Send (right-pointing chevron)
inside the box at the bottom right on every viewport. DOM and keyboard order
follow the visual order: Add, message input, Send. The box starts
with one text line; 32px buttons sit beside the textarea, aligned to its bottom,
and remain visible when text reaches its height cap and scrolls. The composer
compacts only the Add gutter: no extra left padding beyond the device safe area
and no flex gap between Add and the message box. Add retains its full 32px touch
target without overlapping the input. The right inset remains 0.75rem (or the
device safe-area inset, whichever is larger), so the box gains width to the left
rather than moving its right edge. Its height and button sizes stay unchanged.
With the software keyboard open, the composer uses a small bottom gap instead of
reserving the home-indicator inset. The run-status slot above it is unchanged.
Show Thinking and Plan mode are switches inside Add; no persistent mode labels
occupy the message box. Plan mode retains its distinct input placeholder. Model opens an in-place page with Back, reusing the shared grouped
model picker. Attach files and voice recording are direct actions, and so is
Start a voice call while calls are available; these three carry a small
decorative icon before their label. Controls
remain English and share behavior across desktop, phone and installed PWA.
The popup opens above the message box, left-aligned to Add and clamped to an
8px viewport inset. It scrolls when necessary, closes on outside
press/Escape/navigation, and returns focus on explicit close.
Stop replaces Send while recording or during a run without a sendable draft.
During a run with a draft, Send retains queue/steering behavior and Stop remains
available inside Add. Opening or navigating actions never sends a draft.

Every text-entry field, including search, password, number and textarea
controls, keeps its neutral enclosing border when focused without an inner
accent outline. Actions and choice/navigation controls retain the shared focus
treatment.

The composer Add button has no accent focus ring or native touch tap highlight.

## Settings hierarchy and server controls

Updates separates this device's PWA, the Pop Agent server and **Pi agent** under
Advanced. Explain that Pi agent runs conversations/tools and is not a selected
model or provider. Show one concise automatic-PWA-update note. Server published
release availability is distinct from local deployment status: an unavailable
latest release is unknown, never “no update”; failed reads preserve installed
version data. Local “current” means running the installed build, not necessarily
the newest published release. Commit IDs and shell instructions belong in
collapsed Technical details. “Apply prepared update” retains confirmation and
idle activation; unvalidated builds explain why application is disabled. Manual
refresh, operation polling and accepted operation responses update the shared
memory-only update resource with stale-response/session protection.

The Settings header exposes a wrapping, keyboard-accessible breadcrumb on all
viewports: Settings > section > open detail. Ancestors return to their actual
index/list without browser-history guessing. Provider configuration and device
connection setup publish their detail to the header; leaving or switching
sections clears it. Existing Back and Cancel paths remain available. Skills are
managed on the Skills screen, not in Settings.

Settings sub-screens follow one pattern:

- A sub-screen is part of the address: `/settings?section=<id>&view=<view>`
  (`add`, `add:<provider>`, `edit:<provider>`, `signin:<provider>` under
  Models & Providers; `connect` under Devices). Reload and the browser's Back
  keep the place; a view naming something that no longer exists falls back to
  the section's list. The one exception is the recovery key shown after a
  password change, which is never addressable and has no Back.
- The header Back closes an open sub-screen first on every screen size, and
  only then leaves the section (phone) or Settings (wide screen).
- Every sub-screen opens with the same heading — Back, then its title — and the
  section's own title and summary are hidden while it is open.
- The result of an action is reported beside the control that caused it,
  through one primitive: a failure is an alert in the danger colour, anything
  else a quiet status line. A failed change is never silent.
- Ending a provider sign-in asks for confirmation wherever it is offered
  (Delete on the card and Disconnect in the editor).
- Voice shows the whisper model choice only while the server engine is
  selected.
- Sizes use binary units (KiB, MiB, GiB) in every section. The Server clock is
  shown in the server's reported time zone. About reports the pi agent version
  that is running, not the one the build was bundled with.

Server actions are separated into AI responses (Pause responses, Resume responses
or Reset AI sessions) and Pop Agent server (Restart Pop Agent). Shutdown sits in
a collapsed disclosure explaining that recovery requires SSH and `popman start`.
State is shown as unknown until loaded; failed actions remain visible and never
pretend success. Resetting active AI sessions requires confirmation, as do pause,
restart and shutdown. These labels do not change the existing server endpoints.


## Archived conversation selection

Archiving the selected active conversation clears its detail pane and remembered
return target, replacing the route with the conversation list. This applies to
local mutation acknowledgements, live events from other clients, and list
reconciliation; successful archiving must not depend on subsequent list reads.
Archiving a different chat must not interrupt the selected one. Explicitly
opening a chat from the archive remains supported.

## Interrupted messages and image previews

An owner-stopped or failed turn can be resent from its original user bubble
(using the visible touch-accessible action or the desktop context menu) or its
stop/failure marker. Resend preserves text and attachments and is unavailable
during an active run, queued input or compaction. A later failed turn never makes
an earlier completed message retryable. Attached and assistant-rendered images
open a full-screen modal with Close and Escape, preserving chat navigation. The
modal provides adjacent Zoom out and Zoom in controls, initially fits the image
to the viewport, permits 50%–300% magnification, keeps each zoom step centered
and scrolls enlarged content.
Opening the modal focuses its neutral container rather than painting an initial
focus ring around Close; ordinary keyboard traversal retains visible focus.
PDF chat attachments with available bodies render a bounded inline first-page
mini-preview with their file name. The mini-preview uses PDF.js to paint a canvas
rather than relying on an embedded browser PDF plug-in, so it behaves consistently
in Chromium and macOS WKWebView. Activating it opens a full-screen PDF.js canvas
viewer with page navigation, zoom controls, Escape and Close. Neither PDF view
may depend on the browser's native embedded PDF plug-in.

Resend actions share one in-flight guard and visible progress/error feedback above
the composer, including context-menu retries. A failed request keeps the original
payload and unlocks manual retry. Transport errors indicate unconfirmed delivery,
not certain rejection; never automatically resend a potentially accepted message.

## Native conversation information

Web, installed PWA and Desktop share `/info` in composer help/autocomplete. It
takes no arguments, uses the native session-command service and displays its
safe snapshot locally without adding a user turn or calling a model. Show the
selected, current-session and actual last-used model/provider separately,
SDK context estimate (used/window tokens and percent), scoped session message,
token/cache/tool counts, four-decimal estimated dollar cost, mode, chat ID and
opaque session ID. Unknown and partial values stay explicit, not invented zeros
or context limits. Busy sessions retain existing command locks and report their
safe error. `/session` remains backward compatible.

## Durable local chat delivery

Existing-chat text, voice and uploaded attachments are saved in a separate
IndexedDB outbox before clearing input. A committed local write is not server
acceptance. Storage denial or quota failures retain input and report failure.
The current implementation stores attachment data URIs, not file handles.

Delivery keeps immutable UUID/payload, execution mode, client identity and stable
machine selector. A changed explicit chat model/provider selection rejects new
admission rather than silently rerouting. Default selections and already accepted
server queue execution continue to follow existing server settings semantics.

Use the existing Working indicator initially, then Trying to reconnect after
15 seconds when disconnected. Each manual send has a persisted 48-hour
wall-clock delivery window, long enough for a flight with connections. Expiry stops automatic attempts and retains payload
with Resend; Resend renews the window but preserves UUID and input. A missing
acknowledgement is not proof of rejection and must not cancel an accepted run.
The first failed/expired message blocks later local messages in that chat.

Processing is foreground-only, with bounded requests. The pause between failed
attempts grows with the outage: up to 10 seconds in the first five minutes, one
minute after that, five minutes after an hour, never longer. No request is made
while the device reports no network. The network returning, the app coming back
to the front or the server turning healthy retries at once, ignoring the pause. Saving new
input must not wait on a network-held lock. Web Locks coordinate processing
where available; the server receipt remains the duplicate-admission boundary.
SSE/snapshot identity reconciles local bubbles without creating artificial runs.
When a confirmed row replaces a local upload, keep the preview available at
handoff. If metadata alone cannot do that, delivery reconciliation reads the
server bodies before replacing the local row; queued uploads may have changed
on another device even if their names and types are identical.

The outbox belongs to the owner of the installation, not to one login: the
product has a single owner and IndexedDB is per origin. An expired session
pauses delivery and the next sign-in resumes the saved messages. The owner's own
Sign out discards them, so unsent words do not stay on a device they left.

Progress is shown in the chat's one run status line above the composer, never
under the message: Working…, then Trying to reconnect… after 15 seconds without
the server, and Connected once it answers again. Under its own bubble a message speaks only when it waits or
stopped: "Saved on this device." with Discard once it is trying to reconnect,
and after the 48-hour window or a refusal the reason with Resend and Discard.
Discard asks for confirmation and runs between attempts, never during one; an
earlier attempt whose answer was lost may still have been accepted, and the
conversation then shows the message as sent. A later message says it waits
only while an earlier one in that chat has stopped. The connection banner keeps
its own five-minute delay; it is unrelated to the delivery window.

A device that cannot store the message (private mode, quota, blocked database)
sends it the direct way, as before the outbox; a recording is then transcribed
and sent by the composer. The outbox is never a prerequisite for sending online.
Cold offline startup requires a previously installed shell and remembered session.
New chat is always local-first, online or offline: the client makes the
conversation id, lists it and seeds its empty transcript immediately so navigation
never waits for a health probe or network response. Persist the local record in
localStorage (memory-only if storage is unavailable). When reachable, start
`POST /v1/chats {id}` adoption in the background immediately, even if health has
not changed; otherwise adopt on recovery. The server assigns its usual numbered
title and adopts the same id idempotently. Concurrent adoption and message delivery
share one bounded adoption attempt. Both outbox delivery and direct-send fallback
must ensure adoption before sending. Server-backed rename, delete, archive, pin,
model/mode selection, session commands and bulk chat mutations also wait for
adoption; they do not become offline mutation queues.

Failed adoption retains the local conversation for a later attempt. Permanent
server refusals surface through an actionable retry notice, not a silently lost
conversation. Reconciliation must not remove a newly created/adopted chat using a
list response started before that change, nor overwrite newer server events with
a delayed adoption response. Session teardown discards late adoption results and
prevents waiting mutations from continuing into the next login.
The New chat button and conversation rows stay usable while disconnected.
A tap on anything else while disconnected shows the toast "Server offline" (at
most every four seconds), since the banner stays silent for five minutes.
Other non-message mutations still need the server. Device eviction
and explicit browser data removal cannot be prevented by requesting persistence.
