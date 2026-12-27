import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Print one report on the printer the person picked, with no second dialog that
 * could change it unseen. The report is database content, so it loads in its own
 * hidden window with scripts off, and the printer must be one the system lists.
 * Always resolves to { ok, error? }; ok means the system accepted the job.
 *
 * `createWindow` is passed in so the routine can be tested without printing.
 */
export function createPrintReport({ createWindow }) {
  return async function printReport(sender, job) {
    const { html, printer, pageSize, orientation } = job && typeof job === 'object' ? job : {};
    if (typeof html !== 'string' || !html) return { ok: false, error: 'There is nothing to print.' };
    let dir = null;
    let win = null;
    try {
      const known = await sender.getPrintersAsync();
      if (!known.some((p) => p.name === printer)) return { ok: false, error: 'That printer is no longer available.' };
      // A file rather than a data: URL, which Chromium cuts off at 2 MB.
      dir = await mkdtemp(join(tmpdir(), 'report-'));
      const file = join(dir, 'report.html');
      await writeFile(file, html, 'utf8');
      win = createWindow({ show: false, webPreferences: { javascript: false, sandbox: true, nodeIntegration: false, contextIsolation: true } });
      await win.loadFile(file);
      return await new Promise((resolve) => {
        win.webContents.print({
          silent: true,
          printBackground: true,
          deviceName: printer,
          // Default margins are the ones that honour the report's own @page rule.
          margins: { marginType: 'default' },
          pageSize: ['A4', 'A5', 'Letter'].includes(pageSize) ? pageSize : 'A4',
          landscape: orientation === 'landscape',
        }, (ok, reason) => resolve(ok ? { ok: true } : { ok: false, error: reason || 'The printer refused the job.' }));
      });
    } catch (e) {
      return { ok: false, error: e?.message || String(e) };
    } finally {
      win?.destroy();
      if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };
}
