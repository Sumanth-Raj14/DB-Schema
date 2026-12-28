/**
 * verify-form-programs.mjs — a real desktop window starts real programs through
 * the app's own preload and asks before each one.
 *
 *   npx electron scripts/verify-form-programs.mjs
 */
import { release } from 'node:os';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, ipcMain } from 'electron';
import { createProcessHost } from '../electron/processes.js';

const PROGRAMS = [
  ...(process.platform === 'win32' ? [['powershell', ['-NoProfile', '-NonInteractive', '-Command', 'Write-Output (1+1)'], '2']] : []),
  ...(process.platform === 'darwin' ? [['osascript', ['-e', 'return 6 * 7'], '42'], ['osascript', ['-e', 'tell application "System Events" to return name of startup disk is not ""'], 'true']] : []),
  [process.platform === 'win32' ? 'python' : 'python3', ['-c', 'print(6*7)'], '42'],
  ['node', ['-e', 'console.log(3*3)'], '9'],
  ['bash', ['-c', 'echo $((4+4))'], '8'],
];
app.whenReady().then(async () => {
  let asked = 0; let ok = false;
  const host = createProcessHost({ ask: async () => { asked += 1; return { allow: true }; } });
  ipcMain.handle('process:start', (e, job) => host.start(e.sender, job));
  for (const a of ['write', 'closeInput', 'kill']) ipcMain.on(`process:${a}`, (e, id, text) => host[a](e.sender, id, text));
  ipcMain.handle('system:info', () => ({ version: release() }));
  try {
    const w = new BrowserWindow({ show: false, webPreferences: { preload: fileURLToPath(new URL('../electron/preload.js', import.meta.url)), sandbox: true, contextIsolation: true } });
    await w.loadURL('data:text/html,x');
    const got = await w.webContents.executeJavaScript(`(async () => {
      const e = window.electronAPI; const all = [];
      for (const [i, [program, args]] of ${JSON.stringify(PROGRAMS)}.entries()) all.push(await new Promise((ok) => {
        let out = '';
        const off = e.onProcessEvent((m) => { if (m.id !== String(i)) return; if (m.event === 'output') out += m.data; if (m.event === 'finished') { off(); ok(out.trim()); } });
        e.startProcess({ id: String(i), program, args }).then((r) => { if (!r.ok) { off(); ok(r.error); } });
      }));
      return { all, info: await e.systemInfo() };
    })()`);
    ok = asked === PROGRAMS.length && got.info.version === release() && PROGRAMS.every((p, i) => p[2] === got.all[i]);
    console.log(JSON.stringify(got), 'asked', asked);
  } catch (err) { console.log(err.message); }
  console.log(ok ? 'FORM PROGRAMS OK' : 'FAILED');
  app.exit(ok ? 0 : 1);
});
