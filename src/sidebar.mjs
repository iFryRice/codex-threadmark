import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

// Windows PowerShell supplies the .NET Framework UI Automation assemblies.
// Send data over stdin. Never turn a title into executable PowerShell or an argument.
export function checkSidebar({ previous, saved, sync = false }) {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return 'unavailable';
  const exe = join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA',
    '-File', join(import.meta.dirname, 'sidebar.ps1')], {
    input: JSON.stringify({ previous, saved, sync }), windowsHide: true, encoding: 'utf8',
    timeout: 15000, maxBuffer: 8192
  });
  const state = result.stdout?.trim();
  if (result.status === 0 && ['visible', 'stale', 'busy', 'unavailable', 'unconfirmed'].includes(state)) {
    return state;
  }
  return sync ? 'unconfirmed' : 'unavailable';
}
