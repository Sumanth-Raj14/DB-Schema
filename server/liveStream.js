/**
 * liveStream.js — a response that stays open and sends one JSON value per line.
 *
 * Closing the window closes the request, and that ends the stream: there is no
 * session left behind to expire. It also ends after `idleMs` with nothing sent
 * or received, and after `maxMs` in any case. A reader that falls behind loses
 * lines (and is told how many) instead of the server holding them.
 */
export const MAX_BACKLOG = 1024 * 1024;

export function liveStream(req, res, { idleMs, maxMs }) {
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson; charset=utf-8', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  res.flushHeaders();

  let ended = false;
  let dropped = 0;
  let idle;
  let stop;
  const stopped = new Promise((resolve) => { stop = resolve; });
  const write = (event) => res.write(`${JSON.stringify(event)}\n`);
  const end = (last) => {
    if (ended) return;
    ended = true;
    clearTimeout(idle);
    clearTimeout(longest);
    if (!res.destroyed) {
      if (last) write(last);
      res.end();
    }
    stop();
  };
  const touch = () => {
    clearTimeout(idle);
    idle = setTimeout(() => end({ type: 'end', reason: 'idle' }), idleMs);
  };
  const longest = setTimeout(() => end({ type: 'end', reason: 'limit' }), maxMs);
  res.on('close', () => end());
  touch();
  if (res.socket?.destroyed) end(); // closed before anyone was listening

  return {
    stopped,
    end,
    touch,
    behind: () => res.writableLength > MAX_BACKLOG,
    drained: (then) => res.once('drain', then),
    send(event) {
      if (ended) return;
      touch();
      if (res.writableLength > MAX_BACKLOG) { dropped += 1; return; }
      if (dropped) { write({ type: 'dropped', count: dropped }); dropped = 0; }
      write(event);
    },
  };
}
