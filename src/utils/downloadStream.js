/**
 * downloadStream.js — save a streamed response to disk without buffering it.
 *
 * The export endpoint streams, but that only helps if the browser side streams
 * too: `await res.blob()` puts the whole file back in memory and undoes the
 * point. And the obvious alternative — pointing an `<a download>` at the URL —
 * cannot be used here, because the session token travels in an Authorization
 * header and a navigation cannot carry one. Putting the token in the query
 * string instead would leak it into history, logs and referrers.
 *
 * So the response is fetched with the header, and its body is piped straight
 * into a file handle from the File System Access API. That API needs a user
 * gesture (a click satisfies it) and exists in Chromium 86+, which covers the
 * Electron shell. Where it does not exist the code falls back to a Blob and
 * SAYS SO, because that fallback really does hold the file in memory and the
 * caller should be able to warn about a very large export.
 */

/** Can this browser write a stream straight to a file the user chooses? */
export function canStreamToDisk() {
  return typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';
}

/** A file-picker filter from an extension. */
export function pickerOptions(fileName) {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName || '')?.[1]?.toLowerCase() || 'csv';
  const mime = {
    csv: 'text/csv', tsv: 'text/tab-separated-values',
    json: 'application/json', ndjson: 'application/x-ndjson', sql: 'application/sql',
  }[ext] || 'text/plain';
  return {
    suggestedName: fileName || `export.${ext}`,
    types: [{ description: `${ext.toUpperCase()} file`, accept: { [mime]: [`.${ext}`] } }],
  };
}

/** The filename the server asked for, from its Content-Disposition. */
export function fileNameFromResponse(res, fallback = 'export.csv') {
  const cd = res?.headers?.get?.('content-disposition') || '';
  const m = /filename\*?=(?:UTF-8'')?"?([^";]+)"?/i.exec(cd);
  if (!m) return fallback;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

/**
 * Stream a response body to a file the user picks.
 *
 * @returns {Promise<{saved:boolean, streamed:boolean, cancelled?:boolean}>}
 *   `streamed` false means the fallback ran and the file passed through memory.
 */
export async function saveResponseToFile(res, { fileName, onProgress } = {}) {
  const name = fileName || fileNameFromResponse(res);

  if (canStreamToDisk() && res.body) {
    let handle;
    try {
      handle = await window.showSaveFilePicker(pickerOptions(name));
    } catch (e) {
      // The picker throws AbortError when the user presses Cancel. That is a
      // decision, not a failure, and must not surface as an error.
      if (e?.name === 'AbortError') return { saved: false, streamed: true, cancelled: true };
      throw e;
    }
    const writable = await handle.createWritable();
    try {
      if (onProgress) {
        // Piping is simpler, but it gives no way to report progress on an
        // export that can run for minutes.
        const reader = res.body.getReader();
        let written = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          // Awaiting the write is the backpressure: without it the reads race
          // ahead and the whole file accumulates in memory anyway.
          await writable.write(value);
          written += value.byteLength;
          onProgress(written);
        }
      } else {
        await res.body.pipeTo(writable);
        return { saved: true, streamed: true };
      }
    } catch (e) {
      await writable.abort?.(e).catch(() => {});
      throw e;
    }
    await writable.close();
    return { saved: true, streamed: true };
  }

  // Fallback: this DOES hold the file in memory. Reported so the caller can say
  // so rather than quietly reintroducing the limit the streaming path removed.
  const blob = await res.blob();
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked on the next tick: revoking immediately can cancel the download in
  // some browsers before it has read the blob.
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  return { saved: true, streamed: false };
}

/** A human size for a progress readout. */
export function humanBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}
