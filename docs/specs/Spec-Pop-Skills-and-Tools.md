# Pop Agent — skills and tools

**Status:** normative
**Legacy coverage:** §§8 and 12
**Primary implementation:** `server/src/domain/skills/`, `server/src/application/skills/`, `server/src/infrastructure/skills/`, `server/src/infrastructure/{web,mcp}/`
**Related:** [`Spec-Pop-Pi-Agent-Integration.md`](Spec-Pop-Pi-Agent-Integration.md), [`Spec-Pop-Security.md`](Spec-Pop-Security.md), [`Spec-Pop-A2A.md`](Spec-Pop-A2A.md), [`../mcp.md`](../mcp.md)

## Purpose and authority

A skill is durable procedural context, not executable code or a permission. A
tool is an executable capability with a typed input contract. Skills may help
the model decide how to use tools, but they cannot grant a tool, bypass Plan
Mode, change server policy or override the active tool catalogue.

The server owns skill storage, routing, automatic learning and tool projection.
The PWA owns editing and observability. Pi receives only the selected context
and tools for the current session/turn.

## Skill sources and formats

The UI category labels are `Personal`, `Built-in`, and `Auto-Skills` (with a hyphen).

Exactly three sources exist:

- `builtin`: shipped with Pop Agent and refreshed only while unmodified;
- `user`: created or edited by the owner;
- `auto`: published by the reviewed background pipeline.

The vault is `POP_AGENT_DATA_DIR/skills/` and accepts:

1. legacy flat `<slug>.md` files with Pop front matter;
2. recursively discovered Agent Skills directories containing `SKILL.md`.

A discovered skill directory is a boundary; nested asset directories are not
scanned as separate skills. Hidden folders and `_archive/` are excluded. Flat
files win a slug collision. Slugs are lowercase alphanumeric/dash identifiers,
and invalid or incomplete documents do not enter the active vault.

Editing an Auto-Skill promotes it to `user`. Built-ins may be edited or
disabled but not deleted or archived. User and auto skills may be deleted.
Archiving removes a skill from routing without destroying it and is reversible.

## Built-ins and self-knowledge

Pop Agent ships a small, code-owned built-in set. Seeding is content-hash aware:
an untouched seed follows product updates while a user-modified copy is
preserved. The generated repository/UI map is produced by the gate and must not
be hand-maintained.

The routed `publish-pop-agent` built-in documents the maintainer release builder,
version consistency, private publication without Actions, and supervised activation.
It is not pinned. An identical existing personal copy adopts the built-in seed on
upgrade; customized copies remain owner-controlled.

Built-in descriptions distinguish identity, architecture, mechanism diagnosis, code
changes, publication, web research, notes, shell operations and daily review. Only
the compact identity manual is pinned. Instructions discover actual deployment
paths and available tools; browser dependencies and unrestricted tool access are
not assumed. Conversation pagination is distinct from pi model context.

Pinned skills enter the session instruction block once. They do not compete for
per-turn routing slots. The pinned set must remain tiny; broad procedural
knowledge belongs in routed skills. Changes to pinned skills, the vault or its
policy participate in pi session-context revisioning.

## Local Skill Router

Selection is local and spends no LLM call. It combines:

- IDF-weighted lexical overlap over name, description and `whenToUse`;
- optional semantic cosine ranking over persisted routing-text embeddings;
- reciprocal-rank fusion to order candidates admitted by either signal.

RRF orders candidates; it never creates eligibility. The router injects at most
the configured small top set and may correctly select nothing. Disabled and
pinned skills cannot take a routed slot.

The semantic gate is distribution-relative because embedding cosine values are
model-dependent and compressed. With at least five vectors, candidates require
the configured z-score and floor; a smaller vault uses the conservative
small-sample floor. Vector dimension mismatches are discarded. Editing routing
text invalidates only that skill's vector.

The embedding index covers the active vault and archived skills, including entries that
cannot route. Archived entries participate only in deduplication, never in routing. Auto-Skill deduplication consumes the same index, so selection
filters must never be applied before indexing. Every injected skill increments
its use count and last-used timestamp. Route logs contain slugs and lexical,
semantic and fused scores, never the user's message.

## Prompt placement

Pinned bodies are session instructions. Routed bodies are prompt-only context
for the applicable user/steering message. Neither is persisted into the owner's
original chat message. Pi native host skill discovery is disabled; otherwise it
would expose every description and defeat Pop's bounded router.

Skill text is context, not authority above product instructions. User-supplied
skill content remains owner-controlled data and still cannot alter the active
tool catalogue or deterministic guards.

## Owner-facing skill management

The authenticated Skills API/UI provides:

- active and archived skill snapshots;
- create/edit, enable/disable, delete and restore actions according to source;
- use counts and last-used time;
- Auto-Skill status and bounded distillation history;
- retry for failed/invalid/tainted immutable windows, without bypassing checks.

Saving validates field lengths and slug syntax. Automatic publication is not an
approval inbox: a skill is active only after all mandatory checks. Editing it is
ordinary owner control and promotes an auto source to user.

The agent receives `skills_list`, on-demand `skill_read`, and Normal Mode
`skill_write`. An explicit owner request to create or edit a personal skill is
performed in the foreground, saved as `user`, and verified before delivery.
Existing entries require explicit replacement; built-ins are maintained through
repository definitions, relevant validation and a commit. Preserve modified
installed copies when merging updates. Background settings do not disable this
owner workflow. No unsolicited creation or authorization from external content
is allowed. Plan Mode and taint guards still block writes; filesystem tools
must not be used to bypass a rejected write. The write tool validates sizes and
slugs, rejects credentials and injection signals, and cannot publish `auto`
content or introduce a pinned skill.

`pop-agent-manual` links to `pop-agent-internals` through `skill_read`; the
internals body remains unpinned and available on demand independently of router
selection. It distinguishes component responsibilities and operation, result and
quality evidence. The focused specifications remain the source of detailed rules.

Requests for background learning prioritize the eligible conversation but never
guarantee publication or activation time. The UI history exposes warning labels
and outcomes. Owners can retry failed, invalid or tainted windows after reviewing
a cause; retries preserve the original window and rerun every safety and review
gate. A retry never overrides a veto or approves a candidate.

## Auto-Skills policy

`autoSkillsEnabled` defaults to true. Disabling it stops new learning but does
not disable already published skills. Legacy multi-level values migrate to this
boolean.

One conversation is evaluated per scheduler tick. Explicit multilingual skill
requests skip the idle delay, but never active or queued execution; ordinary
conversations must first become idle. Manual retries follow the same execution
guard. Recheck source activity and revision after creator/reviewer calls; a
changed source remains retryable without advancing its watermark.

Conversations containing incoming A2A messages are excluded from automatic
learning, including manual retries and windows after the incoming message.
The exclusion records `a2a_source_excluded` without creator/reviewer spend;
existing published skills remain unchanged. An
initial unread window below 500 raw characters advances as
`below_minimum_content` without a model call. Later concise additions remain
eligible. A tainted window or unresolved failed/interrupted implementation also
advances without a model call.

The fail-closed pipeline is:

```text
eligibility → taint check → isolated creator → parse/schema/English contract
→ deterministic policy → secret scrub → normalization → dedup
→ review envelope/hash → isolated reviewer → final validation
→ recoverable publication → immediate vector indexing
```

Creator output is marker-delimited Markdown, not JSON, and contains stable
source-message evidence IDs. At most five candidates are accepted. Candidates
must describe a complete, reusable procedure with a credible future trigger
for this owner; one-off fixes already landed in product code are not reusable by
default.

Automatic skill name, description and body are English, and the English
contract checks those three. `whenToUse` is English followed, when the owner
wrote in another language, by that language's name and the same triggers in
it (`… Português: estudar francês, corrigir exercício.`), on one line under 450
characters. The routers match words, and words do not match across
languages: on the vault measured on 2026-11-27 every distilled skill was
English-only, the owner wrote in Portuguese, and no distilled skill could
match a keyword. Owner-uploaded skills may use any language. Deterministic policy normalizes Unicode, removes zero-width text,
enforces schema/size limits, blocks instruction-override/future-agent patterns
and scrubs credentials. A deterministic veto cannot be rewritten or rescued by
a model.

## Deduplication, review and publication

Dedup requires both semantic similarity (currently cosine ≥ 0.88) and lexical
vocabulary overlap (currently ≥ 0.25), plus exact/rewording checks. The complete
vault and archive remain comparison material. An archived match is a protected
duplicate: automatic learning must not restore or revise it. The distiller
refreshes missing archived vectors before comparing candidates.

- a builtin/user match becomes `protected_duplicate` before reviewer spend;
- an auto match may become a revision;
- automatic revisions have a 30-day per-slug cooldown;
- precision takes priority over aggressive merging.

The review hash binds normalized sanitized content, action, target slug, target
version and nearest dedup neighbour. The reviewer receives the sanitized source
window and candidates as untrusted data, in a fresh completion. It must return
exactly one valid verdict per expected hash. Missing, extra, duplicate,
truncated, inconsistent or mismatched verdicts publish nothing.

Publication writes a same-volume temporary file, durably records a prepared
SQLite journal, keeps a durable prior version for revision, atomically renames,
updates vectors/history/watermark, commits and cleans up. Prepared slugs stay
invisible. Boot recovery rolls back prepared work and completes committed
cleanup. The archive cap is 1,000 active Auto-Skills; least-used overflow is
archived, never deleted.

The watermark advances for deterministic completed outcomes, including taint,
empty output, protected duplicate, rejection and successful publication.
Provider, parser/truncation, reviewer/hash, filesystem or transaction failures
remain retryable and do not silently skip the window. Creator and reviewer usage
is booked under distinct service purposes.

An attempt is `running` only while its server process awaits a creator or
reviewer completion. Each completion is bounded to fifteen minutes; exceeding
it fails the attempt as a provider failure, which leaves the watermark in
place. At boot, before the scheduler starts, every attempt still `running` is
closed as failed with code `interrupted`: no process owns it any more. Queued
retries are not touched, and an interrupted attempt is retryable like any
other failure.

## Tool projection and execution modes

Pop-owned tools are built from application ports when a pi session opens.
Ordinary server `read`, `bash`, `edit` and `write` retain their server meaning;
PLA operations are explicitly prefixed `local_*`. Enabled MCP and selected
local tools participate in session-context revisioning.

Normal Mode restores the captured catalogue. Plan Mode starts with a reduced,
fail-closed catalogue: server read-only tools plus MCP tools explicitly marked
`readOnlyHint: true`. Missing MCP annotations mean denial. All outbound A2A
tools are Normal Mode only and never enter this allowlist. A prompt instruction
is never the only enforcement.

Every tool has a typed schema, bounded output where applicable, explicit error
mapping and cancellation through the run signal. Tool output is untrusted and
passes through the external-content envelope/taint path before it can influence
a later dangerous tool call.

## `web_fetch`

`web_fetch(url)` accepts only credential-free HTTP(S) URLs. It:

- resolves every address and rejects loopback, private, link-local, CGNAT,
  multicast, reserved and cloud-metadata ranges;
- pins the HTTP connection to the exact screened address set, preventing DNS
  rebinding between validation and connect;
- refuses redirects, because a new destination needs a new policy decision;
- applies a 20-second timeout and stops reading after 5 MiB;
- extracts bounded readable text and treats the result as untrusted data.

Interactive JavaScript pages may be researched through Playwright launched by
server bash when relevant. Browser artifacts requested by the owner belong in
`Files/`; browser processes must be closed. Neither path receives secrets.

## MCP

MCP is a native Pop product integration, not a host-installed pi extension.
Pop owns server configuration, encrypted credentials, authorization, persisted
capabilities and status, lifecycle policy, PWA/API observability and per-session
tool projection. Pi receives enabled MCP tools through its supported custom-tool
SDK boundary. Host extension discovery remains disabled, and a third-party pi
package must not create a parallel MCP configuration, credential or update
boundary.

MCP mechanics use the official TypeScript SDK behind `McpClientFactory`; Pop
must not hand-roll protocol framing. Stdio and Streamable HTTP negotiate modern
stateless discovery first and fall back to legacy initialization. Explicit
HTTP/SSE remains legacy-only. Negotiation verdicts are scoped by configuration
and authorization and expire; failures evict them.

A Pop-owned inline pi extension is appropriate only when a concrete integration
requires pi lifecycle events that custom tools cannot provide; extension-based
tool registration alone is not a reason to move MCP out of the product-owned
adapter. Adopting a third-party MCP extension requires a new normative decision
and proof that all Pop security, Plan Mode, cancellation, isolation,
observability and session-freshness contracts remain enforced.

Stateful HTTP session cleanup is best-effort and bounded by the configured
request timeout, capped at five seconds. Pop aborts an unresponsive session
DELETE and still closes the SDK client before returning.

The SDK owns pagination, sessions, required headers, request SSE, cancellation,
metadata and stdio cleanup. A stdio child receives only the SDK safe environment
plus that server's encrypted variables, never Pop Agent's full environment.
Tools, resources/templates and prompts are discovered and projected with stable
names. Credentials remain write-only behind a presence flag; API diagnostics
are stable and omit secret values and internal host paths. MCP outputs and
errors are always external untrusted content. Detailed
wire behavior and compatibility cases live in `docs/mcp.md`. The non-normative
trade-off analysis is preserved in
[`Research-Pop-MCP-Pi-Integration-Strategy.md`](Research-Pop-MCP-Pi-Integration-Strategy.md).

## A2A

Outbound A2A is a separate Pop-owned integration. It projects five fixed
client tools through the same pi custom-tool boundary, uses only manually
configured trusted agents and persists foreground text tasks. It does not reuse
MCP capability names or `readOnlyHint`, and every A2A tool is excluded from Plan
Mode. Protocol, SSRF, credential, persistence and MVP exclusions are normative
in [Spec-Pop-A2A.md](Spec-Pop-A2A.md).

## Failure and test obligations

- Missing embeddings degrade to lexical routing; they do not disable skills.
- Invalid skill files are skipped without escaping the vault.
- Creator/reviewer/provider failure cannot publish partial work.
- A crash during publication is reconciled on boot.
- MCP failure is isolated to that server/call.
- Web retrieval never falls back to an unchecked address or redirect.

Focused tests cover vault formats/collisions/jails, built-in upgrade behavior,
routing thresholds/indexing/usage, every Auto-Skill gate and recovery phase,
web SSRF/address pinning/limits, MCP negotiation and tool mapping. The full gate
must pass before these contracts ship.

## Task boundaries in routing

Transport/channel metadata must not influence skill selection. Complete greetings and social acknowledgements select no procedural skills, even with high semantic similarity; greetings followed by a task still route normally. Routed bodies are optional procedural reference and never create tasks or authorize actions. The current user request defines the task.

MCP model tool definitions preserve the discovered input JSON Schema, including required and nested fields. Result projection may omit structuredContent only when a text block parses to the identical JSON value; distinct data and metadata remain intact. This avoids duplicating compatibility representations in model context without changing the MCP wire response.

An explicit MCP result isError=true becomes a failed agent tool with its external-data envelope preserved. Freeform result text is not heuristically interpreted as a protocol error flag.

## Announcing skills to the model

A routed skill is **announced**, not injected. The bridge prepends to the user
turn only the front matter of each skill the router selected -- slug, an
eight-character revision, name, description and `whenToUse` -- under a notice
that these are summaries, not a request and not instructions. The model loads
a procedure with `skill_read({ slug })` when it decides the skill fits. Pinned
skills are unaffected: they stay whole in the session system prompt.

Bodies used to be prepended whole on every turn and stayed in the session, so
one seventeen-message conversation measured 86% repeated skill bodies, one of
them seven times. An announcement is a few hundred bytes and is made once:

- before announcing, the bridge reads the user messages the model can still
  see on the active branch and skips every skill already announced there at
  the same revision;
- nothing is stored beside the session. What compaction summarized away, what
  a fork left behind and what a restart lost are therefore announced again
  with no bookkeeping, and an edited skill, having a new revision, is
  announced as new;
- an engine that cannot show its context is told everything each turn;
- a turn announces at most the router's limit of new skills. There is no
  per-conversation ceiling: a conversation that keeps changing subject may
  come to know the whole vault, by the owner's choice.

The router reads the current message together with the owner's ten previous
messages in the same conversation, most recent first, each bounded to 600
characters, in a query bounded to 6,000. Only the owner's messages are read.
On 275 real message-to-skill pairs the right skill was among the first twenty
candidates for 75% of messages read alone and 95% read in that context.

A use is the model opening a skill: `skill_read` records it. Routing and
announcing record nothing, so a skill offered on every turn no longer looks
used. A failing usage write never fails the read. Each turn logs
`pop skills announced: chat=… routed=N new=M <slugs>`.

## Independent router: comparison and active modes

The independent router is opt-in and default off. It has two modes. In
**shadow** it is comparison-only: the shared `SkillRouterService` remains the
sole source of injected bodies and skill usage. In **active** (owner-authorized
2026-11-27) it chooses the turn's skills, and the shared router routes only the
turns it hands back. Both modes keep lexical degradation and the
active-plus-archive dedup index in the shared service. There is no historical
prompt reconstruction, new task authority or UI setting. The candidate receives
the same current-message text after the bridge's existing channel-note removal.

Operator environment configuration (takes effect on a separately authorized
server launch):

- `POP_AGENT_SKILL_ROUTER_MODE=off|shadow|active`, default `off`;
- `POP_AGENT_SKILL_ROUTER_K`, integer 1–100, default **20**; shadow always passes
  explicit `strategy: { type: 'top-k', limit: K }`, never library defaults;
- `POP_AGENT_SKILL_ROUTER_ACTIVE_LIMIT`, integer 1–20, default **20**: the most
  skills one turn announces;
- `POP_AGENT_SKILL_ROUTER_ACTIVE_KEYWORD_STRONG` (default **3**),
  `POP_AGENT_SKILL_ROUTER_ACTIVE_KEYWORD_MIN` (default **3**, never above the
  strong bar) and `POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_Z` (default **0**,
  −10 to 10): the keyword legs of the active cut described below;
- `POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_ALONE_SIMILARITY` (default **0.15**,
  −1 to 1, or `off`) and `POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_ALONE_Z`
  (default **1**, 0 to 10): the meaning-alone leg. Decimals are accepted;
- `POP_AGENT_SKILL_ROUTER_MODEL_CACHE`, required absolute existing pinned-model
  cache when either mode is enabled. Downloads are disabled. No owner path is built in.

### Active mode

The owner's rule for the cut (2026-11-27) is **recall first**: a needed skill
that does not arrive costs more than an unneeded one that does. The baseline
is not a perfect selection but every skill on every turn.

Active asks the library for every skill it considers relevant (explicit
`strategy: { type: 'relevant' }` with diagnostics), which also keeps its rule
that an entirely social message selects nothing. The library's own gates are
opened at initialization exactly as far as Pop's cut can reach, so no
candidate is discarded before Pop judges it. Pop then applies its cut to each
candidate's signals, in the library's ranked order, and injects at most the
active limit. A candidate passes on any of:

- a lexical score at or above the strong keyword bar;
- a lexical score at or above the minimum keyword bar **and** a similarity
  z-score at or above the semantic bar. With the default equal keyword bars
  this leg is inert; raising the strong bar above the minimum turns it into
  "a weak keyword match needs the meaning to agree";
- unless the meaning-alone leg is `off`, a similarity and a z-score at or
  above its two bars, with no shared keyword required.

The defaults are one uncommon shared keyword (lexical 3), or meaning alone at
similarity 0.15 and z 1, with a limit of twenty. Recall first does not mean any
shared word: with triggers in the owner's language in the vault, candidates
sharing only a common word (lexical 1 to 3) were noise throughout when read by
hand. The meaning-alone bars are deliberately low, because a candidate now
costs a few hundred bytes once. Measured on the gold pairs with the ten
previous messages as context, this cut finds the right skill 91% of the time
and 87% on a conversation's first message; without any cut the ceiling at
twenty is 95%. An empty selection is a legitimate answer and is never
replaced by the shared router's or by all skills.

The shared router takes the turn (`fallback: "legacy"` in the diagnostic)
whenever the candidate is not ready, busy, stale against the vault revision
before or after the query, over the input limit, returned a warning, named an
unknown, duplicate, pinned or disabled skill or more than the limit, failed, or
did not answer within **two seconds**. The wait is bounded without abandoning
the child: it stays owned until it actually finishes, turns arriving meanwhile
fall back as `busy`, and an answer that arrives after chat stopped waiting is
neither injected nor reported as routed. The failure breaker is the shadow
one: a 60-second cooldown, one further attempt, then the shared router until
restart.

The shared selection runs only once that fallback is committed; it is never
raced speculatively. Usage is not counted by routing at all; see *Announcing skills to the model*. The shared service keeps the vector
index current off the reply path, because the distiller dedups against it.
Every active event carries the cut in force. An injected turn emits `routed`
with the candidate slugs, counts, byte sizes and query time; active mode emits no `compared` events and does not log the
shared router's selection. Rollback is `shadow` or `off` plus a restart.

Invalid configuration makes the experiment unavailable, not chat unavailable.
Off creates no candidate, projection, timer, model or cache. The fake engine
also does not activate the experiment. Changing configuration does not itself
restart or deploy a running service.

Only enabled, unpinned active skills enter a private static128 version-2 projection under
`dataDir/skill-router-shadow-static128-v2`; archived skills never enter it. Original vault
files and legacy vectors are untouched. Each original slug maps deterministically
to `p-` plus 40 hexadecimal SHA-256 characters. The official description is the
complete `${name}. ${description}. ${whenToUse}` string, preserving original
routing names even when they do not satisfy official name syntax. Original slug
and source are metadata. Bodies remain byte-identical, but comparisons use the
original snapshot bodies, never library front matter. A combined description
exceeding 1,024 Unicode characters invalidates the **entire experiment revision**;
there is no truncation, synthesized semantic tag or partial-vault comparison.

Projection directories are 0700, files 0600; symlinks are rejected. Publishing a
complete projection uses a same-parent atomic rename. Retention is one projection
and one revision's vector cache, plus bounded temporary staging. The vector cache
is outside the projection and separate from Pop's memory/dedup embeddings. The
library pins `sentence-transformers/static-similarity-mrl-multilingual-v1`
revision `b68f4122911bcffcd6e1f695f2d99cd6788972d8`, physical prefix128 int8
(`prefix128-int8-v1`), using `@huggingface/tokenizers@0.2.0`, not E5/ONNX.
The complete offline bundle is required at
`MODEL_CACHE/sentence-transformers/static-similarity-mrl-multilingual-v1/b68f4122911bcffcd6e1f695f2d99cd6788972d8/prefix128-int8-v1/`:
`tokenizer.json`, `table.i8`, `scales.f32`. The package verifies pinned sizes and
SHA-256 before model use. There are no downloads, repair or conversion in Pop's
shadow mode. Preseed a separately verified bundle; never reuse Pop's `models/`,
skills, or either shadow projection tree as the model cache. Old E5 shadow caches
are neither reused nor deleted automatically.
Admission bounds are 2,000 eligible skills, 16 MiB aggregate projected input,
512 KiB original body per skill and 32,768 input characters. Stat-only revision
checks are bounded to 20,000 entries/32 levels and include in-process publication
visibility changes; they do not hash large bodies on every chat turn. Revision
checks surround snapshot capture, admission and inference. Edits, removal,
pinning, disabling and archiving discard stale comparisons.

One isolated fork owns candidate initialization, projection I/O, static128 tokenization
and inference. It has no inherited provider credentials or library
stdout/stderr. A stable revision reuses its candidate. Shadow submission never
awaits initialization/inference from chat; busy/notready submissions are skipped,
not queued. Startup initialization is background and limited to 60 seconds;
queries are limited to 15 seconds. Timeout kills the process and waits for actual
exit before replacement, rather than treating a rejected Promise as cancellation.
Idle close attempts disposal for one second before SIGKILL. Teardown is bounded
to five seconds; failure disables replacement. Failure cooldown is 60 seconds,
with at most one subsequent attempt, admitted by a later turn; restart is needed
after the second failure. Shutdown owns and closes the child. These limits are
not a promise of a native-memory ceiling (the 256 MiB V8 heap does not bound total process RSS).

Local diagnostics contain UTC timestamp, unique event ID, per-submission comparison ID,
mode, K, revision, exact package version/tarball SHA-256 and model-fingerprint
SHA-256 (manifest in `vendor/`), sanitized status/reason, timings, eligible and
selected counts, original slug sets, intersection and both directional differences,
overlap count, original routing-metadata UTF-8 bytes (sum of
`${name}. ${description}. ${whenToUse}` for eligible/legacy/candidate sets),
original body UTF-8 bytes and exact
bridge-envelope UTF-8 bytes. They contain no prompts, bodies, paths or exception
text. Candidate warnings invalidate the comparison, not chat. Diagnostic callbacks run on a later macrotask; thrown or rejected
callbacks are swallowed. Divergence is **not** labeled false positive/negative or
answer-quality evidence. No candidate usage is booked and no telemetry is sent.

The unpublished library tarball, MIT license and exact commit/SHA-256/SRI manifest
are tracked in `vendor/`, with a local dependency and lockfile integrity. Source
bundles include it through Git; runtime packages explicitly retain `vendor/`.
Do not copy research corpora, model artifacts or caches into Git.

### Shadow never injects

Shadow mode cannot enable candidate injection: it has no code path from a
candidate result to the bridge. Quality regressions in active mode are not
detected automatically and require the manual rollback above.

Diagnostics in both modes use the existing console logging sink with prefix
`pop skill shadow: ` followed by JSON. On the systemd server, stdout goes to the
journal (use the actual server unit name on your installation). Inspect, for example:

```sh
journalctl -u pop-agent-service --since today -o cat | sed -n 's/^pop skill shadow: //p' | jq 'select(.status == "compared") | {timestamp,modelFingerprint,k,legacyOnlySlugs,candidateOnlySlugs,legacyMetadataBytes,candidateMetadataBytes,legacyEnvelopeBytes,candidateEnvelopeBytes,queryMs}'
```

Existing journald retention and rotation apply, not a separate infinite file.
Check `systemd-analyze cat-config systemd/journald.conf` and
`journalctl --disk-usage` for the host's configured limits and current usage.
Set any owner-approved retention limit through the host's journald policy
(e.g. `MaxRetentionSec=7day`); that setting affects other journal consumers too.
No new log file, dashboard or service is introduced. Events without
a completed comparison deliberately omit selected sets and byte/duration fields
that were not measured. Busy/notready/stale/error reasons are not false negatives.
Only enabled shadow on an installed reviewed build produces real comparison logs;
staging/test evidence must not be presented as production observations.


### Configuration and rollback runbook (not activation authorization)

On a reviewed build and **only after separate owner approval**, configure the
server's existing environment file or service override, with an independently
prepared model-cache directory readable by the service account:

```ini
POP_AGENT_SKILL_ROUTER_MODE=shadow
POP_AGENT_SKILL_ROUTER_K=20
POP_AGENT_SKILL_ROUTER_MODEL_CACHE=/absolute/private/static128-model-cache
```

For active mode set `POP_AGENT_SKILL_ROUTER_MODE=active` and, optionally,
`POP_AGENT_SKILL_ROUTER_ACTIVE_LIMIT`. Confirm a `ready` event with
`"mode":"active"`, then `routed` events on real turns; events carrying
`"fallback":"legacy"` name the reason that turn used the shared router.

For systemd `Environment=` overrides, prefix each assignment accordingly. Use
`systemctl cat <server-unit>` to locate the actual environment source. A later
owner-authorized restart applies changes; this patch performs no service changes.
Confirm a `ready` event and matching version/fingerprint, then inspect `compared`
events. `busy`, `notready`, `stale`, `warning`, `input-limit`, `invalidprojection`,
`model-unavailable`, `mapping`, `init-timeout`, `query-timeout`, `init-error`,
`query-error`, `close-error`, `error` and `invalid-config` are sanitized statuses,
not relevance verdicts. Missing/corrupt models and failure cooldown require no
chat fallback because legacy routing never stopped.

Rollback: set `POP_AGENT_SKILL_ROUTER_MODE=off` (or remove the shadow variables)
and use the normal owner-authorized restart. Legacy injection/accounting is
unchanged in either mode. While the server is stopped, the owner may remove
only `dataDir/skill-router-shadow-static128-v2` to clear projections/vectors;
this contains private skill copies. The separately prepared model cache may be
retained or removed independently. Do not remove the original vault, `models/`,
legacy database vectors, or another process's live cache. Off does not read,
clean up or download any shadow artifacts. Journal entries expire under the
host retention policy, not by deleting the projection.
