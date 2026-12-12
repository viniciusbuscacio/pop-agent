# Pop Agent

A personal, self-hosted AI agent. Install it on your server, connect it to your
Tailscale VPN, add your LLM provider, and start chatting — by text, by voice
note, or in a live voice call.

It is available through:

- **Web browser**
- **Desktop:** Windows, Linux, and macOS via PWA
- **Mobile:** Android and iPhone via PWA
- **CLI:** Windows, Linux, and macOS

The PWA also works with **Pop Local Access**, an optional companion that lets
the agent access files and run commands on a computer you explicitly enable.

![Pop Agent PWA on Windows in dark mode, with Chat, Files, and Agent navigation](docs/images/pop-agent-desktop.png)

[Install](#install) · [What's included](#what-is-included) · [Voice calls](#voice-calls) · [Documentation](#documentation) · [Contributing](CONTRIBUTING.md)

## Why it exists

Pop Agent started as a learning project. I wanted to understand how an AI agent
works. It has since become my main personal agent, and I'm very happy with how
far it has come.

I use it every day. It is still **beta (pre-1.0)**, and some ideas are still
being tested and improved.

## Product decisions

Pop Agent is built around four decisions:

1. **One conversation across clients.** Start a chat in your browser, continue
   it on your phone, and reopen it in the CLI.
2. **Multiple LLM providers.** Choose your provider and model, switch models
   per conversation, and configure provider failover.
3. **Your data stays under your control.** Conversations, memory, files, notes,
   skills, schedules, usage records, and provider credentials live
   on your server. What leaves it is what you send to the providers you
   choose: model requests, and audio and spoken replies if you turn on OpenAI
   transcription or voice calls.
4. **"Infinite" memory through searchable history.** Past conversations remain
   available for the agent to search and revisit unless you delete them. It
   retrieves relevant history as needed; this does not mean unlimited model
   context or perfect recall of every detail.

## What is included

- **Skills:** reusable instructions, including Agent Skills directories with
  a `SKILL.md` file. Add your own or manage them in the app.
- **File storage:** share files and folders with the agent, edit text, preview
  documents, and recover deleted files from the trash. Folders can be shown as
  a list or as a grid with thumbnails.
- **Memory and Notes:** searchable conversation history, a personal memory
  document, and a private Markdown notes vault.
- **Automatic subagents:** the agent can delegate implementation work to
  isolated workers, with up to five independent tasks running in parallel.
- **Scheduled tasks:** ask the agent to do work on a schedule.
- **Voice notes:** record a message and have it transcribed, on your server
  with Whisper (the default) or, optionally, by OpenAI. The recording stays in
  the chat with a player.
- **Voice calls:** talk to your agent in a live call. See
  [Voice calls](#voice-calls).
- **Works through a lost connection:** messages, photos, and voice notes can
  be saved on your device and delivered when connectivity returns. Cached
  conversations remain readable, and you can start a new conversation offline.
- **Themes:** Pop, Graphite, Clay, Midnight, Forest, and Carvão & Índigo, each in light and
  dark. The agent can change the theme of the device you are writing from.
- **MCP Client:** connect to remote MCP servers or local stdio servers.
- **Agent to Agent:** A2A Client and Server for communicating with other agents.
- **REST API:** Client and Server for connecting other software.
- **SQLite storage:** persistent conversation and application data, with
  encrypted storage for API keys and other values in its secrets store.

The SQLite database as a whole is **not encrypted**. Keep your server and
backups protected. Save your password and the recovery key shown during setup;
the recovery key lets you reset a forgotten password.

## Voice calls

Choose **Start a voice call** from the chat's Add menu to open a live call
over WebRTC. What you say is transcribed and sent as a normal message; the
answer is spoken back while it is being written, sentence by sentence.

The call is a voice for the conversation you are already in. It keeps that
conversation's model, memory, skills, tools, and Plan Mode. The OpenAI
Realtime session has no tools and does not answer on its own; the text in the
chat is the reference.

- **Half-duplex.** While Pop Agent speaks, the microphone is closed, so noise
  and the answer's own echo do not become messages. **Stop** silences the
  voice and cancels the task. **Unmute** silences the voice and listens,
  without cancelling the task.
- **Configurable silence.** The call sends what you said after 1, 2, 3, or 4
  seconds of silence. Choose in Settings → Voice.
- **Reconnection.** After a connection loss, the app tries to reconnect to
  the same call for up to a minute. Interrupted speech is not replayed; the
  response remains in the chat.
- **Hanging up never cancels work.** It ends the audio; a task the agent
  accepted keeps running.
- **What is read aloud.** Only answers to spoken messages, up to about 1,500
  characters; the rest stays on screen. Code blocks and tables are never read.
- **Confirmations happen on screen,** not by voice.
- **One call per installation.** Starting another ends the previous one.
- **Calls are not recorded.** Voice notes keep their recording in the chat;
  calls keep only the text.

Voice calls need an OpenAI API key; a ChatGPT subscription does not replace
it. They are off until you allow **Voice calls** on the OpenAI provider in
Settings → Models & Providers. The key stays on your server. OpenAI bills
calls separately; Usage shows an estimated price for each one. A call ends
after 2 hours, or after 5 minutes without activity. The browser needs
microphone permission, and a call is not guaranteed to continue with the
screen locked or the app in the background.

## Auto-Skill and Skill Router

Auto-Skill and the Skill Router are two ideas I'm experimenting with in Pop
Agent. They still need improvement.

**Auto-Skill** can automatically create reusable skills from your conversations.
It looks for procedures worth keeping, checks for duplicates, and reviews
candidates before making them available. Skills are written in the language of
the conversation they came from. You can disable automatic learning and edit
or remove the skills it creates.

**The Skill Router** selects the skills relevant to the current request with a
small embedding model that ships with Pop Agent and runs on your server. It
reads your message together with the previous ones, using keywords and
meaning. Selection does not require an LLM call. Selected skills are announced
to the model by name and description only; the model opens a skill's full
procedure when it decides to use it.

The idea is to help the agent become more useful as you talk to it normally,
while keeping its context focused.

## Automatic subagents

For substantial code changes, Pop Agent can automatically delegate bounded
implementation tasks to worker subagents through `pi-subagents`. You do not
need to create or manage a separate agent for each task.

Up to five independent tasks can run in parallel, each in its own isolated Git
worktree with a fresh context. Workers return patches; the main agent remains
responsible for reviewing and integrating them, resolving overlaps, running
the repository's final checks, and committing the result.

Delegation runs as part of the current request, not as a background mission.
Stopping the main run also cancels its workers. It is unavailable in Plan Mode
and currently requires the selected provider's saved OAuth/subscription sign-in;
API-key-only authentication is not supported for workers.

See the [subagent specification](docs/specs/Spec-Pop-Subagents.md) for isolation
and runtime limits.

## On iPhone

The conversation list and chat view adapt to the smaller screen.

<p>
  <img src="docs/images/pop-agent-iphone-conversations.jpeg" alt="Pop Agent on iPhone showing the conversation list and Chat, Files, and Agent navigation" width="240" />
  <img src="docs/images/pop-agent-iphone-chat.jpeg" alt="Pop Agent on iPhone showing a new chat and the message composer" width="240" />
</p>

## Built on pi

Pop Agent embeds **pi agent** (`@earendil-works/pi-coding-agent`) directly in
its server process through the TypeScript SDK. Pi provides agent execution,
sessions, and context compaction. Pop connects providers, tools, and selected
context through its infrastructure adapter, using pi's supported APIs.

Pop owns authentication, application data, integrations, and the web and CLI
experience. The execution engine runs on the server; your browser and terminal
connect to that same personal agent.

The application is a TypeScript monorepo with a React frontend and SQLite
storage. Small Go programs provide the client launcher and Local Access tray.
See the [architecture and specification index](docs/specs/Spec-Pop-General.md).

## Your server, your data

Conversations, files, memory, and provider credentials live on your server.
API keys in Pop's secrets store are encrypted at rest. Provider sign-in tokens
managed by pi are stored in an unencrypted, owner-only file. Pop Agent has no
telemetry and is permanently single-user.

Self-hosting does not make the language model local: requests and relevant
context are sent to your selected provider. Connected tools and integrations
may also exchange data with their configured services. On fresh installations,
voice notes use local Whisper and both OpenAI audio permissions are off.
Optional OpenAI transcription sends recordings to OpenAI. Voice calls send
microphone audio and the text of spoken replies to OpenAI.

Remote access uses private HTTPS through Tailscale. REST API and A2A servers
start disabled on fresh installations; each has its own access key and IP
allowlist. Incoming A2A requests can invoke the tools available to your agent.

## Install

You need:

- **Ubuntu 24.04 or newer**, with systemd, on **amd64 / x86-64**;
- a non-root account with `sudo`, Git, and outbound internet access;
- Tailscale on the device you will use to access Pop;
- a supported model provider account or API key.

Run on the Ubuntu server:

```sh
git clone --depth 1 https://github.com/viniciusbuscacio/pop-agent.git
cd pop-agent
./deploy/bootstrap-server.sh --install-apt-packages
```

If the repository is private, complete the
[GitHub authentication steps](deploy/README.md#private-repositories) before cloning.

The installer downloads a verified prebuilt release and the managed Node and
Whisper runtimes, installs missing prerequisites and Tailscale, and starts the
service. An audio-only FFmpeg binary is included. Normal installation does not
compile the project or run the full development test suite.

Installation shows concise progress. Press **D** for detailed output; the full
installation log path is printed for troubleshooting.

### macOS Desktop installer

In **Settings → Install Pop → macOS**, download the DMG for Apple Silicon
(M-series Macs) or Intel. Open the DMG, then open **Pop Agent Setup** and follow
**Continue → Install → Finish**.

Current macOS installers are ad-hoc signed but not notarized by Apple. If macOS
blocks **Pop Agent Setup**, including after **Open Anyway**, keep the DMG mounted
as **Pop Agent Setup** and paste this block into Terminal. Use it only with the
installer downloaded from your own Pop Agent server:

```sh
pop_setup_dir="$(mktemp -d "${TMPDIR:-/tmp}/pop-agent-setup.XXXXXX")" &&
ditto "/Volumes/Pop Agent Setup/Pop Agent Setup.app" "$pop_setup_dir/Pop Agent Setup.app" &&
codesign --verify --deep --strict "$pop_setup_dir/Pop Agent Setup.app" &&
xattr -dr com.apple.quarantine "$pop_setup_dir/Pop Agent Setup.app" &&
open "$pop_setup_dir/Pop Agent Setup.app"
```

This opens a temporary copy of the installer after removing quarantine from
that copy only. It needs no `sudo` and does not disable Gatekeeper globally.
Continue through the setup wizard to install Desktop, CLI, or both.

Once the Desktop has the in-app updater (0.2.97 or newer), its refresh button
updates the web interface and any newer native Desktop component from your
server. The DMG is only needed for initial installation or recovery.

### Finish in your browser

1. Open the private-LAN setup URL printed by the installer and enter its
   one-time code.
2. Connect the server to Tailscale. Keep your browser device on the same tailnet.
3. Follow the setup flow to the private HTTPS address, create your password,
   and save the recovery key.
4. Connect a model provider and start a conversation.
5. Optionally install the PWA and CLI from **Settings → Installation**.

The setup code lasts 15 minutes. Generate another on the server with:

```sh
popman onboarding-code
```

The app listens on `127.0.0.1:8787` behind Tailscale Serve. The temporary setup
page uses `http://<private-LAN-IP>:8788/setup`; passwords are created only after
moving to HTTPS. Do **not** expose port 8787 directly.

Data defaults to `~/.pop-agent`, and the agent workspace to
`~/pop-agent-workspace`. Create a backup after setup and protect `secret.key`
separately: it is intentionally excluded from backup archives.

Conversations, files, notes, and pi-managed provider sign-in tokens are not
encrypted by Pop Agent. They rely on filesystem access permissions. Use disk
encryption on the Ubuntu server (for example, LUKS) to protect data at rest.
New backups are encrypted with a separate **backup password**, configured in
Settings → Backup and saved encrypted for reuse. Keep that password elsewhere:
restoring requires the password used when the archive was created. Older
`.tar.gz` backups remain unencrypted and can include provider sign-in tokens.
Protect those legacy archives during storage and transfer.

For custom paths, network setup, logs, and installation recovery, see the
[deployment guide](deploy/README.md).

## Current limits

- The supported server distribution is Ubuntu amd64. There is no packaged
  Windows server, Docker distribution, or ARM64 release.
- Each installation has one owner. Multi-user accounts and hosted cloud sync
  are outside the project scope.
- Model subscriptions, API charges, and provider availability are separate
  from Pop Agent.
- Files uploads allow 100 MiB per file. Chat supports up to eight attachments,
  25 MiB each and 100 MiB combined; voice notes are limited to 25 MiB.
- Voice calls require an OpenAI API key; there is no local or other-provider
  option. A call lasts up to 2 hours and ends after 5 minutes without activity.
- Automatic delivery of offline messages runs while the app is in the
  foreground, for up to 48 hours; after that a message stays on the device to
  resend or discard.
- Actions that need the server (changing the model, commands, Stop) are
  unavailable while it is unreachable.
- A2A Server currently supports text tasks without protocol streaming, file
  exchange, or push notifications. Continuing a completed A2A conversation is
  supported by the server protocol but is not yet exposed by the client UI;
  its Continue action handles tasks waiting for more input.
- Beta updates can include compatibility changes. Read the
  [changelog](CHANGELOG.md) and keep backups. See the [support policy](SUPPORT.md).

## Development

Development requires Node.js `>=22.19.0`, npm, Go `>=1.23`, Git, and the native
build tools required by the locked dependencies.

```sh
npm ci
npm run build
dev_root=$(mktemp -d)
POP_AGENT_DATA_DIR="$dev_root/data" \
  POP_AGENT_WORKSPACE="$dev_root/workspace" \
  npm run dev
```

For live frontend development, use a second terminal:

```sh
npm run dev -w @pop-agent/web
```

The full validation gate runs locally before a release batch is published:

```sh
npm run gate
```

Read [CONTRIBUTING.md](CONTRIBUTING.md) before making a change. Report reproducible
bugs through GitHub Issues; report vulnerabilities privately using
[SECURITY.md](SECURITY.md).

## Documentation

- [Installation and deployment](deploy/README.md)
- [CLI and Pop Local Access](docs/cli.md)
- [MCP compatibility](docs/mcp.md)
- [REST API Server and Client](docs/specs/Spec-Pop-REST-API.md)
- [A2A Server and Client](docs/specs/Spec-Pop-A2A.md)
- [Security model](docs/specs/Spec-Pop-Security.md)
- [Architecture and specification index](docs/specs/Spec-Pop-General.md)
- [Updates and distribution](docs/specs/Spec-Pop-Installation.md)
- [Maintainer release guide](docs/RELEASING.md)
- [Third-party notices](THIRD_PARTY_NOTICES.md)

## License

[MIT](LICENSE) © 2026 Vinicius Buscacio.
