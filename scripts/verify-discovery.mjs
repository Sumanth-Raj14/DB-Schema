/**
 * verify-discovery.mjs — server discovery against a responder in another process,
 * over real multicast (224.0.0.251:5353) on this machine's network cards.
 *
 * The responder below shares no code with server/discovery.js. It announces
 * made-up servers, answers questions, misbehaves on purpose, and says goodbye.
 * No database is contacted: the route's own check of the usual ports is
 * intercepted, because a real server may be running on one of them.
 *
 *   node scripts/verify-discovery.mjs
 *   node scripts/verify-discovery.mjs advertise    only the responder, until Ctrl+C
 *                                                  (to look at it with another tool)
 */
import { fork } from 'node:child_process';
import dgram from 'node:dgram';
import { once } from 'node:events';
import net from 'node:net';
import { networkInterfaces } from 'node:os';
import { fileURLToPath } from 'node:url';

const GROUP = '224.0.0.251';
const LOOPBACK = '127.0.0.1';
const cards = Object.values(networkInterfaces()).flat().filter((i) => i.family === 'IPv4' && !i.internal).map((i) => i.address);

// 'card' is the address of the network card the question came in on; 192.0.2.x is
// reserved for examples and belongs to nobody.
const SERVICES = [
  { name: 'Otter Orders v1.2', svc: '_postgresql', port: 6543, host: 'made-up-otter', ips: ['card'] },
  { name: 'Żubr & Søn', svc: '_mysql', port: 3399, host: 'made-up-zubr', ips: ['192.0.2.10'] },
  { name: 'Finch Documents', svc: '_mongodb', port: 27099, host: 'made-up-finch', ips: ['card', '172.31.254.1'] },   // also has a private bridge
  { name: 'Newt Cache', svc: '_redis', port: 6400, host: 'made-up-newt', ips: ['192.0.2.11'], bare: true },          // answers only what is asked
  { name: 'Wren Indoors', svc: '_couchdb', port: 5999, host: 'made-up-wren', ips: ['card'], only: LOOPBACK },        // reachable through one card
  { name: 'Moth Lamp', svc: '_made-up-lamp', port: 4099, host: 'made-up-moth', ips: ['card'] },                      // not a database
];

// ---------------------------------------------------------------- the responder
const PTR = 12; const SRV = 33; const TXT = 16; const A = 1; const ANY = 255;
const u16 = (n) => Buffer.from([(n >> 8) & 255, n & 255]);

/** One DNS message, with names compressed the way real responders do it. */
function encode({ id = 0, flags = 0x8400, questions = [], answers = [], extra = [], ttl = 30, flush = false }) {
  const parts = []; const seen = new Map(); let size = 0;
  const put = (b) => { parts.push(b); size += b.length; };
  const name = (labels) => {
    for (let i = 0; i < labels.length; i++) {
      const rest = labels.slice(i).join('\0');
      if (seen.has(rest)) return put(u16(0xc000 | seen.get(rest)));
      seen.set(rest, size);
      put(Buffer.concat([Buffer.from([Buffer.byteLength(labels[i])]), Buffer.from(labels[i])]));
    }
    return put(Buffer.from([0]));
  };
  for (const n of [id, flags, questions.length, answers.length, 0, extra.length]) put(u16(n));
  for (const q of questions) { name(q.name); put(u16(q.type)); put(u16(1)); }
  for (const r of [...answers, ...extra]) {
    name(r.name);
    put(u16(r.type)); put(u16(flush && r.type !== PTR ? 0x8001 : 1)); put(u16(0)); put(u16(r.ttl ?? ttl));
    const length = Buffer.alloc(2);
    put(length);
    const from = size;
    if (r.type === PTR) name(r.target);
    if (r.type === SRV) { put(u16(0)); put(u16(0)); put(u16(r.port)); name(r.target); }
    if (r.type === TXT) put(Buffer.from('\x09txtvers=1', 'latin1'));
    if (r.type === A) put(Buffer.from(r.ip.split('.').map(Number)));
    length.writeUInt16BE(size - from);
  }
  return Buffer.concat(parts);
}

/** The questions of a query; null for an answer. */
function questionsOf(msg) {
  if (msg[2] & 0x80) return null;
  let at = 12;
  const nameAt = (p) => {
    const labels = [];
    let end = 0;
    for (let hops = 0; msg.readUInt8(p);) {
      if (msg[p] >= 0xc0) {
        if (++hops > 20) throw new RangeError('loop');
        end ||= p + 2;
        p = msg.readUInt16BE(p) & 0x3fff;
      } else {
        labels.push(msg.toString('utf8', p + 1, p + 1 + msg[p]));
        p += 1 + msg[p];
      }
    }
    return [labels, end || p + 1];
  };
  return Array.from({ length: msg.readUInt16BE(4) }, () => {
    const [labels, end] = nameAt(at);
    at = end + 4;
    return { name: labels, type: msg.readUInt16BE(end) };
  });
}

function advertise() {
  const say = (m) => (process.send ? process.connected && process.send(m) : console.log(JSON.stringify(m)));
  const mine = [LOOPBACK, ...cards];
  const type = (s) => [s.svc, '_tcp', 'local'];
  const same = (a, b) => a.join('\0').toLowerCase() === b.join('\0').toLowerCase();
  const recordsOf = (s, card) => ({
    ptr: { name: type(s), type: PTR, target: [s.name, ...type(s)] },
    srv: { name: [s.name, ...type(s)], type: SRV, port: s.port, target: [s.host, 'local'] },
    txt: { name: [s.name, ...type(s)], type: TXT },
    a: s.ips.map((ip) => ({ name: [s.host, 'local'], type: A, ip: ip === 'card' ? card : ip })),
  });
  const offered = (card) => SERVICES.filter((s) => !s.only || s.only === card);
  const answer = (questions, card) => {
    const answers = []; const extra = [];
    for (const q of questions) {
      for (const s of offered(card)) {
        const r = recordsOf(s, card);
        const wants = (t) => q.type === t || q.type === ANY;
        if (wants(PTR) && same(q.name, r.ptr.name)) { answers.push(r.ptr); if (!s.bare) extra.push(r.srv, r.txt, ...r.a); }
        if (wants(SRV) && same(q.name, r.srv.name)) { answers.push(r.srv); if (!s.bare) extra.push(...r.a); }
        if (wants(TXT) && same(q.name, r.txt.name)) answers.push(r.txt);
        if (wants(A) && same(q.name, r.a[0].name)) answers.push(...r.a);
      }
    }
    return { answers, extra };
  };

  // Answers a search must not be misled by. Sent only to a search on this machine.
  const rude = (label, name, more) => {
    const s = { name, svc: label, port: 6599, host: 'made-up-rude', ips: ['192.0.2.66'] };
    const r = recordsOf(s, LOOPBACK);
    return encode({ answers: [r.ptr, { ...r.srv, ...more }, ...r.a] });
  };
  const good = rude('_mysql', 'Rude Truncated');
  const misbehaving = [
    Buffer.from('not a DNS message at all'), Buffer.alloc(0), Buffer.from([0, 0, 0x84]),
    good.subarray(0, good.length - 7),
    Buffer.concat([Buffer.from([0, 0, 0x84, 0, 0, 0, 0, 1, 0, 0, 0, 0]), u16(0xc00c)]),   // a name that points at itself
    rude('_mysql', 'Rude No Port', { port: 0 }),
    rude('_mysql', 'Rude Gone', { ttl: 0 }),                                               // a goodbye
    rude('_made-up-lamp', 'Rude Lamp'), rude('constructor', 'Rude Word'),
    encode({ flags: 0, answers: [recordsOf({ name: 'Rude Question', svc: '_mysql', port: 6598, host: 'made-up-rude', ips: ['192.0.2.66'] }).srv] }),   // a question, not an answer
  ];

  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const shout = async (message) => {
    for (const card of mine) {
      try { socket.setMulticastInterface(card); } catch { continue; }
      await new Promise((r) => socket.send(message(card), 5353, GROUP, r));
    }
  };
  socket.on('error', (e) => { say({ error: `UDP 5353: ${e.message}` }); process.exit(1); });
  socket.on('message', (msg, from) => {
    let questions;
    try { questions = questionsOf(msg); } catch { return; }
    if (!questions) return;
    const local = mine.includes(from.address);
    const card = local ? from.address : cards[0];
    const reply = answer(questions, card);
    if (!reply.answers.length) return;
    // From another port than 5353: a one-shot question, answered directly with
    // its id and questions repeated and a short life (RFC 6762, 6.7).
    if (from.port === 5353) { shout((c) => encode({ ...answer(questions, c), flush: true })); return; }
    if (local) for (const bad of misbehaving) socket.send(bad, from.port, from.address);
    socket.send(encode({ ...reply, id: msg.readUInt16BE(0), questions, ttl: 10 }), from.port, from.address);
    say({ askedFrom: from.address });
  });

  const everything = (ttl) => (card) => {
    const all = offered(card).map((s) => recordsOf(s, card));
    return encode({ answers: all.flatMap((r) => [r.ptr, r.srv, r.txt, ...r.a]), flush: true, ttl });
  };
  let leaving = false;
  const leave = async () => { if (leaving) return; leaving = true; await shout(everything(0)); process.exit(0); };
  process.on('message', leave);
  process.on('disconnect', leave);
  process.on('SIGINT', leave);
  // No probing for name conflicts first: the names are made up for this test.
  socket.bind(5353, async () => {
    const joined = mine.filter((card) => { try { socket.addMembership(GROUP, card); return true; } catch { return false; } });
    await shout(everything(30));
    say({ ready: joined });
  });
}

// ------------------------------------------------------------------- the checks
async function verify() {
  const { announcedServers, usualPorts } = await import('../server/discovery.js');
  const { default: express } = await import('express');
  const { default: route } = await import('../server/routes/discover.js');

  let failed = 0;
  const check = (name, ok, got) => { if (!ok) failed += 1; console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : `\n      got ${JSON.stringify(got)?.slice(0, 900)}`}`); };

  // Nothing in this process may open a connection to a database's usual port.
  const usual = new Set(usualPorts().map((p) => p.port));
  const connect = net.connect;
  let intercepted = 0; let ownPort = 0;
  net.connect = (...args) => {
    if (!usual.has(Number(args[0]?.port)) || Number(args[0].port) === ownPort) return connect(...args);
    intercepted += 1;
    const s = new net.Socket();
    setImmediate(() => s.destroy(new Error('not dialled in this check')));
    return s;
  };

  const child = fork(fileURLToPath(import.meta.url), ['advertise']);
  const askedFrom = new Set();
  const ready = await new Promise((resolve) => {
    child.on('message', (m) => { if (m.askedFrom) askedFrom.add(m.askedFrom); else resolve(m); });
    child.on('exit', (code) => resolve({ error: `the responder stopped (${code})` }));
    setTimeout(() => resolve({ error: 'the responder did not start in 20 s' }), 20000).unref();
  });
  if (ready.error) { console.log(`FAIL  ${ready.error}`); child.kill(); process.exit(1); }
  console.log(`responder: process ${child.pid}, multicast ${GROUP}:5353, network cards ${ready.ready.join(', ')}`);

  // Other machines may announce real servers: look only at what this test made up.
  const ports = new Set([6598, 6599, ...SERVICES.map((s) => s.port)]);
  const ours = (list) => list.filter((s) => ports.has(s.port) || /^Rude/.test(s.name) || SERVICES.some((x) => x.name === s.name))
    .map((s) => `${s.source} ${s.type} "${s.name}" ${s.host}:${s.port}`).sort();
  const expected = (card, { loopback = false } = {}) => [
    `announced postgresql "Otter Orders v1.2" ${card}:6543`,
    'announced mysql "Żubr & Søn" 192.0.2.10:3399',
    `announced mongodb "Finch Documents" ${card}:27099`,
    'announced redis "Newt Cache" 192.0.2.11:6400',
    ...(loopback ? [`announced couchdb "Wren Indoors" ${LOOPBACK}:5999`] : []),
  ].sort();
  const sameList = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // A server on several cards is one server, at any of its addresses.
  const matches = (got, on, opt) => on.some((a) => on.some((b) => sameList(got, expected(a, opt).map((l) => (l.includes('Finch') ? l.replace(a, b) : l)).sort())));

  if (cards.length) {
    const found = ours(await announcedServers());
    check(`the default search finds every made-up server with its engine, address and port (${cards.length} network card${cards.length > 1 ? 's' : ''})`, matches(found, cards), found);
    check('it asked through each network card, from that card\'s own address', cards.every((c) => askedFrom.has(c)), [...askedFrom]);
  } else console.log('note  no network card is up: only this machine\'s loopback is checked');

  askedFrom.clear();
  const all = [LOOPBACK, ...cards];
  const many = ours(await announcedServers({ interfaces: [...all, '192.0.2.1'] }));
  check(`over ${all.length} cards and one that is gone, answers are merged and a server on one card only is found`, matches(many, all, { loopback: true }), many);
  check('each of those cards was asked', all.every((c) => askedFrom.has(c)), [...askedFrom]);
  check('unknown services, goodbyes, questions and malformed answers are not listed', !many.some((s) => /Rude|Lamp/.test(s)), many);

  // The route the "Find servers" window calls.
  const server = express().use('/api/discover', route).listen(0, LOOPBACK);
  await once(server, 'listening');
  ownPort = server.address().port;
  const ask = async () => { const t = Date.now(); const r = await (await fetch(`http://${LOOPBACK}:${ownPort}/api/discover`)).json(); return { ...r, ms: Date.now() - t }; };
  if (cards.length) {
    const r = await ask();
    check('GET /api/discover returns the same servers', r.success && matches(ours(r.servers), cards), r.success ? ours(r.servers) : r);
  }

  child.removeAllListeners('exit');
  child.send('goodbye');
  const [code] = await once(child, 'exit');
  check('the responder said goodbye and left', code === 0, code);

  const LIMIT = 4000;   // the search listens for 1.5 s; the rest is slack for a busy machine
  const silent = dgram.createSocket('udp4').bind(0, LOOPBACK);
  await once(silent, 'listening');
  const timed = async (p) => { const t = Date.now(); const list = await p; return { list, ms: Date.now() - t }; };
  const quiet = await Promise.all([
    timed(announcedServers({ interfaces: [LOOPBACK], to: { address: LOOPBACK, port: silent.address().port } })),
    timed(announcedServers({ interfaces: [] })),
    timed(announcedServers({ interfaces: ['192.0.2.1'] })),
  ]);
  check('nobody answers, no network, or only a dead card: an empty list, in time', quiet.every((q) => q.list.length === 0 && q.ms < LIMIT), quiet);
  const after = await ask();
  check('the route answers in time, without the servers that left', after.success && !ours(after.servers).length && after.ms < LIMIT, { ms: after.ms, found: ours(after.servers || []) });
  check('no database port was dialled', intercepted > 0 && intercepted % usual.size === 0, { intercepted, usual: usual.size });
  silent.close();
  server.close();
  server.closeAllConnections();

  console.log(failed ? `\n${failed} check${failed > 1 ? 's' : ''} failed` : '\nDISCOVERY OK');
  process.exitCode = failed ? 1 : 0;
}

if (process.argv[2] === 'advertise') advertise();
else await verify();
