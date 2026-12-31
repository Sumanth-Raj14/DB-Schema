import React, { useEffect, useState } from 'react';
import { X, Cloud } from 'lucide-react';
import { api } from '../utils/api';
import base from './RestoreModal.module.css';
import extra from './ActionModal.module.css';
import { dialog } from '../utils/dialog';

const PROVIDERS = [
  { id: 'aws', label: 'Amazon Web Services', scope: 'region', placeholder: 'us-east-1' },
  { id: 'gcp', label: 'Google Cloud', scope: 'project', placeholder: 'my-project-id' },
  { id: 'azure', label: 'Microsoft Azure', scope: 'subscription', placeholder: 'subscription id' },
];

/**
 * CloudDiscoveryModal — list the managed databases in a cloud account and turn
 * one into a connection.
 *
 * Read-only by design: the server only ever LISTS. A provider whose SDK is not
 * installed comes back as guidance ("npm install …"), not an error page. Picking
 * an instance pre-fills the connection form rather than saving it — the cloud
 * API does not hand out database passwords, and saving a connection that cannot
 * connect is worse than not saving one.
 */
export default function CloudDiscoveryModal({ onUse, onClose }) {
  const [providers, setProviders] = useState(null);
  const [provider, setProvider] = useState('aws');
  const [scope, setScope] = useState('');
  const [listing, setListing] = useState(null);   // server result
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.cloudProviders()
      .then((r) => (r.success ? setProviders(r.providers) : setError(r.error)))
      .catch((e) => setError(e.message));
  }, []);

  const meta = PROVIDERS.find((p) => p.id === provider);
  const status = providers?.[provider];

  const list = async () => {
    setBusy(true); setError(null); setListing(null);
    try {
      setListing(await api.cloudInstances(provider, { [meta.scope]: scope || undefined }));
    } catch (e) { setError(e.message); } finally { setBusy(false); }
  };

  const use = async (instance) => {
    setError(null);
    const r = await api.cloudConnection(instance, {});
    if (r.success) { onUse?.(r.connection); onClose?.(); } else setError(r.error);
  };

  return (
    <div className={base.backdrop} onClick={onClose}>
      <div className={[base.modal, 'u-width-min-820px-96vw'].filter(Boolean).join(' ')} onClick={(e) => e.stopPropagation()} {...dialog} aria-label="Cloud databases">
        <div className={base.head}>
          <div>
            <h2 className={base.title}><Cloud size={17} /> Databases in your cloud account</h2>
            <p className={base.sub}>Read-only: this lists managed databases and never changes a cloud resource. Credentials come from the server&apos;s own cloud login.</p>
          </div>
          <button data-dialog-close className={base.iconBtn} onClick={onClose} aria-label="Close"><X size={17} /></button>
        </div>

        <div className={base.body}>
          <div className={extra.row} role="radiogroup" aria-label="Cloud provider">
            {PROVIDERS.map((p) => (
              <label key={p.id} className={base.check}>
                <input type="radio" name="cloud-provider" checked={provider === p.id} onChange={() => { setProvider(p.id); setListing(null); }} />
                {p.label}
                {providers && !providers[p.id]?.available && <span className={extra.muted}> (SDK not installed)</span>}
              </label>
            ))}
          </div>

          {status && !status.available && (
            <div className={base.warn} role="note" aria-label="Setup needed">
              {meta.label} discovery needs the <code>{status.install}</code> package on the server. Install it with
              {' '}<code>npm install {status.install}</code>, restart the server, and sign the server in to the cloud (for AWS: the usual AWS credentials).
            </div>
          )}

          <div className={extra.row}>
            <label className={extra.field}>{meta.scope[0].toUpperCase() + meta.scope.slice(1)}
              <input value={scope} onChange={(e) => setScope(e.target.value)} placeholder={meta.placeholder} aria-label={`${meta.label} ${meta.scope}`} />
            </label>
            <button className={extra.btnPrimary} onClick={list} disabled={busy}>{busy ? 'Listing…' : 'List databases'}</button>
          </div>

          {error && <div className={base.errBox} role="alert">{error}</div>}
          {listing && !listing.success && (
            <div className={base.errBox} role="alert">{listing.error}</div>
          )}
          {listing?.warning && <div className={base.warn} role="note">{listing.warning}</div>}
          {listing?.success && (
            <table className={extra.table} aria-label="Cloud instances">
              <thead><tr><th>Name</th><th>Engine</th><th>Endpoint</th><th>Status</th><th></th></tr></thead>
              <tbody>
                {listing.instances.map((i) => (
                  <tr key={`${i.provider}-${i.id || i.name}`}>
                    <td className={extra.mono}>{i.name}</td>
                    <td>{i.engine}{i.engineVersion ? ` ${i.engineVersion}` : ''}</td>
                    <td className={extra.mono}>{i.host ? `${i.host}:${i.port || ''}` : '—'}</td>
                    <td>{i.status}</td>
                    <td>
                      <button className={base.btnGhost} disabled={!i.connectable || !i.connectionType}
                        title={!i.connectable ? 'Not reachable yet — it may be stopped or still starting' : !i.connectionType ? 'No matching connection type' : 'Fill in a new connection from this database'}
                        onClick={() => use(i)}>Use</button>
                    </td>
                  </tr>
                ))}
                {!listing.instances.length && <tr><td colSpan={5} className={extra.muted}>No managed databases found in that {meta.scope}.</td></tr>}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
