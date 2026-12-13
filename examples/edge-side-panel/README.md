# Pop in the Edge or Chrome side panel

With extension 0.3.0 and the matching web/server update, open **⋯ → Share tab titles with Pop** and approve the optional tabs permission once. **Stop sharing tab titles** disables future captures. The panel reports its browser even without sharing. Each chat send shares titles and the active marker for this normal window only (up to 512 tabs, active always included, 160 UTF-16 units per title). Titles can contain sensitive text and reach the model provider, delivery queue and transcript. No page bodies or separate URLs are collected. For Chrome use `chrome://extensions`. To test with an isolated Chromium profile, run `node --import tsx examples/edge-side-panel/context-check.mjs` after building shared.

Load `extension/` via **edge://extensions → Developer mode → Load unpacked**, pin the toolbar action, and open it. Enter the HTTPS origin of your own Pop installation (or one of its chat URLs), choose **Save**, and allow access to that host when Edge asks. Sign in **in Pop**, not in the extension.

After setup the toolbar opens the PWA directly. Switching from chat A to B **in the sidebar** makes B the next return target. Navigating to Settings or the list does not replace B with an unrelated URL. On reopen the frame starts at Pop home, then enters B if the authenticated active-chat list still contains it. An archived/deleted chat leaves you on Pop's list. A pending locally started chat can still be opened. Login, an unavailable server, or an unrecognized response is not evidence of deletion: the candidate stays saved. Reopening retries; signing in within the panel or returning online also retries while still on the list.

**Upgrading from the launcher:** reload the extension in place (same folder/extension ID). Your existing `pop-destination` is the first candidate. You go straight to Pop home, not setup; click **Enable chat resume** in its header once to grant access. Without the grant, including after revocation, the toolbar still opens Pop home. **Settings → Forget address** removes the destination and releases the grant, not the PWA login.

## Privacy and compatibility

- Chat resume alone needs no server or PWA update. This targets the deployed PWA's `/chat/chat-…` routes, `GET /v1/chats?archived=false`, session storage layout and local-chat queue. No integration key, debugger, active-tab access or network request from the extension panel.
- The optional permission can be requested for any HTTPS installation, but Save/Enable requests **one hostname**, never a wildcard. Chromium host grants cover ports. A dynamically registered isolated script immediately exits except in a direct child of this extension. The panel sends a start message only to the **exact configured origin, including port**; replies must come from its iframe. There is no background navigation monitoring.
- The frame uses the PWA's existing bearer credential **inside Pop's origin only**, for one same-origin read with redirects prohibited. The token, chat list and transcripts are never sent to the extension panel or put in extension storage. Tab sharing consent is stored for the destination origin, not the tab list. Memory-only sessions (browser storage denied) can use the PWA, but chat validation may be unavailable.
- Edge framing restrictions, passkey policies or partitioned storage may prevent embedded access or require separate sign-in. Use **Open in tab** (and optionally Edge split screen); do not relax headers or browser privacy controls. CDP/native inspection is separate from this example.

## Check it

From the repository root, run `npx vitest run examples/edge-side-panel/launcher.test.mjs` and `node examples/edge-side-panel/browser-check.mjs` (Playwright Chromium installed). The browser check loads the extension in a temporary Chromium profile with a synthetic Pop origin and a pre-granted fixture host; it does not automate Edge's native permission dialog or toolbar.

On Edge, grant the host, sign in, visit two different chats in the panel, close it and click the pinned action again. Verify the second chat opens. Archive/delete it from another client while closed and verify the list opens instead. Try reopening offline or signed out, restore connectivity/sign in, then reopen; a temporary failure should not erase the chat. Also try denying/revoking the grant, changing hosts, forgetting the address, and opening another Pop tab while the panel is closed.

Toolbar PNGs are rendered from `web/public/icon.svg`. For the optional Windows connection helper see [edge-session](edge-session/README.md). Opening the sidebar never starts debugging.

Open **⋯** for destination/settings, chat resume and independent zoom (75–200%). Choose the percentage to reset. The panel does not store passwords.
