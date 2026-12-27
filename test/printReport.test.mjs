// B44: the desktop job goes to the printer that was picked, and only there.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createPrintReport } from '../electron/printReport.js';

const sender = { getPrintersAsync: async () => [{ name: 'HP_LJ' }, { name: 'ZD420' }] };

function harness(outcome = [true, '']) {
  const seen = { windows: 0, destroyed: 0 };
  const print = createPrintReport({
    createWindow: (options) => {
      seen.windows += 1;
      seen.options = options;
      return {
        loadFile: async (f) => { seen.file = f; seen.html = readFileSync(f, 'utf8'); },
        webContents: { print: (o, cb) => { seen.print = o; cb(...outcome); } },
        destroy: () => { seen.destroyed += 1; },
      };
    },
  });
  return { print, seen };
}

test('the job goes silently to the chosen printer, with the paper it was laid out for', async () => {
  const { print, seen } = harness();
  assert.deepEqual(await print(sender, { html: '<p>x</p>', printer: 'ZD420', pageSize: 'A5', orientation: 'landscape' }), { ok: true });
  assert.equal(seen.print.deviceName, 'ZD420');
  assert.equal(seen.print.silent, true, 'no second dialog that could change the printer');
  assert.equal(seen.print.pageSize, 'A5');
  assert.equal(seen.print.landscape, true);
  assert.equal(seen.html, '<p>x</p>');
  assert.equal(seen.options.webPreferences.javascript, false, 'report content runs no script');
  assert.equal(seen.destroyed, 1);
  assert.equal(existsSync(seen.file), false, 'the temporary copy is removed');
});

test('a printer the system does not list, or an empty report, opens no window', async () => {
  const { print, seen } = harness();
  assert.equal((await print(sender, { html: '<p>x</p>', printer: 'Nope' })).ok, false);
  assert.equal((await print(sender, { html: '', printer: 'ZD420' })).ok, false);
  assert.equal((await print(sender, null)).ok, false);
  assert.equal(seen.windows, 0);
});

test('a refused job is reported, never counted as printed, and still cleans up', async () => {
  const { print, seen } = harness([false, 'Printer offline']);
  assert.deepEqual(await print(sender, { html: '<p>x</p>', printer: 'HP_LJ' }), { ok: false, error: 'Printer offline' });
  assert.equal(seen.destroyed, 1);
  assert.equal(existsSync(seen.file), false);
});
