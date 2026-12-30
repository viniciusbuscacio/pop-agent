# Changelog

## Unreleased

- Make `pop logout` remove the selected local login even when the server is
  unreachable or the TypeScript CLI and Node.js are not installed.

## 0.4.45 — 2026-12-13

- This release includes Windows Desktop only. macOS Desktop installers and update discovery are unavailable for this version.

- Identify Edge and Chrome side-panel sends. Optionally include the sending
  window's tab titles and active marker, captured once per chat message.

- Windows Desktop remembers whole-page zoom across relaunches and updates. Use
  Ctrl+plus/minus or Ctrl+wheel to zoom, and Ctrl+0 to return to 100%, without
  changing the Appearance font setting.

- Web and installed-app messages can tell Pop which browser family sent them,
  including Microsoft Edge, without sharing the browser version or active tab.

## 0.4.44 — 2026-12-13

- Compact the chat status strip to 16px at default text size.

## 0.4.43 — 2026-12-12

- Reduce the space below the message box while the on-screen keyboard is open.

## 0.4.42 — 2026-12-12

- Remove the visible divider above the chat composer without changing its spacing.

## 0.4.41 — 2026-12-12

- Remove the tinted background behind assistant replies in Carvão & Índigo.

## 0.4.40 — 2026-12-12

- Remove the chat computer picker. Turn on access in Settings → Devices to
  use a computer from this browser. Previous per-chat choices are ignored;
  messages already sent or queued keep their original route.

- Keep sent photos visible when the server confirms delivery and when chat
  history refreshes in the background. Queued previews use the server's current
  attachment, including edits made on another device.

## 0.4.39 — 2026-12-12

- Restore the macOS Desktop installers for Apple Silicon and Intel. This complete release includes CLI and Desktop 0.2.111 and retains the editable device-local palettes from 0.4.38.

## 0.4.38 — 2026-12-12

Windows-first release with CLI and Windows Desktop 0.2.110; no macOS Desktop installer in this release. When upgrading from the last published release, incoming A2A peers must be paired individually.

- Separate the current device from PLA computers in Settings. Choose a computer per chat across clients without redirecting queued messages.

- Create device-local themes in Settings → Appearance. Duplicate a theme, edit
  its light and dark colors with contrast feedback, or exchange palette JSON.

- Allow explicit background-tab snapshots and scoped actions without activating the tab.
- Hide sidebar connection details behind an options menu and remember independent panel zoom.
- Edge sidebar prototype: resume the last active chat, use the official balloon icon, and reuse an explicitly approved browser connection.

- Add the selectable Carvão & Índigo theme with charcoal surfaces and indigo chat bubbles, in dark and light modes.

- Add a private unpacked Edge sidebar launcher example for opening an owner’s
  Pop PWA or chat without site permissions. No installed client or server change.

## 0.4.37 — 2026-12-12
Complete build with CLI and Desktop 0.2.109 for the updated shared contracts.

- Restore the selected computer’s local tools when returning to a conversation after a server-only or A2A message.

- Pair incoming A2A agents with individual names and keys. Incoming chats show
  the verified pairing name, and each key can access only that peer’s tasks and
  contexts. The migration deletes the old shared key; each caller must be paired again.

## 0.4.36 — 2026-12-10

Server and web; client components stay at 0.2.108. Prepared for local production installation, not GitHub publication.

- A pasted image is attached once. The clipboard offers one screenshot through
  two views whose timestamps can differ by a millisecond, and the composer
  took them for two files, most often on Windows.

## 0.4.35 — 2026-12-10

Server only; client components stay at 0.2.108. Prepared for local production installation, not GitHub publication.

- Local tools run in the connected computer's own directory again. With pi
  1.8.0 every `local_bash` call failed with `spawn /bin/sh ENOENT`, and relative
  paths in the other local tools resolved against the server workspace.

## 0.4.34 — 2026-12-10

Server, web and client; CLI, Desktop and setup advance to 0.2.108. Prepared for local production installation, not GitHub publication.

- Pop Local Access no longer drops the computer, and the command it was running,
  because one long-poll request failed to connect. The request is repeated for
  up to 30 seconds before the connection is given up.
- A computer that fell back to HTTPS long polling returns to WebSocket on its
  own once the upgrade works again, instead of staying on the fallback until
  Pop Local Access is restarted.
- A computer whose connection the server already removed is told to connect
  again, not to sign in again.
- The server journal records the transport on attach and the reason on detach.

## 0.4.33 — 2026-12-06

Server and web; client components stay at 0.2.107.

- README describes voice calls, voice notes with optional OpenAI transcription,
  working through a lost connection, themes, the Files grid and the current
  Skill Router, with what each sends to OpenAI.

- Upgrade pi to 1.8.0 so subscription catalogs include GPT-6.2 Astra; preserve Codex failover evidence and read-only Copilot policy handling in bundled and validated isolated runtimes. Fix candidate validation with hoisted dependencies.
- Reduce the default voice-call end-of-turn silence from 3 seconds to 2 seconds.
- Settings → Voice chooses how long a voice call waits in silence before
  sending what was said: 1, 2, 3 or 4 seconds.

## 0.4.32 — 2026-12-04

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- During a voice call the microphone stays closed for the whole answer,
  including the silences while a task works, so a remark made to someone else
  no longer becomes a message.
- The call's Mute control shows Unmute while the microphone is closed for an
  answer. Unmute makes the voice go quiet and listens, without cancelling the
  task; Stop still cancels it.

## 0.4.31 — 2026-12-03

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls wait for 3 seconds of silence before treating what was said as
  finished, and join what is said after a pause to think into one message.
- The call no longer says "one moment" while a task works.
- A call may last 2 hours instead of 30 minutes.
- The screen is kept on more reliably during a call: the request is repeated
  whenever the system released it.
- Where the browser allows it, the device holds one second of audio before
  playing it, to smooth over an unstable network.

## 0.4.30 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- A voice call survives a lost connection, such as a lift or a change of
  network: the bar shows "Reconnecting…" and the same call comes back when the
  network does, for up to a minute, instead of ending after 8 seconds.

## 0.4.29 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- The ring of a voice call is more digital: four short, high notes going up
  and back that fade away, instead of two held low pulses.

## 0.4.28 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls sound like calls: a soft ring while connecting, two rising notes
  when connected and two falling notes when the call ends. The "On a call"
  badge now pulses with a coloured background so a live microphone is easy to
  notice.

## 0.4.27 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Files can show a folder as a grid: images get real thumbnails, a folder
  wears one of its own pictures, and the viewer walks to the previous and next
  image with buttons or the arrow keys. The list stays the default; the grid
  is remembered per device. Thumbnails are made on the server, so the grid
  never downloads the originals.

- Voice calls say "one moment" far less: only when nothing at all has been
  said for a spoken request after eight seconds, and never after the model
  has already announced what it is doing.

## 0.4.26 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Pop Agent knows which theme and mode the device you are writing from is
  using, and can change them there when asked ("switch to Graphite", "use the
  light mode"). Only that device changes; nothing is stored on the server.

## 0.4.25 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Themes. Settings → Appearance now has a Theme next to the Mode: Pop (the
  look so far), Graphite (neutral greys, no accent colour), Clay (warm paper
  and terracotta), Midnight (true black) and Forest. Each has a light and a
  dark version, so System, Light and Dark work with all of them. The choice is
  remembered per device, and the phone's status bar follows the theme.

## 0.4.24 — 2026-12-02

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls speak the answer while it is written, sentence by sentence. What
  the model says before using a tool ("let me check your files") is heard
  before the tool runs, and a long answer starts with its first sentence
  instead of after its last. Code blocks and tables are still never read.

## 0.4.23 — 2026-12-01

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls are half-duplex: while Pop Agent speaks the microphone is
  closed, so breathing, noise and the answer's own echo can no longer cut it
  short or come back as a message. Stop interrupts: it silences the voice and
  cancels the run. Interrupting by talking over the answer is gone.

## 0.4.22 — 2026-12-01

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls are interrupted by words, not by sound. When breathing, a cough
  or "hmm" cuts off an answer, it is spoken again from the sentence it was in,
  and the sound does not become a message; two words, or a single "para",
  "espera", "chega", "stop" and the like, silence it for good.
- Attach, Record a voice note and Start a voice call show a small icon in the
  chat's Add menu, and "Attach a file/photo" is spelled correctly.

## 0.4.21 — 2026-12-01

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls wait for the end of the sentence instead of the first pause,
  ignore noise transcribed in another alphabet, and say "one moment" when an
  answer takes more than four seconds. The call bar shows a slowly pulsing
  phone while the microphone is live, and Usage now shows an estimated price
  for each call.

## 0.4.20 — 2026-12-01

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- Voice calls with Pop Agent over WebRTC. Start a voice call in the chat's Add
  menu opens a live call: what you say is transcribed and sent as a normal
  message, and the answer is spoken back. The conversation keeps its own
  model, memory, skills, tools and Plan Mode; OpenAI Realtime only hears and
  speaks, with no tools and no answers of its own. The OpenAI key stays on the
  server. Hanging up ends the audio and never cancels accepted work. Off until
  "Voice calls" is allowed on the OpenAI provider; calls end after 30 minutes
  or 5 idle minutes.

## 0.4.19 — 2026-11-30

Server and web; client components stay at 0.2.107. Prepared for local production installation, not GitHub publication.

- New chat opens immediately both online and offline, without waiting for the
  server. Background adoption keeps the same conversation ID; sends and chat
  mutations wait for adoption, and delayed responses cannot undo newer chat
  events or repopulate a signed-out session. Failed adoption keeps the local
  conversation, with a retry notice for server refusals.

- Correct offline Skill Router reports: explicit historical status/mode classes,
  conservative exact-package comparison, latest active-package operation, and a
  concise Portuguese summary with partial-review counts instead of misleading
  percentages. No routing, label, instrumentation or activation changes.

- Add opt-in offline weekly Skill Router metrics with read-only database metadata,
  bounded journal analysis, explicitly reviewed quality labels and an hourly
  systemd timer template. No model calls, routing changes or automatic activation.

## 0.4.18 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- A message saved while the server is unreachable now keeps trying for two days instead of five minutes, so a flight no longer leaves a row of messages to resend one by one. Attempts are spaced out as the outage lasts (up to a minute after five minutes, up to five minutes after an hour), nothing is attempted while the device has no network, and the network returning or the app coming back to the front retries at once.
- A message that is still waiting can be discarded: once it is trying to reconnect it shows "Saved on this device." with Discard.
- The "server offline" banner still appears after five minutes; it no longer has anything to do with when messages stop.

## 0.4.17 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Tapping something that needs the server while it is unreachable now says "Server offline" instead of doing nothing.

## 0.4.16 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- New chat works without the server: the conversation starts on the device, you can write in it at once, and the server adopts it (same conversation, numbered like any other) when it answers. Its messages wait in the outbox like any others.
- While a message is on its way, Working…, Trying to reconnect… and Connected appear in the chat's usual status line above the composer, not under the message. Only a message that stopped (not sent after five minutes, or refused) says so under itself, with Resend and Discard.
- Conversations in the list can be opened while the server is unreachable.

## 0.4.15 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Messages no longer depend on the connection at the moment you press Send. Text, photos and voice notes in an existing conversation are saved on the device first and delivered as soon as the server answers, in order, without duplicates: every send carries an ID the server remembers, so a retry of an accepted message returns the original receipt.
- No offline alert while this happens: the message shows the usual Working… indicator, "Trying to reconnect…" after 15 seconds without the server, "Connected" when it is back, and only after five minutes "Server offline. This message was not sent." with Resend (and Discard). The "Server reconnecting…" banner and "Back online." follow the same five-minute delay.
- A voice note recorded offline keeps its audio on the device and is transcribed when the server is reachable; a failed transcription no longer loses the recording.
- Unsent messages survive reload, closing the app and an expired session, and are sent after the next sign-in. Your own Sign out discards them.
- A device that cannot store messages locally sends them the direct way, as before.
- While the server is unreachable, writing, attaching, recording and sending stay available; actions that need the server (new conversation, model change, commands, Stop) say so and keep the draft.
- Limits: delivery runs while the app is open (iOS does not let a closed web app send), and a new conversation still needs the server.

## 0.4.14 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Settings on a wide screen no longer has a third, page-level scrollbar that led into empty space: only the index and the open section scroll.
- The chat list shows the last message as plain words instead of raw Markdown (asterisks, backticks, table pipes), and no longer carries whole messages to the browser for it.
- Counts read naturally: "1 file", "2 files", "1 day left" instead of "file(s)" and "day(s)".
- The row menus of folders, files and skills are announced as "Folder options", "File options" and "Skill options" instead of "Conversation options".

## 0.4.13 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Settings sub-screens (provider add/edit/sign-in, Connect a computer) are now part of the address, so reload and the browser's Back keep the place. They share one heading, and the header Back closes the sub-screen first on wide screens too instead of leaving Settings.
- Results are reported the same way everywhere and beside the control that caused them: provider test/save failures, update failures and a failed voice model install are now shown as errors; a failed notifications change is no longer silent; the result of "Sign out other devices" no longer appears inside the password form.
- Disconnecting a subscription in the provider editor now asks for confirmation, like Delete on its card.
- Voice shows the whisper model choice only while the server engine is selected.
- The provider card's on/off switch is the same control as every other Settings switch.
- Removed an unused skills screen from Settings and moved the remaining hard-coded Settings texts into the string catalogue.
- About now shows the pi agent version actually running instead of the one bundled with the build. The Server screen shows the server's clock in the server's own time zone, and Storage uses the same size units as Server (GiB/MiB).

## 0.4.12 — 2026-11-29

Web only; client components stay at 0.2.107. Built and installed locally, not published.

- Settings on a wide screen: the section list on the left and the open section on the right now scroll independently, and the header stays in place.
- "Allow use as" for the OpenAI API key moved from the provider card into its Edit screen, as switches saved with Save and discarded with Cancel. The card shows a read-only "Used for" line. A key being added while another provider is configured starts with Chat model off.

## 0.4.11 — 2026-11-29

Web only; client components stay at 0.2.107. Built and installed locally, not published.

- A voice note now appears in the chat the moment it is sent, with the usual Working indicator while its words are worked out, instead of a "Transcribing…" box in the composer. The composer is free for the next message meanwhile; if transcription fails, what was typed comes back.

## 0.4.10 — 2026-11-29

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- A voice note now appears in the chat as a voice note: a small player with play/pause, a seek bar and the time, so the recording can be heard again, and a down arrow that opens the transcript. The agent still receives only the transcript; the recording is kept for playback and is not archived to Files, written to the workspace or sent to a model. Attached audio files get the same bubble. Voice notes sent before this version stay as text.
- While recording, the composer shows Discard recording and Send voice note instead of a Stop button.

## 0.4.9 — 2026-11-28

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Log every voice transcription with its engine, model, format, size, elapsed time and, when the engine reports them, audio duration and tokens, plus the estimated price. The audio and the words are never logged. Cloud transcriptions are also recorded in Usage with their estimated cost.

## 0.4.8 — 2026-11-28

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Add "Allow use as" to the OpenAI API key provider card: Chat model (LLM), Audio transcription and Audio calls (shown, not available yet). Voice notes go to OpenAI only after Audio transcription is allowed there; the OpenAI choice in Settings → Voice is unavailable until then.
- The refresh failure notice now names what could not be read (Files, a chat by title, a settings resource) instead of only "Some data could not be refreshed".
- A first OpenAI API key added while another provider already answers is no longer switched on for chat automatically, so a key added for audio does not become a paid chat fallback. An existing key keeps its current state.

## 0.4.7 — 2026-11-28

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Add OpenAI as an optional, faster voice transcription engine (Settings → Voice → Voice processing). Whisper on the server stays the default and nothing changes for an existing installation until the owner switches. With OpenAI selected, voice notes and attached audio files are sent to OpenAI (`gpt-transcribe`) using the OpenAI API key; the ChatGPT subscription sign-in does not cover it, and the chat model is unaffected. There is no automatic fallback between the two engines.

## 0.4.6 — 2026-11-28

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Recognise a duplicate skill with the Skill Router's own model instead of E5, so "already exists" and "would be selected" share one idea of similarity. The threshold moves from 0.88 (E5) to 0.75 (static128), with the vocabulary bar unchanged; stored skill vectors are recomputed on first start. E5 remains for semantic memory.
- Vendor `@viniciusbuscacio/skill-router` 0.1.0-dev.3, which adds `router.embed(texts)`.

## 0.4.5 — 2026-11-28

Server and web; client components stay at 0.2.107. Built and installed locally, not published.

- Infer the language the owner writes in from recent conversations and show it in Settings → Auto-Skills, where it can be corrected. English is the default when the conversations do not say.
- Write the owner-language triggers for built-in skills automatically. `skill-triggers.json` is filled by the service model for built-ins that have no entry; entries already there are kept. Nothing is written for an owner who writes English.
- Vendor `@viniciusbuscacio/skill-router` 0.1.0-dev.2, which ignores more English and Portuguese function words when matching keywords.

## 0.4.4 — 2026-11-28

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Write automatic skills in the language of the conversation they came from, instead of English with translated triggers. The language is stored in the skill file (`language: pt`); a skill that is not in English also carries English triggers.
- Stop rejecting automatic skills for not being English. A skill in a language the deterministic injection patterns do not read (anything but English and Portuguese) is still reviewed by the model, and the journal says so.
- Ask the real router, before publishing an automatic skill, whether the conversation that produced it would have found it. When it would not, the trigger line is rewritten once from the owner's own words; a skill still not found is not published and is recorded as `unreachable`.

## 0.4.3 — 2026-11-28

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Name a conversation again after the owner's tenth turn, the twentieth and every ten after that, not only after the third. The title is written from the most recent messages and kept when it still fits. A naming point whose run failed may be answered by the next two turns; a name chosen by hand is never changed. The title is now also what the Skill Router searches by, so a stale one cost routing as well as the sidebar.

## 0.4.2 — 2026-11-28

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Route a message in its conversation instead of as one glued string: the message weighs ten and each earlier one a point less, the message is also searched alone, and the conversation's title is searched on its own, with the three rankings interleaved. On 60 hand-labelled production pairs the expected skill was available for 68% of messages before and 82% after; on 298 pairs from distillation history, 87% and 92%.
- Vendor `@viniciusbuscacio/skill-router` 0.1.0-dev.1, which adds `history` and `related` to `route()`.
- Let built-in skills carry routing triggers in the owner's language through `skill-triggers.json` in the data directory, without editing the built-in files. Built-ins ship in English and were most of what a Portuguese-speaking owner's router missed.
- Remove the server's old skill selection code and its comparison diagnostics, unused since 0.4.1.

## 0.4.1 — 2026-11-27

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Make the static128 Skill Router the only router, on by default. The server's own keyword-and-E5 selection and the comparison mode that ran the two side by side are removed; when the router cannot answer, a turn announces nothing and skills stay reachable through `skills_list` and `skill_read`.
- Ship the router's model in the repository and in every release (`vendor/static128-model`, about 16.5 MB, Apache-2.0 with its notices). No download and no manual placement.
- Remove every router setting. The `POP_AGENT_SKILL_ROUTER_*` environment variables are no longer read; the limit and cut are the calibrated values in the code.
- Wait for a router that is starting or answering another conversation instead of skipping the turn, and recover from failures after a cooldown (one to five minutes) instead of staying off until restart.

## 0.4.0 — 2026-11-27

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Announce routed skills instead of injecting them. A turn now carries only the front matter of the skills the router selected, and the model loads a procedure with `skill_read` when it decides to use one. Bodies were prepended whole on every turn and stayed in the session; one measured conversation was 86% repeated skill bodies.
- Announce a skill once per conversation. What was already said is read from the session's own visible history, so compaction, forks, restarts and edited skills are handled without separate state.
- Route on the current message together with the owner's ten previous messages. On 275 real message-to-skill pairs this raised the share of right skills among the first twenty candidates from 75% to 95%.
- Count a use when the model opens a skill, not when the router offers one.
- Raise the active router's limit to twenty announced skills per turn and lower the meaning-alone bars to similarity 0.15 and z 1.

## 0.3.9 — 2026-11-27

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Raise the active router's default keyword bar from any shared word to one uncommon shared word (lexical 3). With triggers in the owner's language in the vault, matches on a common word alone were noise throughout; the meaning-alone leg and the limit of 8 are unchanged.
- Have the Auto-Skill creator write `whenToUse` triggers in the user's language as well as in English. Distilled skills were English-only, so for an owner writing in another language they shared no keyword with any message and could only be reached by the weaker semantic match. Name, description and body stay English.

## 0.3.8 — 2026-11-27

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Make the active skill router's default cut recall-first, per the owner's rule that a missing skill costs more than an extra one: any shared keyword selects, and meaning alone selects at similarity 0.25 and z 2 (`POP_AGENT_SKILL_ROUTER_ACTIVE_SEMANTIC_ALONE_SIMILARITY`, `…_SEMANTIC_ALONE_Z`, or `off`). The default limit rises from 5 to 8. The 0.3.7 precision-oriented cut remains available through the same settings.

## 0.3.7 — 2026-11-27

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Give the active skill router its own cut, reading keywords and meaning together: strong keyword overlap selects alone, a single shared keyword selects only when the similarity z-score agrees, and meaning alone never selects. The three bars are configurable (`POP_AGENT_SKILL_ROUTER_ACTIVE_KEYWORD_STRONG`, `…_KEYWORD_MIN`, `…_SEMANTIC_Z`; defaults 5, 4, 1). 0.3.6 used the library's default gates, where any shared word qualified and the semantic gate never fired on this model.

## 0.3.6 — 2026-11-27

Server-only; client components stay at 0.2.107. Built and installed locally, not published.

- Add an opt-in **active** mode for the independent static128 skill router (`POP_AGENT_SKILL_ROUTER_MODE=active`). It injects up to `POP_AGENT_SKILL_ROUTER_ACTIVE_LIMIT` (default 5) skills that clear the library's relevance gates, and none for social messages. The shared router takes any turn the candidate cannot answer within two seconds or cannot be trusted for. Usage is counted once, for the skills actually injected. Default remains off; shadow is unchanged.

## 0.3.5 — 2026-11-27

Server/web fixes on top of the 0.3.4 Windows-first batch; client components stay at 0.2.107. Built and installed locally, not published.

- Stop tainting a turn, and skipping its conversation for automatic learning, over ordinary page layout: joined emoji, isolated direction marks and direction embeddings around numbers are stripped and reported but no longer raise risk. Unicode tag characters, bidi overrides and invisible marks in bulk still do. A long Base64 run inside a URL or a JWT-shaped token is no longer a long-payload signal; both are still decoded and read for instructions.
- Keep only the three newest server generations after a successful prebuilt installation, with the cached archives they use. Earlier generations were never deleted.
- Close Auto-Skill attempts a restart left `running` as `interrupted` at boot, and bound each creator/reviewer completion to fifteen minutes so a provider that never answers cannot hold the distiller.

## 0.3.4 — 2026-11-19

Unpublished Windows-first candidate; build and device acceptance are pending.

- Prepare server/web 0.3.4 and CLI/Desktop/setup 0.2.107 for an explicitly authorized Windows-first build; nothing is published or activated by this preparation. macOS Desktop/Local Access artifacts are omitted; restoring them requires a later version.
- Preserve the active server's opt-in, default-off static128 skill-router shadow comparison, offline vendored package and lifecycle wiring alongside the current server fixes. Legacy routing, prompt injection and usage accounting remain authoritative; runtime settings are unchanged.
- Include the offline conversation-history merge helper added since 0.3.3, with read-only preview, conflict refusal, transactional inserts and a mandatory private pre-merge backup.

- Add Windows tray **Sign in again…** with a native secure password dialog, preserving the saved server, machine identity and access permission.
- Keep authentication-required status actionable after password/session invalidation; stop retrying rejected credentials while retaining network-outage retries and recovery after a new login.
- Bound stalled local-access HTTP/WebSocket attempts and ignore obsolete transport replies and credential renewals after reauthentication.

## 0.3.3 — 2026-11-09

- Restore CLI Up/Down input recall (CLI 0.2.106), with complete macOS and Windows clients.
- Recover publication drafts omitted by GitHub's by-tag lookup using bounded,
  authenticated release-list pagination; refuse ambiguous matching releases.

## 0.3.2 — 2026-11-09

- Unpublished: draft creation exposed the publication lookup defect fixed in 0.3.3.

- Restore CLI Up/Down input recall for this interactive session, including commands
  and failed sends, while preserving multiline input and draft recovery.
- Rebuild the complete client distribution, including macOS installers.

## 0.3.1 — 2026-10-02

- Windows-first release: new Windows Desktop/CLI installers; no macOS Desktop installer in this release.

- Import encrypted backups through Settings with bounded streaming, upload progress and cancellation; restoration remains a separate confirmed action.
- Normalize included internal symbolic links in new backups and fail clearly on external or excluded targets rather than creating unrestorable archives.


## Unreleased — client bootstrap diagnostics

- Identify failed public manifest routes and HTTP/transport failure classes, with repair guidance instead of misleading offline messages. Doctor checks launcher metadata without updating.
- Add timestamped Local Access lifecycle/stderr logs with attempt, PID, elapsed time, exit status, retry delay, bounded failure context, and credential redaction.

## Unreleased — client distribution activation guard

- Refuse incomplete CLI/Local Access distributions before service activation, including prepared runtimes. Verify pinned client checksums, lazy catalogs, effective checkout identity, and HTTP bootstrap content.
- Provide a versioned local activation path and validate rollback clients; a failed preflight leaves the running service untouched.

## Unreleased
- Edge sidebar prototype: resume the last active chat, use the official balloon icon, and reuse an explicitly approved browser connection.

- Add an offline conversation-history merge helper with read-only preview,
  conflict refusal, transactional inserts and mandatory private pre-merge backup.

- Fix flickering chat code blocks during streaming: keep current source and copy
  controls stable, then apply syntax highlighting after the answer settles.

- Automatically attach large plain-text pastes as UTF-8 text files in web/PWA/Desktop
  chat, preserving the draft and using the existing attachment archive flow.

- Add native `/info` to web/PWA/Desktop and CLI help/autocomplete: selected and
  actual model/provider, SDK context estimate, scoped session messages/tokens,
  input/output/cache and tool counts, four-decimal estimated cost, mode and safe
  chat/session IDs. Preserve unknown/partial usage, context and pricing without
  prompting a model; retain busy locks and backward-compatible `/session`.

- Maintain a persistent server-side Files metadata tree with incremental disk
  updates, authenticated conditional reads and daily full reconciliation.
- Cache Files metadata locally for immediate navigation and silently revalidate
  with authenticated ETag/304 requests shared by the page and sidebar. Keep
  last-good listings and Retry on failure, preserve selection/scroll, and reject
  stale mutation/logout results. The bounded, login-scoped IndexedDB cache never
  stores file bodies, thumbnails, links or credentials and remains optional when
  browser storage is denied or full.

- Allow Loop reviewers to correct invalid read-only inspection arguments without
  permanently failing the phase. Explain the required evidence round in the tool
  contract and error; retain complete evidence coverage, tool budgets and terminal
  infrastructure failures.

- Fix Loop stopping before later reviews when cumulative Worker evidence exceeds
  200,000 characters: inspect immutable private snapshots through bounded pages,
  with per-round totals/hashes and explicit retained-log truncation. Preserve
  review evidence on later failures and return safe phase/code diagnostics,
  including artifact/cleanup failures. Corrections now require measurable
  next-deliverable progress toward the original goal; the UI distinguishes
  “Worker round finished” from objective completion.

- Give each Loop invocation its own inline card with planning, execution and
  review phases, correction counts, explicit workflow outcomes and expandable
  evidence/handoff details. Preserve tool ordering and historical progress;
  stopped work no longer keeps spinning. Loop progress now streams as cumulative
  newline-delimited snapshots without changing the API.

- Clarify release guidance wording so credential confidentiality and the source-build
  option do not falsely taint authorized local activation under the existing guard.

- Add `/loop <task>` to PWA and CLI chat commands. The server frames explicit
  owner requests for Loop on initial and steering turns, preserves original
  message text, clarifies bare usage and keeps Plan Mode read-only.

- Add explicitly requested Pop Loop: isolated Chat Model planning/review and
  Service Model implementation, bounded sequential corrections, real diff/test
  evidence and private patch handoff. Plan Mode and taint guards exclude it;
  nothing is automatically integrated, published or activated.

## Unreleased
- Edge sidebar prototype: resume the last active chat, use the official balloon icon, and reuse an explicitly approved browser connection.

- Fix false credential detections when saving skills that mention passwordPlease
  or describe password/token handling. Continue rejecting labeled credentials
  and recognizable bare keys, including secrets beside an application name.

## 0.3.0 — 2026-09-12

- Lower the desktop sidebar footer divider by 2px to align with the composer.

- Standardize the automatic skill category and settings labels as Auto-Skills.

- Prepare the current Pop Agent codebase for its first public beta review.
- Start a new Git history; earlier development history is preserved in a private offline archive.
- Include Desktop and CLI, independent server/web releases, encrypted backups, and verified release recovery.

This release is private pending the owner's final review. Verified native
clients retain their original component versions and are distributed from this
release without depending on earlier private beta releases.
