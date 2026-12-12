/* global chrome */
// Edge host permissions cover ports. The panel handshake pins the exact origin
// before the child installs any navigation listener or performs a lookup.
const id = 'pop-sidebar-frame';
export const hostPattern = (destination) => `https://${new URL(destination).hostname}/*`;

export async function enableFrame(destination, ask) {
  const origins = [hostPattern(destination)];
  try {
    const granted = ask ? await chrome.permissions.request({ origins }) : await chrome.permissions.contains({ origins });
    if (!granted) return false;
    const script = { id, matches: origins, js: ['frame.js'], allFrames: true, runAt: 'document_start', persistAcrossSessions: false };
    const [existing] = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
    if (!existing) await chrome.scripting.registerContentScripts([script]);
    else if (existing.matches[0] !== origins[0]) await chrome.scripting.updateContentScripts([script]);
    return true;
  } catch { return false; }
}

export async function revokeFrame(destination) {
  await chrome.permissions.remove({ origins: [hostPattern(destination)] });
}
