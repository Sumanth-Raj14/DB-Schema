// The SQL editor's "type together": the saved script in one tab, shared with whoever else
// does the same. utils/sharedScript.js holds the shared text; this mirrors it into the editor.
// It needs the collaboration socket, as "also has this script open" does.
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { EditorView, ExternalChange } from '@uiw/react-codemirror';
import { EditorState, Transaction } from '@codemirror/state';
import { api, auth } from '../utils/api';
import { difference, sharedScript } from '../utils/sharedScript';

// Someone else's change: not sent back as typing, and not for this editor's undo.
const REMOTE = [Transaction.remote.of(true), Transaction.addToHistory.of(false)];
const typedHere = (tr) => tr.docChanged && !tr.annotation(Transaction.remote) && !tr.annotation(ExternalChange);

// Replace only the part that differs, so the caret stays where it was.
function show(view, text) {
  const old = view.state.doc.toString();
  if (old === text) return;
  const [from, to, insert] = difference(old, text);
  view.dispatch({ changes: { from, to, insert }, annotations: REMOTE });
}

// The token travels as a subprotocol, never in the address.
function connect() {
  const token = auth.getToken();
  const url = `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.host}/collab`;
  return new WebSocket(url, token ? ['collab', `bearer.${token}`] : ['collab']);
}

// A function, so that the words are looked up when shown, in the language then loaded.
const why = (reason) => ({
  gone: { error: 'The script was deleted, so typing together stopped. Your text is still in this tab.' },
  signedOut: { error: 'You were signed out, so typing together stopped. Your text is still in this tab.' },
  readOnly: { error: 'Your account can only read, so typing together stopped. Your text is still in this tab.' },
  tooBig: { error: 'This text is too long to type together. Your text is still in this tab.' },
  full: { error: 'This server has no room for another shared script or person right now.' },
  unreachable: { error: 'The server could not be reached, so typing together did not start.' },
  noRoom: { error: 'Close a tab first: your own text has to be kept in a new one.' },
}[reason]?.error);

export function useSharedScript({ connKey, activeId, tabs, viewRef, updateTab, keepText, toast }) {
  const [available, setAvailable] = useState(false);
  const [info, setInfo] = useState(null); // { session, connKey, tabId, scriptId, joined, online, canType, count }
  const now = useRef({});                  // what the callbacks need, as of the last render

  useEffect(() => {
    Promise.resolve(api.health?.()).then((h) => setAvailable(!!h?.collab)).catch(() => {});
  }, []);

  const session = info?.session;
  const sharedTab = info && tabs.find((t) => t.id === info.tabId);
  // The tab was closed, got another script or belongs to another connection now.
  const left = !!info && (info.connKey !== connKey || sharedTab?.scriptId !== info.scriptId);
  const here = !!info && !left && info.tabId === activeId;
  const viewing = here && info.joined; // the editor on screen is the shared one
  const viewOnly = viewing && !info.canType;

  useLayoutEffect(() => { now.current = { connKey, activeId, tabs, keepText }; });
  if (left) setInfo(null); // while rendering, as React has it for state that follows other state
  useEffect(() => () => session?.stop(), [session]);

  const start = (tab) => {
    const tabId = tab.id;
    const showsTab = () => now.current.connKey === connKey && now.current.activeId === tabId;
    const own = () => now.current.tabs.find((t) => t.id === tabId);
    const mine = (patch) => setInfo((cur) => (cur?.session === next ? patch && { ...cur, ...patch } : cur));
    const next = sharedScript({
      scriptId: tab.scriptId,
      connect,
      getText: () => (viewRef.current && showsTab() ? viewRef.current.state.doc.toString() : own()?.sql ?? ''),
      getBase: () => own()?.baseSql ?? '',
      onText: (text, keep) => {
        if (keep !== null) {
          if (!now.current.keepText(keep)) return false;
          toast('Your text differed from the shared one, so it is kept in a new tab', 'info');
        }
        if (viewRef.current && showsTab()) show(viewRef.current, text);
        updateTab(tabId, { sql: text });
        return true;
      },
      onState: (patch) => mine(patch),
      onEnd: (reason, detail) => { toast(why(reason) || `Typing together stopped: ${detail}`, 'error'); mine(null); },
    });
    setInfo({ session: next, connKey, tabId, scriptId: tab.scriptId, joined: false, online: true, canType: false, count: 1 });
  };

  const extension = useMemo(() => [
    // A viewer's editor shows what others type and takes nothing.
    viewOnly ? EditorState.transactionFilter.of((tr) => (typedHere(tr) ? [] : tr)) : [],
    viewing ? EditorView.updateListener.of((u) => {
      for (const tr of u.transactions) if (typedHere(tr)) session.local(tr.changes);
    }) : [],
  ], [viewing, viewOnly, session]);

  return {
    available, here, viewing, viewOnly, extension, start,
    stop: () => setInfo(null),
    read: () => session.text(),
    joined: !!info?.joined,
    online: !!info?.online,
    count: info?.count,
  };
}
