// On Windows, a throwaway PostgreSQL whose main process has ended can leave a child
// running. That child still holds this test file's output pipe, so the file never
// exits and the whole run waits on it. Call this after stopping the server.
// It stops only the children of this project's embedded PostgreSQL whose parent is
// already gone: a live server's children always have a living parent, and a user's
// own PostgreSQL is installed outside @embedded-postgres, so it never matches.
import { spawnSync } from 'node:child_process';

export function reapEmbeddedPostgres() {
  if (process.platform !== 'win32') return;
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    "$ids = (Get-CimInstance Win32_Process).ProcessId; "
    + "Get-CimInstance Win32_Process -Filter \"Name='postgres.exe'\" | Where-Object { "
    + "$_.CommandLine -like '*@embedded-postgres*' -and -not ($ids -contains $_.ParentProcessId) } | "
    + 'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'],
  { timeout: 30_000 });
}
