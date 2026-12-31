import { Router } from 'express';
import { getDb } from '../db.js';
import { recordAudit } from '../audit.js';
import { resolveKind, executeQuery, openTxnSession, txnExec, txnEnd, streamMssql } from '../drivers.js';
import { NOT_SQL } from '../../src/utils/engineCatalog.js';
import { decryptConnSecrets } from '../crypto.js';
import {
  pageSql, FORMATS, contentTypeFor, makeWriter, fileNameFor,
} from '../exportStream.js';
import { csvOptionsError } from '../../src/utils/delimitedText.js';

/**
 * export.js — stream a result set straight to a file.
 *
 * The old exporters ran in the browser and built the entire file as one string,
 * which is why the data grid warned that exporting "can freeze this tab" and
 * refused past a cap. This holds one page at a time on the server and writes it
 * to the response as it goes, so the ceiling is the disk rather than either
 * side's memory.
 *
 * The paging runs inside ONE transaction wherever the engine supports it. That
 * is not an optimisation: OFFSET paging without a stable snapshot skips and
 * repeats rows when someone else is writing, and the resulting file looks
 * perfectly fine while being wrong.
 */
const router = Router();

// One page. Big enough that the per-round-trip cost is amortised, small enough
// that a wide row set does not undo the point of streaming.
const PAGE = 5000;
// A backstop so a runaway query cannot fill the disk unattended. Deliberately
// high: the whole feature exists for exports the old path could not manage.
const MAX_ROWS = 50_000_000;

function loadConnection(id) {
  const conn = getDb().prepare('SELECT * FROM connections WHERE id=?').get(id);
  if (conn) decryptConnSecrets(conn);
  return conn;
}

/**
 * GET /stream — download a query's full result.
 *
 * A GET rather than a POST because the browser's own downloader has to fetch
 * it: that is what keeps the file off the JavaScript heap entirely. It streams
 * to disk as it arrives, which no fetch()-and-Blob approach can do.
 */
router.get('/stream', async (req, res) => {
  const {
    connectionId, sql, database, format = 'csv', filename, table,
  } = req.query;

  if (!connectionId || !sql) {
    return res.status(400).json({ success: false, error: 'connectionId and sql are required' });
  }
  const fmt = FORMATS.includes(String(format)) ? String(format) : 'csv';
  const csv = {
    delimiter: String(req.query.delimiter ?? ','),
    quote: String(req.query.quote ?? '"'),
    alwaysQuote: req.query.quoteAll === '1',
    nullLiteral: String(req.query.nullText ?? ''),
  };
  const badCsv = fmt === 'csv' && csvOptionsError(csv);
  if (badCsv) return res.status(400).json({ success: false, error: badCsv });

  const conn = loadConnection(connectionId);
  if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
  const kind = resolveKind(conn.type);
  const target = database ? { ...conn, database } : conn;

  // A read, so the audit middleware skips it, but data leaving is worth a line in the trail.
  // On 'close', not 'finish': a cancelled download has still handed rows out. The query
  // itself is left out because it can hold values.
  let writer = null;
  let cut = false;
  res.on('close', () => recordAudit({
    actor: req.user?.username,
    action: `EXPORT ${fmt} from "${conn.name}"${table ? ` ${table}` : ''}: ${writer?.rows ?? 0} rows${cut || !writer || !res.writableFinished ? ', cut short' : ''}`,
    status: res.statusCode,
  }));

  // Validate the paging wrapper BEFORE any header goes out. Once the response
  // has started there is no way to send a clean error — the browser has already
  // begun writing a file.
  let firstPage;
  try {
    // Not SQL: the query runs once, and its answer is the export.
    firstPage = NOT_SQL.has(kind) || kind === 'mssql' ? String(sql) : pageSql(kind, String(sql), { limit: PAGE, offset: 0 });
  } catch (e) {
    return res.status(400).json({ success: false, error: e.message });
  }

  // A stable snapshot. Without it the pages come from different points in time.
  // READ ONLY: an export only ever reads, and the engine then refuses a write
  // even if one were hidden in the query; txnExec also runs exactly one
  // statement per call in a read-only session.
  // (SQL Server: one query, read as it arrives, so there are no pages to disagree.)
  const reader = kind === 'mssql' ? await streamMssql(target, String(sql), PAGE).catch((e) => ({ next: async () => ({ error: e.message }), close() {} })) : null;
  const opened = reader ? null : await openTxnSession(target, { readOnly: true }).catch(() => null);
  let sid = opened?.success ? opened.sessionId : null;

  // BEGIN alone is NOT enough on PostgreSQL: the default isolation is READ
  // COMMITTED, where every statement takes a FRESH snapshot. Paging with OFFSET
  // across such statements skips and repeats rows whenever someone else is
  // writing — and the file that comes out looks perfectly well-formed. The
  // isolation level has to be raised, and it has to happen before the first
  // query in the transaction, which is here.
  //
  // MySQL is the reverse: it refuses the level once the transaction has started,
  // so openTxnSession set it beforehand.
  if (sid && kind !== 'mysql') {
    const iso = await txnExec(sid, 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ').catch(() => null);
    if (!iso?.success) {
      // Better to export without a snapshot than to fail outright, but say so
      // rather than let the caller assume consistency it is not getting.
      await txnEnd(sid, 'rollback').catch(() => {});
      sid = null;
    }
  }
  const snapshot = !!sid;

  const runPage = (pageStatement) => (reader ? reader.next() : sid
    ? txnExec(sid, pageStatement)
    : executeQuery(target, pageStatement, { readOnly: true }));
  const isMore = (page) => (reader ? !page.done : page.rows?.length === PAGE && !NOT_SQL.has(kind));   // a short page means the end

  // Fetch the first page before committing to a 200: a bad query should be a
  // JSON error, not a downloaded file containing an error message.
  const first = await runPage(firstPage);
  if (!first?.success) {
    if (sid) await txnEnd(sid, 'rollback').catch(() => {});
    reader?.close();
    return res.status(400).json({ success: false, error: first?.error || 'The query failed.' });
  }

  const name = fileNameFor(filename || table || 'export', fmt);
  res.setHeader('Content-Type', contentTypeFor(fmt));
  res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
  // Length is unknown by design; chunked is what makes this a stream.
  res.setHeader('Transfer-Encoding', 'chunked');
  res.setHeader('Cache-Control', 'no-store');
  // Says whether the pages came from one point in time. A caller that cares
  // about consistency can check rather than assume.
  res.setHeader('X-Export-Snapshot', reader ? 'one-query' : snapshot ? 'repeatable-read' : 'none');

  writer = makeWriter(fmt, { fields: first.fields || [], table: table || 'exported', kind, csv });

  /** Write, and wait when the socket's buffer is full — otherwise memory grows. */
  const write = (text) => new Promise((resolve) => {
    if (!text) { resolve(); return; }
    // res.write returns false when the kernel buffer is full. Ignoring it is
    // exactly how a "streaming" export ends up buffering the whole file in the
    // process: the reads keep going while nothing drains.
    if (res.write(text)) resolve();
    else res.once('drain', resolve);
  });

  let aborted = false;
  req.on('aborted', () => { aborted = true; });
  res.on('close', () => { if (!res.writableEnded) aborted = true; });

  try {
    await write(writer.head());
    await write(writer.chunk(first.rows || []));

    let offset = (first.rows || []).length;
    let more = isMore(first);

    while (more && !aborted && offset < MAX_ROWS) {
      // Sequential by nature: the next offset is only meaningful once this
      // page has been written.
      const page = await runPage(reader ? '' : pageSql(kind, String(sql), { limit: PAGE, offset }));
      if (!page?.success) {
        // The response is already open, so the error cannot be an HTTP status.
        // Writing it into the file is the only way to say the export is
        // incomplete rather than letting it end and look finished.
        cut = true;
        await write(`\n-- EXPORT FAILED after ${writer.rows} rows: ${String(page?.error).replace(/\r?\n/g, ' ')}\n`);
        break;
      }
      const rows = page.rows || [];
      await write(writer.chunk(rows));
      offset += rows.length;
      more = isMore(page);
    }

    if (!aborted) {
      await write(writer.tail());
      res.end();
    } else {
      res.destroy();
    }
  } catch (err) {
    cut = true;
    if (!res.writableEnded) {
      try { res.write(`\n-- EXPORT FAILED: ${err.message}\n`); } catch { /* socket gone */ }
      res.end();
    }
  } finally {
    // Always rollback: this is a read, and holding the snapshot open blocks
    // vacuum on Postgres and keeps a connection pinned on every engine.
    if (sid) await txnEnd(sid, 'rollback').catch(() => {});
    reader?.close();
  }
});

/**
 * POST /estimate — how many rows the export will contain.
 *
 * Worth its own call: "this is 4.2 million rows" before starting is the
 * difference between a deliberate export and an accidental one.
 */
router.post('/estimate', async (req, res) => {
  try {
    const { connectionId, sql, database } = req.body || {};
    if (!connectionId || !sql) {
      return res.status(400).json({ success: false, error: 'connectionId and sql are required' });
    }
    const conn = loadConnection(connectionId);
    if (!conn) return res.status(404).json({ success: false, error: 'Connection not found' });
    const kind = resolveKind(conn.type);
    const target = database ? { ...conn, database } : conn;

    if (NOT_SQL.has(kind)) return res.json({ success: false, error: 'The number of rows is only known once this query has run.' });
    const { stripTrailer, countable } = await import('../exportStream.js');
    const inner = stripTrailer(String(sql));
    if (!inner) return res.status(400).json({ success: false, error: 'There is no statement to export.' });

    const countSql = kind === 'oracle'
      ? `SELECT count(*) AS n FROM (${inner}) _q`
      : `SELECT count(*) AS n FROM (${kind === 'mssql' ? countable(inner) : inner}) AS _q`;
    const r = await executeQuery(target, countSql, { readOnly: true });
    if (!r.success) return res.json({ success: false, error: r.error });
    res.json({ success: true, rows: Number(r.rows?.[0]?.n ?? r.rows?.[0]?.N ?? 0), pageSize: PAGE });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
