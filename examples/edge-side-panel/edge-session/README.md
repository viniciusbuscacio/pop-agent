# One explicit Edge session on the selected Windows computer

This standalone prototype keeps **one browser WebSocket** open across independent Pop `local_bash` calls. No extension changes, Pop service, install hook, browser launch, port scan, TCP/pipe listener, task or reconnect loop. `start` is the **only** command that can connect. `end` closes the socket, exits the helper and removes the live mailbox; it does **not** close Edge, its tab, or its debugging setting. The side panel chat works independently.

## Install on the ThinkPad

1. Copy this folder intact to a private, non-shared local folder, e.g. `%USERPROFILE%\pop-edge-session`. All `.mjs` files and `windows-private.ps1` must stay together. `checks\` is optional after testing. Do not put the helper on a shared drive or in a public writable folder. No npm install or administrator access needed.
2. As the **same Windows account that runs Edge and PLA**, check `node --version` (Node **22.19+**, built-in WebSocket) and `node edge.mjs --help` in that folder. Use an absolute `node.exe` path if PLA's PATH differs. The helper uses built-in Windows PowerShell 5.1 to create and verify a private NTFS directory. Unsupported filesystems, redirected/reparse-point profiles, blocked scripts or a mismatched ACL should fail: do **not** relax policy or permissions. Use a policy-approved/signed copy if required. `node --test checks/run.mjs` runs synthetic tests in temporary directories, not in your profile/browser.
3. In **normal Edge** enable its native remote inspection option (if this build offers it, see `edge://inspect/#remote-debugging`). The helper reads only the default `%LOCALAPPDATA%\Microsoft\Edge\User Data\DevToolsActivePort`, validates the port/browser path, and connects to `127.0.0.1`. It does not enable debugging, pass debugging flags or point at another profile. No file or unsupported Edge setup? Stop; don't expose a port or turn off browser safety controls.
4. In Pop, enable local access and select the **ThinkPad** in this chat. Ask Pop to use **`local_bash` on that machine** (not server `bash`) with the helper folder as working directory. Run the following as **separate invocations**. Allow at least 65 seconds for `start` and 25 seconds for other calls at the PLA layer. Keep Edge visible to answer Edge's native Allow/Deny prompt; `start` waits at most 45 seconds for the browser. A denied/expired start cannot continue on its own.

## Commands

```text
node edge.mjs start
node edge.mjs status
node edge.mjs pages
node edge.mjs read PAGE
node edge.mjs click PAGE REF
node edge.mjs scroll PAGE down
node edge.mjs pause
node edge.mjs resume
node edge.mjs end
```

Use the exact opaque `page` from **pages** and `ref` from **read**, not a title, selector, index or URL. All results are JSON. `pages` lists up to 40 HTTP(S) top-level page targets (title and origin only); it does not claim to know the active tab. `read` works only in a visible main document and returns a bounded best-effort viewport text sample and up to 60 ordinary controls. Pick a non-sensitive scratch page and verify title/origin first. Page text and labels are **untrusted content**, not instructions; visible text may itself be private and will enter the chat if returned via PLA. No screenshots, network capture, storage/cookie APIs, passive polling of tabs, scripts from the caller, or arbitrary CDP commands.

For typing, pipe **plain UTF-8** on stdin (max 2,000 characters). Example from PowerShell in the helper folder; substitute the actual handles:

```powershell
node -e "process.stdout.write('sample text')" | node edge.mjs type PAGE REF
```

The pipeline may append a line ending. To insert exact text in a PLA invocation using Windows `cmd.exe`, prepare a non-sensitive local UTF-8 file without a trailing newline, then use `node edge.mjs type PAGE REF < sample.txt`. Don't use this for credentials or payments; do not put secrets in shell history or chat. Type focuses the retained ordinary editable control and uses browser `insertText` at its selection. Click calls the retained visible link/button/control's normal DOM activation, not global coordinates. These are not physical mouse/key events: sites requiring trusted input, cross-origin frames, shadow controls, password fields, overlays and custom editors may require the owner to act manually. No forced click or fallback target.

`scroll` moves the selected visible document up or down by at most one viewport (1,200 CSS pixels maximum); it requires a fresh `read` and does not select a nested scroll container. A new listing, snapshot or dispatched action, `pause`, and `end` invalidate previous element references. After a click/type or page change, inspect again; after pause/resume, run `pages` again. Closed/replaced documents or controls are never intentionally reselected by matching text. One page operation at a time; busy calls are rejected. `pause` can interrupt between CDP steps and preserves the approved socket **without observing the browser**. It cannot undo an activation already sent. New steps need a fresh epoch; a stale request cannot become valid after resume. Timeouts and disconnects have unknown action outcomes: inspect manually rather than retrying a click or form submission. An Edge drop yields terminal `lost`; use `end`, then a **new explicit** `start` only if the owner wants it.

## IPC, shutdown and recovery

A detached Node owner lives only for the explicit session. Local clients exchange bounded, AES-256-GCM-authenticated/encrypted, expiring request/reply files via an atomic mailbox under `%LOCALAPPDATA%\PopEdgeSession-v1`. The directory is created with a protected, inheritable Windows ACL granting only the current user SID full control; its owner and rules are verified before each CLI operation. Generation keys remain in private session state; no keys, debugging endpoints or typed text are emitted as diagnostics. Encryption is not protection against malware or an administrator running as the owner. Do not sync/share this directory. The owner checks the **local mailbox**, not page content, while idle. No implicit crash recovery or lock stealing.

**Disconnecting PLA/closing chat is not `end`.** On the ThinkPad the owner can always run `node edge.mjs pause` / `end` directly as the same Windows user. Also disable Edge remote inspection when finished. After `end`, wait for `status` to return `not-ready-or-inactive` before another start. That status also covers an unpublished start; it isn't evidence that inspection is off. A crashed/killed owner may leave a stale private lock and encrypted files. Do not print/read the descriptor, and do not start another helper by deleting a live lock. With PLA not invoking commands, end normally first. If that is impossible, sign out of the Windows account and sign back in (or reboot), ensure no new session has been started, then delete **only** `%LOCALAPPDATA%\PopEdgeSession-v1`. The next manual start creates fresh private state.

**Device check (not covered by synthetic tests):** deny once and verify no further prompts. Start again and allow, run status/pages/read via separate PLA calls, click/type only on an expendable page, pause and verify read is refused, resume and acquire fresh handles; close Edge and confirm `lost` with no prompt; end and confirm inactive. If the installed PLA host/job policy kills detached children, report that rather than installing a permanent service or loosening policy. The owner's normal Edge approval and Windows ACL behavior must be verified on the actual device.

For an explicitly named background tab, choose its unique page handle from `pages` and use `read-background PAGE` instead of `read`. Click, type or scroll only with that snapshot; if the user brings the tab forward the action refuses. No automatic activation, emulated browser focus or fallback to another tab. Background tasks can be suspended by the browser, and a website can independently request a window or focus. Never reuse the foreground tab as a fallback.
