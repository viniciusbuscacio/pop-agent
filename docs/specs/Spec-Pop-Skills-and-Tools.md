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
eligibility → taint check → isolated creator → parse/schema
→ deterministic policy → secret scrub → normalization → dedup
→ router round trip (one trigger rewrite) → review envelope/hash
→ isolated reviewer → final validation
→ recoverable publication → immediate vector indexing
```

Creator output is marker-delimited Markdown, not JSON, and contains stable
source-message evidence IDs. At most five candidates are accepted. Candidates
must describe a complete, reusable procedure with a credible future trigger
for this owner; one-off fixes already landed in product code are not reusable by
default.

An automatic skill is written in the language of the conversation it came
from: name, description, `whenToUse` and body. The creator declares that
language as a two- or three-letter code and it is stored in the skill's front
matter (`language: pt`), surviving edits, toggles and restores that do not
name one. When the language is not English, `whenToUse` ends with `English:`
and the same triggers in English (`… English: study French, correct an
exercise.`), on one line under 450 characters, because technical words are
typed in English whatever the sentence around them. The earlier contract was
English prose with owner-language triggers appended; on the vault measured on
2026-11-27 every distilled skill was English, the owner wrote in Portuguese,
and he could neither find nor comfortably read them.

No language is rejected. The deterministic injection patterns read English
and Portuguese only, so a skill published in any other language was judged by
the reviewer model alone, and the journal records that
(`language=de has no deterministic injection coverage`). The reviewer stays
mandatory for every language.

Before review, the real router is asked whether chat would have found the
candidate. A second router process, with its own directory under the data
directory (`skill-router-roundtrip`), indexes the routable vault plus the
candidate and replays up to eight of the owner's turns from the source window
as chat would have sent them: the message, the earlier ones as history, the
conversation title as related text. The question is stricter than chat's:
the candidate must match by keyword (chat's cut without its meaning-alone
leg) and be among the first five. Chat's own cut admits up to twenty skills on
meaning alone and proves little; on 75 source conversations of a real vault
(2026-11-28) it also selected a skill from an unrelated conversation 39% of
the time, where the stricter question kept 73 of the 75 real pairs and let 6%
of unrelated ones through. One turn finding the candidate is enough. When none does, the creator is
asked once to rewrite only the `whenToUse` line from the owner's own words;
the rewrite passes policy, scrub and dedup again and the router is asked
again. A candidate still not found is not published and its result is
`unreachable`; the window advances and the attempt stays in the history. A
router that cannot be asked (missing model, crash, timeout) holds nothing
back.

Owner-uploaded skills may use any language. Deterministic policy normalizes Unicode, removes zero-width text,
enforces schema/size limits, blocks instruction-override/future-agent patterns
and scrubs credentials. A deterministic veto cannot be rewritten or rescued by
a model.

## Deduplication, review and publication

Dedup requires both semantic similarity (currently cosine ≥ 0.75 on the
router's static128 model) and lexical vocabulary overlap (currently ≥ 0.25),
plus exact/rewording checks. Until 0.4.6 the cosine was E5's (≥ 0.88), a
different model from the one that routes; one model now answers both "does
this already exist" and "would this be selected". Measured 2026-11-28 on a
real vault of 60 skills in English and in Portuguese: 3,600 pairs of distinct
skills never exceeded 0.731, the 44 pairs that are one skill in two languages
never fell below 0.848, and 0.75 with the overlap bar merged none of the
former and recognised all of the latter. Rewordings of one skill produced by
different conversations were not available to measure. The complete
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

The router reads a message in its conversation. It is given the message, the
owner's previous messages in the same conversation (most recent first, at most
nine, each bounded to 600 characters, the whole bounded to 6,000) and the
conversation's title once it is no longer a generic "Chat N". Only the owner's
messages are read.

The title is kept worth searching by. The service model names a conversation
after the owner's third turn and again after the tenth, the twentieth and
every ten after that, from its most recent messages; it is shown the current
name and asked to keep it unless the subject has moved on. Each naming point
is answered once, whether the title changed or was kept, and if its run
failed the next two turns may answer for it. A name the owner chose is never
changed. The library weighs them: the message counts ten and each
earlier one a point less; the weighted conversation, the message alone and the
title are three searches whose rankings are interleaved, so a change of
subject is not outvoted by the conversation it left and a message that names
nothing still finds its subject. Gluing the history into one string, as 0.4.0
did, let old messages outvote the new one.

Measured through the shipped library: on 60 hand-labelled production pairs
the expected skill was available for 68% of messages before and 82% after, at
3.4 extra announcements per message instead of 2.2; on 298 pairs derived from
distillation history, 87% before and 92% after. The labelled sample is small
and single-reviewer; these are tendencies on one owner's data.

### Built-in skills in the owner's language

The router matches words and the built-ins ship in English, so for an owner
writing another language they were close to unreachable: in the labelled
sample 58 of 60 expected skills were built-ins and 23 of 25 misses were
theirs. A built-in file cannot be edited in place without freezing it at that
version, so owner-language triggers live in `skill-triggers.json` in the data
directory:

```json
{ "language": "pt", "triggers": { "web-research": "pesquisar na internet, buscar preços" } }
```

Each entry is appended to that built-in's `whenToUse` as routing text only;
the stored skill is untouched. Entries for skills that are not built-ins are
ignored, since the owner edits those in place. The file is untrusted input: at
most 64 KiB and 200 entries, each collapsed to one line of at most 400
characters and dropped if the sanitizer rates it above low risk. A missing or
malformed file adds nothing and is never an error. A change to the file
changes the vault revision, so the router reloads and the affected skills are
announced again. With triggers for the nine built-ins, the labelled sample
rises from 82% to 87%.

The server writes the file itself. The language the owner writes in is the
`ownerLanguage` setting when he chose one (a two- or three-letter code;
empty, the default, means "infer it"), otherwise what his conversations say,
otherwise English. Inference counts function words of English, Portuguese,
Spanish, French, German and Italian in the owner's side of the 25 most recent
conversations, ignoring pasted code and links; it answers only with at least
25 such words and a 1.25 lead over the runner-up, and is refreshed every six
hours. Settings shows the inferred language as the automatic choice and lets
the owner correct it; `GET /v1/settings` carries it as the read-only
`detectedOwnerLanguage`.

An hourly maintenance job compares the routable built-ins (not pinned, not
disabled) with the file. For an English-writing owner it does nothing. When a
built-in has no entry, the service model is asked once for triggers for the
missing ones in the owner's language, from their name, description and
`whenToUse`; each answer line is bounded and sanitized like any entry, and the
file is replaced atomically with its `language`. Entries already present are
kept, since they may be the owner's own; a hand-written file without a
`language` is adopted as being in the owner's. Entries are regenerated only
when the file names a language other than the owner's current one. A failed or
unusable answer leaves the file as it was and is tried again on the next run.

The router ignores function words when matching keywords. With skills written
in the owner's language, words such as "não", "isso" and "está" appear on both
sides of the match; the vendored library (0.1.0-dev.2) ignores the common ones
of English and Portuguese. Measured on 75 source conversations of a real vault
with its 44 automatic skills rewritten in Portuguese, the skill of the
conversation was selected in 74 either way, and a skill of an unrelated
conversation matched by keyword in 85 of 177 pairs before the longer list and
59 with it (57 with the English skills).

A use is the model opening a skill: `skill_read` records it. Routing and
announcing record nothing, so a skill offered on every turn no longer looks
used. A failing usage write never fails the read. Each turn logs
`pop skills announced: chat=… routed=N new=M <slugs>`.

## The Skill Router

There is **one** router: the vendored `@viniciusbuscacio/skill-router` library
with its static128 model, run in an isolated child process. It is on wherever
the real engine runs. The scripted engine does not start it. The selection the
server used to compute itself (keyword overlap fused with E5 similarity) and
the comparison ("shadow") mode that ran the two side by side are removed; the
router is the sole source of the skills a turn announces.

Nothing is operator configuration. There are no environment variables for
mode, limit, cut or model path, and no setting in the UI: the owner's rule is
that the router has to be good as shipped. The model ships in the repository
at `vendor/static128-model`, with its Apache-2.0 license and modification
notice, so every checkout, source bundle and runtime archive carries it and
nothing is downloaded. A checkout without the bundle leaves the router off,
logs `model-unavailable` once, and chat is unaffected. The library verifies
each file's size and SHA-256 before use, and a test checks the bundle against
the manifest in `vendor/`.

### Selection

The router asks the library for every skill it considers relevant (explicit
`strategy: { type: 'relevant' }` with diagnostics), which keeps the library's
rule that an entirely social message selects nothing. The library's own gates
are opened at initialization exactly as far as Pop's cut can reach, so no
candidate is discarded before Pop judges it. Pop then applies its cut to each
candidate's signals, in the library's ranked order, and returns at most the
limit. A candidate passes on any of:

- a lexical score at or above the strong keyword bar;
- a lexical score at or above the minimum keyword bar **and** a similarity
  z-score at or above the semantic bar (inert while the two keyword bars are
  equal, as shipped);
- a similarity and a z-score at or above the two meaning-alone bars, with no
  shared keyword required.

Shipped values, fixed in `domain/skills/hybrid-cut.ts` with their
measurements: keyword bars 3 and 3 (one uncommon shared word), meaning alone
at similarity 0.15 and z 1, limit 20. The owner's rule is **recall first**: a
needed skill that does not arrive costs more than an unneeded one that does,
and the alternative is every skill on every turn. Recall first does not mean
any shared word: with triggers in the owner's language in the vault,
candidates sharing only a common word (lexical 1 to 3) were noise throughout
when read by hand. On 275 real message-to-skill pairs, read with the ten
previous messages, this cut finds the right skill 91% of the time and 87% on a
conversation's first message; with no cut the ceiling at twenty is 95%. An
empty selection is a legitimate answer.

### When the router cannot answer

A turn announces nothing, and logs why with `fallback: "none"`, when the
router is still unavailable after the wait, the vault changed during the
query, the input exceeds the limit, the library returned a warning, it named
an unknown, duplicate, pinned or disabled skill or more than the limit, it
failed, or it did not answer within **two seconds**. The skills remain
reachable through `skills_list` and `skill_read`.

Because nothing stands behind the router, it does not give up cheaply:

- a router that is starting, restarting on a changed vault, or answering
  another conversation is waited for, up to the same two seconds, instead of
  costing the turn. A query takes milliseconds and a start about a second;
- a failure starts a cooldown and does not end the router. The cooldown
  doubles from one minute to five and a successful start resets it;
- only a child whose exit could not be confirmed is never replaced, since two
  must not run at once; that state lasts until restart;
- the wait is bounded without abandoning the child: it stays owned until it
  actually finishes, and an answer that arrives after chat stopped waiting is
  neither announced nor reported.

The server also keeps a vector per skill (active and archived) current off
the reply path, from the router's own model: a short-lived router process
with its own directory (`skill-router-embed`) embeds the texts and exits.
That index is not used for routing; the distiller dedups against it. Stored
vectors of another length (the E5 ones from before 0.4.6) are dropped and
recomputed. E5 remains for semantic memory only.

### Projection, process and diagnostics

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
The complete bundle ships at
`vendor/static128-model/sentence-transformers/static-similarity-mrl-multilingual-v1/b68f4122911bcffcd6e1f695f2d99cd6788972d8/prefix128-int8-v1/`:
`tokenizer.json`, `table.i8`, `scales.f32`. The package verifies pinned sizes and
SHA-256 before model use. There are no downloads, repair or conversion at
runtime. The bundle is read in place and never written to.
Admission bounds are 2,000 eligible skills, 16 MiB aggregate projected input,
512 KiB original body per skill and 32,768 input characters. Stat-only revision
checks are bounded to 20,000 entries/32 levels and include in-process publication
visibility changes; they do not hash large bodies on every chat turn. Revision
checks surround snapshot capture, admission and inference. Edits, removal,
pinning, disabling and archiving discard stale comparisons.

One isolated fork owns initialization, projection I/O, static128 tokenization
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

Local diagnostics contain UTC timestamp, unique event ID, per-turn ID, mode,
limit, the cut in force, revision, exact package version/tarball SHA-256 and
model-fingerprint SHA-256 (manifest in `vendor/`), sanitized status/reason and
timings. A `routed` event adds the eligible count, the selected slugs and
count, their routing-metadata and body UTF-8 bytes, and the query time. They
contain no prompts, bodies, paths or exception text. Diagnostic callbacks run
on a later macrotask; thrown or rejected callbacks are swallowed. No telemetry
is sent.

The unpublished library tarball, MIT license and exact commit/SHA-256/SRI manifest
are tracked in `vendor/`, with a local dependency and lockfile integrity, beside
the prepared model bundle and its license notices. Source bundles include them
through Git; runtime packages explicitly retain `vendor/`. Do not copy research
corpora, upstream full-size model tensors or caches into Git.

Diagnostics use the existing console logging sink with prefix
`pop skill shadow: ` followed by JSON. On the systemd server, stdout goes to the
journal (use the actual server unit name on your installation). Inspect, for example:

```sh
journalctl -u pop-agent-service --since today -o cat | sed -n 's/^pop skill shadow: //p' | jq 'select(.status == "routed") | {timestamp,candidateCount,candidateSlugs,queryMs}'
```

Existing journald retention and rotation apply, not a separate infinite file.
Check `systemd-analyze cat-config systemd/journald.conf` and
`journalctl --disk-usage` for the host's configured limits and current usage.
Set any owner-approved retention limit through the host's journald policy
(e.g. `MaxRetentionSec=7day`); that setting affects other journal consumers too.
No new runtime log file, dashboard or service is introduced.

### Offline weekly metrics

An owner-invoked offline report may combine read-only user-row metadata with
bounded journal diagnostics through the existing operational analyzer. The
[weekly metrics tool](../skill-router-weekly.md) makes no model/network calls,
changes no routing behavior, and prepares but never activates an optional hourly
operator timer. It replaces fixed latest reports rather than accumulating hourly
archives, locks concurrent jobs and preserves previous reports on collection
failure. It does not read message bodies, secrets or tool output.

Operational event counts must not be presented as distinct message counts without
join evidence. Recorded clients and task-run chat membership do not prove human
or automated authorship of every user row. Retention gaps and empty journal
coverage remain explicit unknowns.

Classify operational statuses explicitly as success, failure, not-executed or
unknown, retaining raw counts. Historical `compared` is success, `notready` is
not-executed and `query-error` is failure; unknown statuses never become failures
because of IDs or fallback fields. Deduplicate failure attempts by comparison ID.
Mode must be explicit (active/shadow/unknown), never inferred from the log prefix.
Keep version/hash/mode groups separate. Operational comparability requires
observations in both windows with matching known modes and exact version/hash
identity sets; missing identity/mode prevents comparison with an explicit reason.
The human summary scopes operation to the latest timestamp-known active identity,
not lexical version order or historical mixed-mode aggregates. Missing identity
or latency remains unavailable. Show readable prose/tables, not raw JSON.


Quality requires explicit, verified manual turn labels bound to known message
IDs, chat IDs and dates. Alternative expected groups are covered by already
available context or new deliveries; unclassified and unevaluated data stay
unknown. No session heuristic or skill-read count is a relevance proxy. Report
sample sizes, denominator-zero nulls and manual sampling bias. Partial delivery
classification is shown as counts, not noise/pertinence percentages; JSON makes
partial counts and denominators explicit and leaves those percentages null.
Separate delivery-reviewed and necessity-reviewed message counts, and do not
claim whole-population delivery reach or global recall without evidence. Quality comparisons
require an explicitly shared review protocol, not merely the same label schema.


