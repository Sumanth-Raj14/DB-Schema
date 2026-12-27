/**
 * loginLimit.js — slow down password guessing.
 *
 * Counts FAILED sign-ins only, per address+username and per address. Never per
 * username alone: that would let anyone lock the owner out from another PC.
 * ponytail: in memory, so a restart clears it; one server process is all there is.
 */
const WINDOW_MS = 15 * 60 * 1000;
const PER_USER = 10;
const PER_ADDRESS = 50;
const failures = new Map(); // key -> { count, until }

const live = (key, now) => {
  const f = failures.get(key);
  if (f && f.until <= now) { failures.delete(key); return null; }
  return f || null;
};

export function loginLimit(req, res, next) {
  const now = Date.now();
  const address = req.socket?.remoteAddress || '';
  const keys = [
    [`${address}|${String(req.body?.username || '').toLowerCase()}`, PER_USER],
    [address, PER_ADDRESS],
  ];
  for (const [key, max] of keys) {
    const f = live(key, now);
    if (f && f.count >= max) {
      const seconds = Math.ceil((f.until - now) / 1000);
      res.setHeader('Retry-After', String(seconds));
      return res.status(429).json({
        success: false,
        error: `Too many failed sign-ins. Try again in ${Math.ceil(seconds / 60)} minutes.`,
      });
    }
  }
  res.on('finish', () => {
    if (res.statusCode === 200) { failures.delete(keys[0][0]); return; }
    if (res.statusCode !== 401) return;
    if (failures.size > 10000) for (const key of failures.keys()) live(key, Date.now());
    for (const [key] of keys) {
      const f = live(key, Date.now()) || { count: 0, until: Date.now() + WINDOW_MS };
      f.count += 1;
      failures.set(key, f);
    }
  });
  next();
}
