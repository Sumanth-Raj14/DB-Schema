import React, { useState } from 'react';
import { useSchema } from '../contexts/SchemaContext';

// Shown while the server refuses this tab's saves because the model was saved since.
// Not a dialog: nothing is chosen until the person presses one of the two buttons.
export default function SaveConflictBar() {
  const { saveConflict, keepMine, loadFromServer, toast } = useSchema();
  const [busy, setBusy] = useState(false);
  if (!saveConflict) return null;

  const choose = async (act) => {
    setBusy(true);
    let done = false;
    try { done = (await act()) !== false; } catch { /* told below */ }
    if (!done) toast('Could not do that, so nothing was changed. Try again.', 'error');
    setBusy(false);
  };

  return (
    <div
      role="alert"
      style={{
        position: 'fixed', left: '50%', bottom: 16, transform: 'translateX(-50%)', zIndex: 10000,
        width: 'min(640px, 92vw)', padding: '12px 16px', borderRadius: 8, fontSize: 13, lineHeight: 1.5,
        background: 'var(--bg-panel)', color: 'var(--text-main)', border: '1px solid var(--accent-red)',
      }}
    >
      <strong>Your changes are not saved.</strong>
      <p style={{ margin: '4px 0 10px' }}>
        Another person or another tab saved this model after you opened it. The version you do not choose is kept in Team Collaboration, under Server Versions.
      </p>
      <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => choose(loadFromServer)}>Load the saved version</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => choose(keepMine)}>Keep my version</button>
      </div>
    </div>
  );
}
