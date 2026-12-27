// Saving a streamed export to disk.
//
// The behaviour worth pinning down is that the streaming path and the fallback
// are distinguishable: the fallback holds the whole file in memory, which is
// exactly the limitation the server-side streaming exists to remove, so it must
// never be silently substituted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  canStreamToDisk, pickerOptions, fileNameFromResponse, saveResponseToFile, humanBytes,
} from '../src/utils/downloadStream.js';

/** A minimal Response stand-in with a real ReadableStream body. */
function fakeResponse(chunks, headers = {}) {
  const encoder = new TextEncoder();
  let i = 0;
  return {
    headers: { get: (k) => headers[k.toLowerCase()] ?? null },
    body: new ReadableStream({
      pull(c) {
        if (i >= chunks.length) { c.close(); return; }
        c.enqueue(encoder.encode(chunks[i++]));
      },
    }),
    async blob() { return { size: chunks.join('').length }; },
  };
}

test('the streaming path is only claimed when the API exists', () => {
  // In Node there is no window, so it must report false rather than throw.
  assert.equal(canStreamToDisk(), false);
});

test('the server filename is taken from Content-Disposition', () => {
  assert.equal(
    fileNameFromResponse(fakeResponse([], { 'content-disposition': 'attachment; filename="orders.csv"' })),
    'orders.csv',
  );
  assert.equal(
    fileNameFromResponse(fakeResponse([], { 'content-disposition': "attachment; filename*=UTF-8''caf%C3%A9.json" })),
    'café.json',
  );
});

test('a missing or malformed header falls back rather than throwing', () => {
  assert.equal(fileNameFromResponse(fakeResponse([], {})), 'export.csv');
  assert.equal(fileNameFromResponse(null, 'x.json'), 'x.json');
  assert.equal(fileNameFromResponse(fakeResponse([], { 'content-disposition': 'attachment' }), 'y.tsv'), 'y.tsv');
});

test('the picker filter follows the extension', () => {
  assert.deepEqual(pickerOptions('a.json').types[0].accept, { 'application/json': ['.json'] });
  assert.deepEqual(pickerOptions('a.tsv').types[0].accept, { 'text/tab-separated-values': ['.tsv'] });
  assert.equal(pickerOptions('a.csv').suggestedName, 'a.csv');
  // An unknown extension still produces a usable picker rather than failing.
  assert.deepEqual(pickerOptions('a.weird').types[0].accept, { 'text/plain': ['.weird'] });
  assert.equal(pickerOptions('').suggestedName, 'export.csv');
});

test('the streaming path writes every chunk, in order, and reports progress', async () => {
  const written = [];
  const progress = [];
  const handle = {
    createWritable: async () => ({
      write: async (chunk) => { written.push(new TextDecoder().decode(chunk)); },
      close: async () => {},
      abort: async () => {},
    }),
  };
  global.window = { showSaveFilePicker: async () => handle };
  try {
    const res = fakeResponse(['a,b\n', '1,2\n', '3,4\n']);
    const out = await saveResponseToFile(res, { fileName: 'x.csv', onProgress: (n) => progress.push(n) });
    assert.deepEqual(out, { saved: true, streamed: true });
    assert.equal(written.join(''), 'a,b\n1,2\n3,4\n');
    // Progress is cumulative bytes, so it must only ever increase.
    assert.deepEqual(progress, [4, 8, 12]);
  } finally { delete global.window; }
});

test('cancelling the save dialog is not an error', async () => {
  // The picker throws AbortError on Cancel; treating that as a failure would
  // show an error toast for a deliberate choice.
  const err = new Error('user aborted');
  err.name = 'AbortError';
  global.window = { showSaveFilePicker: async () => { throw err; } };
  try {
    const out = await saveResponseToFile(fakeResponse(['x']), { fileName: 'x.csv' });
    assert.deepEqual(out, { saved: false, streamed: true, cancelled: true });
  } finally { delete global.window; }
});

test('a real picker failure still propagates', async () => {
  global.window = { showSaveFilePicker: async () => { throw new Error('disk on fire'); } };
  try {
    await assert.rejects(saveResponseToFile(fakeResponse(['x']), { fileName: 'x.csv' }), /disk on fire/);
  } finally { delete global.window; }
});

test('a write failure aborts the file rather than leaving it half-written', async () => {
  let aborted = false;
  global.window = {
    showSaveFilePicker: async () => ({
      createWritable: async () => ({
        write: async () => { throw new Error('write failed'); },
        close: async () => {},
        abort: async () => { aborted = true; },
      }),
    }),
  };
  try {
    await assert.rejects(
      saveResponseToFile(fakeResponse(['a']), { fileName: 'x.csv', onProgress: () => {} }),
      /write failed/,
    );
    assert.equal(aborted, true, 'the partial file must be abandoned, not left on disk');
  } finally { delete global.window; }
});

test('humanBytes reads at every scale', () => {
  assert.equal(humanBytes(0), '0 B');
  assert.equal(humanBytes(999), '999 B');
  assert.equal(humanBytes(1024), '1.0 KB');
  assert.equal(humanBytes(1024 ** 2 * 5.5), '5.5 MB');
  assert.equal(humanBytes(1024 ** 3 * 2), '2.00 GB');
  assert.equal(humanBytes(null), '0 B');
});
