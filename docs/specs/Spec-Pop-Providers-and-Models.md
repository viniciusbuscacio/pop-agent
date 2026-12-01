# Pop Agent — providers and models

**Status:** normative
**Legacy coverage:** §15
**Primary implementation:** `server/src/application/providers/`, `server/src/infrastructure/providers/`, provider HTTP routes and Settings UI
**Related:** [`Spec-Pop-Pi-Agent-Integration.md`](Spec-Pop-Pi-Agent-Integration.md), [`Spec-Pop-Security.md`](Spec-Pop-Security.md), [`Spec-Pop-Deployment-and-Operations.md`](Spec-Pop-Deployment-and-Operations.md)

## Domain model

A model identity is always `(providerId, modelId)`. A model ID has meaning only
inside its provider and is never passed down a failover chain unchanged.
Provider definitions are declarative data; application policy does not grow one
subclass per vendor.

Built-ins include API-key providers (OpenRouter, OpenAI, Anthropic) and pi-native
subscription providers (OpenAI Codex and GitHub Copilot). OpenRouter is the
factory default and its shipped fallback/default is currently Kimi K3. Built-in
catalog defaults are release data, not permanent user state; owner selections
remain authoritative.

A provider status exposes id/name, auth type, configured/source flag, default
chat model, service model, custom-model support, priority, enabled state and
safe auth-error timestamp. It never exposes credential material.

## Credentials

API keys are write-only. A saved key is encrypted through the secrets repository
under a provider-specific name. Responses use `configured/hasKey` only; inputs
render empty with a configured placeholder. OpenRouter may use the historical
environment seed only when no stored key exists; owner-saved key wins.

Saving configuration never performs a network request. Test/activation is an
explicit low-token completion. Failed validation keeps what the owner typed and
returns a warning rather than destroying configuration. Saving new credentials
clears stale auth error/cooldown/catalog evidence.

OAuth providers use pi `ModelRuntime.login/logout`; Pop does not implement the
vendor OAuth protocol. Credentials stay in Pop's isolated pi auth store.
Interactive flow state is server-owned, single active flow per provider,
cancellable and bounded by timeout. Transcript events are sanitized and never
contain access/refresh tokens. Provider 429 cooldown is persisted so restart
does not turn repeated login into abuse.

Copilot login must not enable all model policies automatically. It reads existing
account availability; models needing policy acceptance are enabled through GitHub.
A catalog-only 429, 5xx or timeout must not discard valid OAuth credentials.
Refresh retains last-known availability; first login may use the ordinary offline
catalog fallback, which is not proof of entitlement. Authentication failures,
invalid catalog responses and cancellation remain errors. No immediate catalog
retry is performed after a transient failure.

## Custom OpenAI-compatible providers

The owner may create up to 256 custom instances. Each has random collision-safe
`custom-…` ID, display name, normalized base URL and default model. Trailing
slashes and a trailing chat-completions path are normalized. Each key is sealed
under that instance ID and removed with it.

Instances join the same definition list, priority chain, model resolution and
usage flow as built-ins. Editing is live; pi registers the current definition
when opening/using a session. A legacy single custom slot is migrated once to a
registry instance with an alias for old chat overrides, then legacy settings are
cleared.

Custom endpoints are owner-authorized network destinations and may intentionally
be loopback/private when the server itself hosts a model. This is distinct from
untrusted `web_fetch` SSRF policy. Secrets still cannot enter the URL or logs.

## Priority, enablement and global default

One ordered provider list is both failover order and default election. Position
1 is the desired global provider. Disabled, unconfigured, auth-broken or
cooldown-penalized entries are skipped for execution. Unknown/stale IDs are
removed when writing order; newly added providers append so they remain
reachable.

After order, enabled state, key or custom-instance deletion changes, the first
usable entry is elected and written as global default. If none is usable, the
existing pair remains visible with an actionable configuration error rather
than an empty invalid setting.

### Allowed uses of an API key

A provider whose API key can serve audio as well as chat — today only the
built-in `openai` API-key provider, never the Codex subscription or a custom
instance — offers **Allow use as** inside its Edit screen, as independent
switches saved with the form's Save and discarded by Cancel. Its card carries no
such controls; it only names the result in a read-only **Used for** line (the
allowed uses, or "Nothing"). The choices are:

- **Chat model (LLM)** is the provider's enabled state: the same value as the
  card's switch, so it governs the priority list and paid failover. When the
  key is being added and another provider is already configured, this switch
  starts off.
- **Audio transcription** (`PUT /v1/providers/:id/uses`, `{ transcription }`)
  permits voice notes to be sent with this key. It is off until the owner
  allows it and is reported as `transcriptionAllowed` only for such a provider.
  The route refuses any other provider.
- **Voice calls** (`PUT /v1/providers/:id/uses`, `{ voiceCalls }`) permits live
  calls with this key: microphone audio and the text of spoken answers go to
  this provider, whichever provider serves the chat. It is off until the owner
  allows it, reported as `voiceCallsAllowed`, and independent of audio
  transcription. Each field of the route changes alone; the route refuses a
  provider that cannot serve audio.

Storing a first key on such a provider while another provider can already
serve runs leaves the chat use off, so a key added for audio never becomes a
paid chat fallback by itself. With no other usable provider the chat use stays
on, and a later key replacement never changes the owner's choice. Chat being
off does not prevent an allowed audio use: audio reads the stored key directly.

A per-chat `(provider, model)` override persists with the chat. Missing override
uses global default. Legacy model-only rows migrate as OpenRouter. A stale or
unusable override resolves through product fallback policy; it never causes a
model ID to be sent to a different provider.

Changing a chat model preserves product transcript and pi history. It changes
future execution context/session model and appears as UI state/timeline context,
not a forged user/model instruction.

## Chat and service models

Each provider has:

- chat/default model: normal conversation for that provider;
- service-model override: isolated titles, Auto-Skill creator/reviewer, voice
  cleanup and other internal completions.

When no service-model setting exists, a provider-specific installation default
applies if defined; otherwise service work follows its chat model.
An explicitly empty service override means “follow this provider's chat model” dynamically,
not a copied model ID. Service work with a parent chat starts from that chat's
provider; independent work starts from the provider chain head. Each failover
entry resolves its own service model.

A feature-specific override such as voice cleanup may replace only the first
entry's model. It cannot be propagated to another provider. Service completions
run without chat session/history/tools and book usage under an explicit service
purpose.

## Model catalogs

Catalog lookup follows freshest available evidence:

1. live authenticated provider gateway where supported;
2. last good bounded cache (24-hour policy metadata);
3. pi engine's offline built-in catalog;
4. static provider fallback.

Responses identify `live | cache | engine | static`. Failed live refresh does
not erase last-good data. Key/default/custom edits invalidate relevant cache.
Catalog entries are normalized/deduplicated and bounded. Providers allowing a
custom model permit validated free input when a model is absent from the list.

The catalog is never fetched on every chat render or health probe. PWA model
pickers use provider grouping/search and preserve the complete `(provider,id)`
pair.

## Execution and failover

RunService owns product retry policy; pi adapter executes one resolved pair.
The provider chain is snapshotted for a run attempt. Failover occurs only for
classified replay-safe failures and rewinds the rejected pi branch first.
Provider adapters must preserve HTTP refusal status through SDK error formatting,
including Codex's friendly subscription-limit messages. A Codex HTTP 429 before
observable work follows the configured provider chain, including GitHub Copilot
when it is the next usable provider.
Codex stream errors must also preserve their machine code: `usage_limit_reached`,
`usage_not_included` and `rate_limit_exceeded` map to `provider_rate_limit`, even
when the HTTP stream itself succeeded. Do not invent an HTTP status or classify
arbitrary quota-related prose. The same replay-safety checks apply.
Unsafe/ambiguous work, owner Stop and deterministic local/tool failures are not
blindly replayed.

Provider cooldown applies advisory backoff after transient/rate-limit failure.
Saving credentials/configuration is new evidence and clears it. Auth-class
failure records a visible marker and prevents health from claiming configured
means working. A successful OAuth/key test clears the marker.

Service completions may walk remaining providers after a failure because they
are isolated and replayable. Chat attempts follow the stricter RunService
classification. Every entry resolves a model belonging to itself.

## Usage, cost and allowance

Every provider call contributing to one product run is accumulated and stored.
Rows identify provider/model, input/output/cache/reasoning tokens where
available, cost and whether the call is service work. Missing upstream usage is
represented as unknown/partial, never fabricated as zero.

OpenRouter API-key credit endpoints and pi-native subscription allowance are
optional provider-specific snapshots. They expose only allowance/remaining
fields needed by Settings. Credit/allowance lookup failure does not block chat
and never logs raw credential/provider pages.

Cost calculation uses provider semantics and model-reported pricing where
available. Currency formatting is frontend/shared policy; billing estimates are
labeled honestly and are not invoices.

## API and UI

Guarded provider routes expose status/order/enabled state, key write/delete/test,
custom CRUD, single-request card configuration, service model, model catalogs,
OAuth start/transcript/answer/cancel, credits and subscription usage. Bodies are
strict and bounded before mutation.

Settings presents providers in priority order with enabled/configured/auth-error
state. Key values are never prefilled. Saving and testing are distinct actions.
One Save sends identity, model pair, optional replacement key and priority in a
single request, so a network failure cannot split a card across several partial
saves. A new custom provider exists only after its complete form is saved;
cancelling a draft creates no hidden registry row. Custom provider cards show
the normalized endpoint. Model selectors do not lose provider identity. OAuth
UI displays the server-owned transcript/pending question and supports
cancellation/recovery.

## Failure behavior

- no provider configured: chats fail with actionable stable configuration state;
- live catalog down: cache/engine/static remains available and source is shown;
- revoked key/subscription: auth marker appears and unsafe repeated attempts stop;
- rate limit: provider cooldown honors Retry-After when available;
- custom endpoint malformed: save validation refuses/normalizes before use;
- custom deletion: key/cache/order/aliases are cleaned and default re-elected;
- stale chat model: resolve current provider fallback, never cross-provider ID;
- provider failure after unsafe work: no automatic replay;
- OAuth provider page/error: transcript receives safe summary only.

## Test obligations

- built-in definitions, defaults and model-pair migration;
- write-only key precedence, encryption adapter and no-secret DTO/log paths;
- order/enable/default election under deletion and no usable provider;
- 256 custom cap, random collision retry, URL normalization and legacy migration;
- live/cache/engine/static catalog fallback and invalidation;
- per-provider service model and cross-provider failover resolution;
- OAuth lifecycle, cancellation, timeout, 429 persistence and token-free transcript;
- chat failover replay classification/rewind and cooldown;
- usage aggregation, service-purpose booking, credits/allowance failure isolation;
- provider UI keeps saving separate from testing and pair identity intact.

## First-run provider configuration

After the owner acknowledges the recovery key, setup opens the same Add Provider
picker and configuration component used in Settings. API-key, pi-native OAuth
and custom compatible providers share their existing test, model selection and
save behavior. A successful save finishes this setup step; cancelling a form
returns to the picker. Skipping remains available without adding a provider.
Setup must not maintain an OpenRouter-only credential form.

The built-in default model for OpenAI Codex and GitHub Copilot subscriptions is
`gpt-5.6-sol`, with `gpt-5.6-luna` as the initial service model. Explicitly
stored model choices take precedence over these installation defaults. Model metadata continues to come from the native catalog
when available.


### Subscription configuration completion

The provider editor disables Save while a subscription provider has no stored
OAuth credential. Cancel and the sign-in action remain available. A started or
completed OAuth flow alone does not enable Save: the refreshed provider status
must confirm configured=true. Apply the same rule in setup and Settings. The
configuration API rejects unconfigured OAuth providers before mutating models
or priority, including when the browser submits a stale enabled form.


### Subscription model list refresh

The OpenAI Codex and GitHub Copilot configuration forms offer Refresh models
when connected. It performs a bounded, forced upstream refresh for only that
provider through POST /v1/providers/:id/models/refresh, then returns the updated
pi catalog while preserving unsaved fields and both model selections. Show
loading state, prevent duplicate clicks, retain the last list on failure, and
ignore stale initial catalog responses. It may refresh the stored OAuth token
and account availability as required by pi, but does not initiate OAuth, change
account model policies or refresh every provider.

Sign in again opens and starts a dedicated OAuth reauthentication flow. Existing
credentials are preserved while it runs; their presence alone cannot prove that
the new flow succeeded. Reopening this flow resumes it instead of cancelling it.

Codex sign-in uses the pi device-code method automatically for this server-hosted
product. Do not offer the browser-local callback method. Preserve device-code
notifications, cancellation and credential persistence through the SDK. If a
runtime only offers a browser callback, fail with an actionable message instead
of sending the owner to an unreachable localhost page.

### Explicit Loop model resolution

For owner-invoked Pop Loop, isolated Planner/Reviewer uses the parent's resolved
Chat Model, including a per-chat selection. Its Worker uses the configured
Service Model of that same provider. Resolve both server-side at invocation so
cached sessions and Settings changes cannot leave stale child identities.
Unlike tool-free background completions, Loop Worker service work has bounded
coding tools in an isolated worktree. No provider failover or automatic retry
may replay its writes. In-process children use Pop's ModelRuntime without
credential copies, and each model message books its actual identity exactly
once under a Loop phase purpose. See `Spec-Pop-Subagents.md`.
