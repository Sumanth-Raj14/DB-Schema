// On Windows, a throwaway PostgreSQL whose main process has ended can leave a child
// running. That child still holds this test file's output pipe, so the file never
// exits and the whole run waits on it. Call this after stopping the server.
// It stops only forked children of the embedded PostgreSQL in this checkout whose
// parent is already gone, judged from one process snapshot. A living server's
// children always have a living parent, and a user's own PostgreSQL is installed
// outside this checkout, so neither one matches.
import { spawnSync } from 'node:child_process';

export function reapEmbeddedPostgres() {
  if (process.platform !== 'win32') return;
  spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command',
    '$all = Get-CimInstance Win32_Process; $ids = $all.ProcessId; '
    + "$all | Where-Object { $_.Name -eq 'postgres.exe' -and $_.CommandLine -like '*plc-schema-react*@embedded-postgres*--forkchild*' "
    + '-and -not ($ids -contains $_.ParentProcessId) } | '
    + 'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }'],
  { timeout: 30_000 });
}
