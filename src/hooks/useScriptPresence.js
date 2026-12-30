// Who else has this saved script open, from the collaboration socket. Presence only:
// no text is shared. Stays quiet when the server has collaboration off or nobody is signed in.
import { useEffect, useRef, useState } from 'react';
import { api, auth } from '../utils/api';

const RETRY_MS = 5000;

export function useScriptPresence(scriptId) {
  const [seen, setSeen] = useState({ me: null, peers: [] });
  const socket = useRef(null);
  const where = useRef('');

  useEffect(() => {
    where.current = scriptId ? `script:${scriptId}` : '';
    if (socket.current?.joined) socket.current.send(JSON.stringify({ type: 'where', where: where.current }));
  }, [scriptId]);

  useEffect(() => {
    let stopped = false;
    let retry = null;
    const connect = () => {
      const token = auth.getToken();
      if (stopped || !token) return;
      const url = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/collab`;
      // The token travels as a subprotocol, never in the URL.
      const ws = new WebSocket(url, ['collab', `bearer.${token}`]);
      let opened = false;
      ws.onopen = () => { opened = true; ws.send(JSON.stringify({ type: 'hello', room: 'scripts' })); };
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === 'welcome') {
          ws.joined = true;
          ws.send(JSON.stringify({ type: 'where', where: where.current }));
        }
        if (msg.peers) setSeen((cur) => ({ me: msg.id ?? cur.me, peers: msg.peers }));
      };
      ws.onclose = (e) => {
        setSeen({ me: null, peers: [] });
        // Refused, signed out or cut off for flooding: asking again would get the same answer.
        if (!stopped && opened && e.code !== 4001 && e.code !== 1008) retry = setTimeout(connect, RETRY_MS);
      };
      socket.current = ws;
    };
    (async () => { if ((await api.health())?.collab) connect(); })().catch(() => {});   // no server, no presence
    return () => {
      stopped = true;
      clearTimeout(retry);
      socket.current?.close();
      socket.current = null;
    };
  }, []);

  if (!scriptId) return [];
  // My own other tabs carry my name, so they are left out.
  const mine = seen.peers.find((p) => p.id === seen.me)?.name;
  return [...new Set(seen.peers.filter((p) => p.where === `script:${scriptId}` && p.name !== mine).map((p) => p.name))];
}
