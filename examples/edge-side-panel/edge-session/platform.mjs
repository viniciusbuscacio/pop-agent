import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
export function privateRoot() {
  if (process.platform !== 'win32') throw new Error('Windows required.');
  try {
    const ps = join(process.env.SystemRoot, 'System32','WindowsPowerShell','v1.0','powershell.exe');
    const root = execFileSync(ps,['-NoProfile','-NonInteractive','-File',fileURLToPath(new URL('./windows-private.ps1',import.meta.url))],
      { encoding: 'utf8', stdio: ['ignore','pipe','ignore'], timeout: 8000, windowsHide: true, maxBuffer: 8192 });
    if (!isAbsolute(root) || !root.endsWith('\\PopEdgeSession-v1')) throw Error();
    return root;
  } catch { throw new Error('Private Windows IPC directory unavailable.'); }
}
export function validCliError(message) {
  // Only our stable application errors cross to the terminal. Never reflect platform errors.
  const allowed = ['Invalid or expired request.', 'Session changed; refresh handles.', 'Connection lost. End before a new explicit start.', 'Busy, paused or disconnected.', 'Interrupted or expired.', 'Unknown page; run pages.', 'Page changed; run pages.', 'Page changed, hidden or action unavailable; read again.', 'Page changed.', 'No snapshot available.', 'Stale or wrong-page control; read again.', 'Session unavailable or deadline expired.', 'Edge rejected the request; refresh page handles.', 'Edge connection closed or refused. No reconnect.'];
  return Object.assign(new Error(allowed.includes(message) ? message : 'Action failed; outcome unknown. Refresh handles.'), { safe: true });
}
