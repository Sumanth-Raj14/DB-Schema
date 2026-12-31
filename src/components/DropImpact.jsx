import React from 'react';

const box = { padding: '8px 11px', border: '1px solid var(--border-color, #333)', borderRadius: 8, fontSize: 12, lineHeight: 1.55 };

/**
 * What a drop reaches, from the /admin/dependencies answer: shown before the
 * name is typed back. `undefined` is still loading, anything unsuccessful is
 * "not checked" - never silence, which would read as "nothing depends on it".
 */
export default function DropImpact({ impact }) {
  if (impact === undefined) return <div style={box}>Checking what depends on this…</div>;
  if (!impact?.success || impact.unchecked) return <div style={box}>What depends on this could not be checked.</div>;
  const keys = [...new Set((impact.referencedBy || []).map((r) => `${r.table} (${r.columns.join(', ')})`))];
  const mentions = impact.mentionedBy || [];
  if (!keys.length && !impact.summary && !mentions.length && !impact.partial) return null;
  return (
    <div style={box}>
      {keys.length > 0 && <div>Tables that point at this through foreign keys: <strong>{keys.join(', ')}</strong></div>}
      {impact.summary && <div>{impact.summary}</div>}
      {mentions.length > 0 && <div>Views or triggers that mention it by name: <strong>{mentions.join(', ')}</strong></div>}
      {impact.partial && <div>This engine keeps no list of what depends on an object, so anything not shown here has not been checked.</div>}
    </div>
  );
}
