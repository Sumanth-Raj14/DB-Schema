import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { api } from '../utils/api';
import DriverManagerModal from './DriverManagerModal';
import ConnectionPortability from './ConnectionPortability';
import CloudDiscoveryModal from './CloudDiscoveryModal';
import DiscoveryModal from './DiscoveryModal';
import SyncModal from './SyncModal';
import { useSchema } from '../contexts/SchemaContext';
import { SSL_MODES, labelMode, describeMode, modeStrength, authenticatesServer, requiresTls } from '../utils/sslModes';
import styles from './ConnectionManager.module.css';
import { Database, Plus, Plug, Trash2, RefreshCw, Terminal, X, Loader, AlertTriangle, Save, Star, Pencil, Copy, Shield, CheckCircle2, Clock, FolderClosed, Network, Zap, ChevronDown, ChevronRight, Cloud, Radar } from 'lucide-react';
import { ENGINES, ENGINE_LABELS, ENGINE_BY_TYPE, ENGINE_GROUPS, SUPPORT_NOTE, NATIVE_COUNT, chipCode, defaultPortFor, isFileBased, addPluginEngines } from '../utils/engines';
import { loadFavorites, toggleFavorite, loadRecent, pushRecent, pruneMissing } from '../utils/connectionPrefs';
import { forget } from '../utils/schemaCache';
import { envOf, isProduction } from '../utils/environment';
import { sslPathHints, loadPrefs } from '../utils/appPrefs';
import Diagnostics from './Diagnostics';
import FilePathField from './FilePathField';


// Chip code comes from utils/engines (derived, never blank); the tint stays
// here because it is a styling choice keyed on the wire family.
const CHIP_TINT = {
  postgres: 'chipBlue', mysql: 'chipOrange', tds: 'chipRed', file: 'chipGreen',
  redis: 'chipRed', elasticsearch: 'chipOrange', cassandra: 'chipBlue', neo4j: 'chipGreen',
  oracle: 'chipRed', mongodb: 'chipGreen', snowflake: 'chipBlue', bigquery: 'chipBlue',
  databricks: 'chipOrange', jdbc: 'chipOrange', odbc: 'chipBlue',
  questdb: 'chipRed', influxdb: 'chipBlue', prometheus: 'chipOrange', opentsdb: 'chipGreen', graphite: 'chipGreen',
};

// What the three sign-in fields mean where it is not a database, a user and a password.
const DATABASE_LABELS = { influxdb: 'Database or bucket', prometheus: 'Path prefix', bigquery: 'Project ID', databricks: 'Catalog' };
const USER_LABELS = { influxdb: 'User or organisation', prometheus: 'User or tenant' };
const PASSWORD_LABELS = { influxdb: 'Password or token', prometheus: 'Password or token', elasticsearch: 'Password or API key', snowflake: 'Password or access token', bigquery: 'Service-account key', databricks: 'Access token' };
const SIGN_IN_HINTS = {
  tds: 'For a Windows account, enter the user as DOMAIN\\user. For Microsoft Entra ID, choose it below and leave both fields empty to use the Azure sign-in of the computer running this app, or enter CLIENT_ID@TENANT_ID and the client secret.',
  influxdb: 'InfluxDB 1: the user and password, if sign-in is on. InfluxDB 2: the organisation and an API token. InfluxDB 3: only a token.',
  prometheus: 'Leave these empty if the server has no sign-in. A password alone is sent as a token, a user alone names the tenant. Grafana Mimir and Cortex need the path prefix "prometheus".',
  snowflake: 'Role and schema are optional. Blank uses your default role and the PUBLIC schema.',
  bigquery: 'Paste the whole key JSON, or give the path of the key file on the server. Blank uses the Application Default Credentials of the server.',
};
// The warehouses are reached over HTTPS under their own names, so SSH, a proxy and the TLS
// modes do not apply. Each has one setting of its own, saved where other engines keep the group.
const SETTING_LABELS = { snowflake: 'Warehouse', bigquery: 'Location', databricks: 'HTTP path' };
const SETTING_HINTS = { snowflake: 'Blank uses your default warehouse', bigquery: 'Such as EU or US. Blank: BigQuery works it out', databricks: 'Of a SQL warehouse, or just its id' };
const HOST_LABELS = { snowflake: 'Account identifier', databricks: 'Server hostname' };
const DEFAULT_SCHEMA = { snowflake: 'PUBLIC', databricks: 'default' };
const SNOWFLAKE_INIT = "ALTER SESSION SET QUERY_TAG = 'workbench';";
const NOT_FOR_WAREHOUSES = { sshEnabled: false, proxyType: '', sslMode: '', sslCert: '', sslKey: '' };
// The `subsystem` column holds the setting above for each warehouse. Other engines only keep what
// an earlier version saved there; grouping in the list is by workspace.
const kindOf = (wire) => (wire in SETTING_LABELS ? wire : '');
// Role and schema are saved as driver properties, the only ones these engines take.
const readProps = (text) => { try { return JSON.parse(text) || {}; } catch { return {}; } };
// The one sign-in besides a password that a wire has.
const AUTH_MODES = { postgres: 'aws-iam', mysql: 'aws-iam', tds: 'entra' };
// The drivers that pool; the others open a connection for each statement whatever is ticked.
const POOLS = new Set(['postgres', 'mysql', 'tds', 'questdb']);
// These have no databases to choose from.
const NO_DATABASE = new Set(['opentsdb', 'graphite']);
const chipFor = (type) => ({
  code: chipCode(type),
  tint: CHIP_TINT[ENGINE_BY_TYPE[type]?.wire] || 'chipBlue',
});

const INITIAL_FORM = {
  name: '', type: 'postgresql', host: 'localhost', port: 5432, database: '',
  username: '', password: '', filepath: '', subsystem: '', workspace: '', environment: '', connectionString: '', proxyType: '', proxyHost: '', proxyPort: 0, proxyUser: '', proxyPassword: '',
  jdbcUrl: '', jdbcJars: '', jdbcDriver: '',
  ssl: false, sslRejectUnauthorized: false, timeout: 10,
  sshEnabled: false, sshHost: '', sshPort: 22, sshUser: '', sshPassword: '', sshPrivateKey: '',
  pooled: false,
  initSql: '', keepAlive: 0, driverProps: '',
  sslMode: '', sslCa: '', sslCert: '', sslKey: '', sslKeyPassword: '', sslServerName: '',
  authMode: '', awsRegion: '', awsAccessKeyId: '', awsSecretAccessKey: '',
};

export default function ConnectionManager() {
  const { activeConnection, setActiveConnection, toast } = useSchema();
  const [connections, setConnections] = useState([]);
  const [loading, setLoading] = useState(true);
  const [testingId, setTestingId] = useState(null);
  const [driverMgrOpen, setDriverMgrOpen] = useState(false);

  const [discoverOpen, setDiscoverOpen] = useState(false); // servers on the network or this machine
  const [syncOpen, setSyncOpen] = useState(false); // snippets, bookmarks, connections via a cloud folder
  const [cloudOpen, setCloudOpen] = useState(false); // list managed databases in a cloud account
  const [testResult, setTestResult] = useState(null); // { id, success, diagnostics, error }
  const [error, setError] = useState(null);
  const [showForm, setShowForm] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [form, setForm] = useState(INITIAL_FORM);
  // Where this engine looks for client certificates when the fields are blank.
  // Shown as a hint and never auto-filled: pointing a connection at a
  // certificate the user did not choose is hard to debug, and on a shared
  // machine it could mean connecting as somebody else.
  // Below `form`: its dependency array is read during render.
  const certHints = useMemo(() => {
    if (typeof localStorage !== 'undefined' && !loadPrefs(localStorage).showSslPathHints) return null;
    const kind = ENGINE_BY_TYPE[form.type]?.wire === 'postgres' ? 'postgres'
      : ENGINE_BY_TYPE[form.type]?.wire === 'mysql' ? 'mysql' : null;
    const onWindows = typeof navigator !== 'undefined' && /win/i.test(navigator.platform || '');
    return kind ? sslPathHints(kind, onWindows ? 'win' : 'unix') : null;
  }, [form.type]);
  const formWire = ENGINE_BY_TYPE[form.type]?.wire;
  const warehouse = formWire in SETTING_LABELS;
  const otherAuth = AUTH_MODES[formWire];
  const iam = otherAuth === 'aws-iam' && form.authMode === 'aws-iam';
  // AWS takes a token over TLS only.
  const tlsMode = iam && !requiresTls(form.sslMode || 'disable') ? 'require' : form.sslMode || 'disable';
  const poolable = POOLS.has(formWire);
  const sshOn = !warehouse && form.sshEnabled;
  const proxied = !warehouse && !!form.proxyType;
  const tunnelled = sshOn || proxied;
  const driverProps = readProps(form.driverProps);
  const [saving, setSaving] = useState(false);
  const [favorites, setFavorites] = useState(() => loadFavorites());
  const [recent, setRecent] = useState(() => loadRecent());
  const [collapsedGroups, setCollapsedGroups] = useState(() => new Set()); // workspace groups collapsed by name; empty = all expanded

  const loadConnections = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await api.getConnections();
      setConnections(data.connections);
      pruneMissing(data.connections.map(c => c.id));
      setFavorites(loadFavorites());
      setRecent(loadRecent());
    } catch {
      setError('Could not reach the API server. Is the backend running?');
      setConnections([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { loadConnections(); }, [loadConnections]);

  // Engines from the server's plug-in folder join the list; the count re-renders it.
  const [, setPluginEngines] = useState(0);
  useEffect(() => {
    (async () => {
      const { engines } = await api.getPlugins();
      addPluginEngines(engines);
      setPluginEngines(engines.length);
    })().catch(() => { /* the built-in engines are all there is to show */ });
  }, []);

  const updateField = (field, value) => setForm(prev => ({ ...prev, [field]: value }));
  const setProp = (key, value) => updateField('driverProps', JSON.stringify({ ...driverProps, [key]: value || undefined }));

  const changeEngine = (type) => setForm(prev => {
    const wire = ENGINE_BY_TYPE[type]?.wire;
    const was = ENGINE_BY_TYPE[prev.type]?.wire;
    const next = { ...prev, type, port: defaultPortFor(type) };
    // Each kind keeps its own setting and driver properties, so trying another engine
    // and going back loses nothing, and a group never turns into a warehouse.
    if (kindOf(wire) !== kindOf(was)) {
      next.kept = { ...prev.kept, [kindOf(was)]: { subsystem: prev.subsystem, driverProps: prev.driverProps } };
      Object.assign(next, next.kept[kindOf(wire)] || { subsystem: '', driverProps: '' });
    }
    if (wire in SETTING_LABELS) next.host = prev.host === 'localhost' ? '' : prev.host;
    else if (was in SETTING_LABELS && !prev.host) next.host = 'localhost';
    return next;
  });

  // Of the drivers here only ODBC's can sign in as the Windows account itself: the same server, as an ODBC connection.
  const useOdbc = () => setForm((prev) => {
    const host = prev.host || 'localhost';
    const connectionString = ENGINE_BY_TYPE[prev.type]?.wire === 'tds'
      ? `Driver={SQL Server};Server=${host}${prev.port && !host.includes('\\') ? `,${prev.port}` : ''};${prev.database ? `Database=${prev.database};` : ''}Trusted_Connection=yes`
      : `Driver={PostgreSQL ODBC Driver(UNICODE)};Server=${host};Port=${prev.port || 5432};Database=${prev.database || 'postgres'}`;
    return { ...prev, type: 'odbc', port: defaultPortFor('odbc'), username: '', password: '', authMode: '', connectionString };
  });
  const resetForm = () => { setForm(INITIAL_FORM); setShowForm(false); setEditingId(null); };

  const openCreate = () => { setForm(INITIAL_FORM); setEditingId(null); setShowForm(true); };

  // A discovered cloud database pre-fills a NEW connection. It is not saved
  // here: the cloud API gives no database password, so the user adds one and
  // saves through the normal path (and its Test button).
  const openFromCloud = (def) => {
    setForm({
      ...INITIAL_FORM,
      name: def.name || '', type: def.type, host: def.host || '',
      port: def.port || defaultPortFor(def.type), database: def.database || '',
      username: def.username || '', ssl: !!def.ssl, workspace: def.group || '',
    });
    setEditingId(null);
    setShowForm(true);
  };

  const openEdit = (conn) => {
    const isWarehouse = ENGINE_BY_TYPE[conn.type]?.wire in SETTING_LABELS;
    setForm({
      name: conn.name || '', type: conn.type, host: conn.host || (isWarehouse ? '' : 'localhost'),
      port: conn.port || defaultPortFor(conn.type), database: conn.database || '',
      username: conn.username || '', password: '', // never round-trips; blank = unchanged
      filepath: conn.filepath || '', subsystem: conn.subsystem || '', workspace: conn.workspace || '', environment: conn.environment || '', connectionString: conn.connection_string || conn.connectionString || '',
      proxyType: conn.proxy_type || '', proxyHost: conn.proxy_host || '', proxyPort: conn.proxy_port || 0,
      proxyUser: conn.proxy_user || '', proxyPassword: '',
      jdbcUrl: conn.jdbc_url || '', jdbcJars: conn.jdbc_jars || '', jdbcDriver: conn.jdbc_driver || '',
      ssl: !!conn.ssl, sslRejectUnauthorized: !!conn.ssl_reject_unauthorized,
      timeout: conn.timeout || 10,
      sshEnabled: !!conn.ssh_enabled, sshHost: conn.ssh_host || '', sshPort: conn.ssh_port || 22,
      sshUser: conn.ssh_user || '', sshPassword: '', sshPrivateKey: '', // secrets blank = unchanged
      pooled: !!conn.pooled,
      initSql: conn.init_sql || '', keepAlive: conn.keep_alive || 0, driverProps: conn.driver_props || '',
      // Blank mode means the connection predates modes; the effective mode is
      // derived from the old booleans so the dropdown shows what is really in
      // force rather than "disable" on an encrypted connection.
      sslMode: conn.ssl_mode || (conn.ssl ? (conn.ssl_reject_unauthorized ? 'verify-full' : 'prefer') : 'disable'),
      sslCa: conn.ssl_ca || '', sslCert: conn.ssl_cert || '', sslKey: conn.ssl_key || '',
      sslKeyPassword: '', sslServerName: conn.ssl_server_name || '',
      authMode: conn.auth_mode || '', awsRegion: conn.aws_region || '',
      awsAccessKeyId: conn.aws_access_key_id || '', awsSecretAccessKey: '',
      // The old form let a BigQuery project be given as the host, which the driver still reads.
      ...(conn.type === 'bigquery' && !conn.database && conn.host !== 'localhost' && { database: conn.host || '' }),
    });
    setEditingId(conn.id);
    setShowForm(true);
  };

  const handleSave = async () => {
    if (!form.name.trim()) { toast('Connection name is required', 'error'); return; }
    setSaving(true);
    try {
      const body = { ...form };
      const wire = ENGINE_BY_TYPE[body.type]?.wire;
      delete body.kept;
      // Hidden for a warehouse, and a tunnel or a proxy would break it.
      if (wire in SETTING_LABELS) Object.assign(body, NOT_FOR_WAREHOUSES);
      if (body.authMode !== AUTH_MODES[wire]) body.authMode = '';
      if (body.authMode === 'aws-iam' && !requiresTls(body.sslMode || 'disable')) body.sslMode = 'require';
      if (wire === 'bigquery') body.host = '';   // the project is in `database`
      // Keep the legacy ssl / ssl_reject_unauthorized columns consistent with
      // the mode. They are still read by anything that has not been updated,
      // and a stale pair contradicting the mode is worse than either alone.
      const m = body.sslMode || 'disable';
      body.ssl = m !== 'disable' && m !== 'allow';
      body.sslRejectUnauthorized = authenticatesServer(m);
      if (isFileBased(body.type)) {
        body.host = ''; body.port = 0; body.database = ''; body.username = '';
        if (body.type !== 'sqlite') body.password = '';   // SQLite keeps it: the encryption key
      } else {
        body.filepath = '';
      }
      if (editingId) {
        await api.updateConnection(editingId, body);
        forget(editingId); // it may be another server now
        if (activeConnection?.id === editingId) setActiveConnection((await api.getConnections()).connections.find((c) => c.id === editingId) || null);
        toast('Connection updated', 'success');
      } else {
        await api.createConnection(body);
        toast('Connection created', 'success');
      }
      resetForm();
      loadConnections();
    } catch (err) {
      toast(`Error: ${err.message}`, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleTest = async (id) => {
    setTestingId(id);
    setTestResult(null);
    try {
      const result = await api.testConnection(id);
      setTestResult({ id, ...result });
      toast(result.success ? 'Connection successful' : `Test failed: ${result.diagnostics?.title || result.error}`, result.success ? 'success' : 'error');
    } catch (err) {
      setTestResult({ id, success: false, error: err.message });
      toast(`Error: ${err.message}`, 'error');
    } finally {
      setTestingId(null);
    }
  };

  const handleDuplicate = async (id) => {
    try {
      await api.duplicateConnection(id);
      toast('Connection duplicated', 'success');
      loadConnections();
    } catch (err) {
      toast(`Duplicate failed: ${err.message}`, 'error');
    }
  };

  const handleDelete = async (id) => {
    try {
      await api.deleteConnection(id);
      forget(id);
      toast('Connection deleted', 'info');
      loadConnections();
      if (activeConnection?.id === id) setActiveConnection(null);
    } catch (err) {
      toast(`Delete failed: ${err.message}`, 'error');
    }
  };

  const handleConnect = (conn) => {
    if (activeConnection?.id === conn.id) {
      setActiveConnection(null);
      toast('Disconnected', 'info');
    } else {
      setActiveConnection(conn);
      setRecent(pushRecent(conn.id));
      toast(`Connected to ${conn.name}`, 'success');
    }
  };

  const handleToggleFav = (id) => setFavorites(new Set(toggleFavorite(id)));

  const toggleGroup = (name) => setCollapsedGroups(prev => {
    const next = new Set(prev);
    if (next.has(name)) next.delete(name); else next.add(name);
    return next;
  });

  const rowProps = (conn) => ({
    conn,
    isActive: activeConnection?.id === conn.id,
    isTesting: testingId === conn.id,
    isFav: favorites.has(conn.id),
    testResult: testResult?.id === conn.id ? testResult : null,
    onConnect: handleConnect, onTest: handleTest, onEdit: openEdit,
    onDuplicate: handleDuplicate, onDelete: handleDelete, onToggleFav: handleToggleFav,
  });

  // Sections: Favorites, Recent (excluding favorites), then all grouped by workspace.
  const favList = connections.filter(c => favorites.has(c.id));
  const recentList = recent.map(id => connections.find(c => c.id === id)).filter(Boolean).filter(c => !favorites.has(c.id)).slice(0, 5);
  const groups = {};
  connections.forEach(c => { const g = (c.workspace || '').trim() || 'Ungrouped'; (groups[g] = groups[g] || []).push(c); });
  // Named workspaces first (alphabetical), then the catch-all "Ungrouped" group last.
  const groupNames = [
    ...Object.keys(groups).filter(g => g !== 'Ungrouped').sort((a, b) => a.localeCompare(b)),
    ...(groups.Ungrouped ? ['Ungrouped'] : []),
  ];
  // Existing workspace names for the datalist so a group can be reused or a new one typed.
  const workspaceOptions = [...new Set(connections.map(c => (c.workspace || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));

  return (
    <>
    {discoverOpen && <DiscoveryModal onUse={openFromCloud} onSaved={loadConnections} onClose={() => setDiscoverOpen(false)} toast={toast} />}
    {syncOpen && <SyncModal onClose={() => setSyncOpen(false)} onDone={loadConnections} toast={toast} />}
    {cloudOpen && <CloudDiscoveryModal onUse={openFromCloud} onClose={() => setCloudOpen(false)} />}
    <div className={styles.page}>
      <div className={styles.column}>
        <div className={styles.pageHeader}>
          <div className={styles.pageHeaderText}>
            <h2 className={styles.pageTitle}>Database Connections</h2>
            <span className={styles.pageSub}>
              {loading ? 'Loading…' : `${connections.length} connection${connections.length !== 1 ? 's' : ''}`}
            </span>
          </div>
          <div className={styles.pageActions}>
            <button className="btn" onClick={() => setDiscoverOpen(true)} title="Find database servers on your network or this computer">
              <Radar size={14} /> Find servers…
            </button>
            <button className="btn" onClick={() => setCloudOpen(true)} title="List managed databases in AWS, Google Cloud or Azure">
              <Cloud size={14} /> Cloud…
            </button>
            <button className="btn" onClick={() => setSyncOpen(true)} title="Sync snippets, bookmarks and connections through Google Drive, Dropbox or OneDrive">
              <RefreshCw size={14} /> Sync…
            </button>
            <ConnectionPortability onImported={loadConnections} toast={toast} />
            <button className="btn" onClick={loadConnections} disabled={loading} title="Refresh connections">
              <RefreshCw size={14} className={loading ? styles.spin : ''} /> Refresh
            </button>
            {showForm ? (
              <button className="btn" onClick={resetForm}>
                <X size={14} /> Cancel
              </button>
            ) : (
              <button className="btn btn-primary" onClick={openCreate}>
                <Plus size={14} /> New connection
              </button>
            )}
          </div>
        </div>

        {showForm && (
          <div className={styles.form}>
            <div className={styles.formTitle}>{editingId ? 'Edit connection' : 'New connection'}</div>
            <div className={styles.formRow}>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Name</span>
                <input className={styles.formInput} placeholder="Connection name" value={form.name} onChange={e => updateField('name', e.target.value)} />
              </label>
            </div>
            {form.type === 'jdbc' && (
              <>
                <div className={styles.formRow}>
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>Driver</span>
                    {/* Without this a JDBC connection needed the user to source
                        the jar and know the driver class and URL syntax. */}
                    <button type="button" className={[styles.formSelect, 'u-text-align-left u-cursor-pointer'].filter(Boolean).join(' ')}
                      onClick={() => setDriverMgrOpen(true)}>
                      Browse &amp; install drivers…
                    </button>
                    <span className={styles.formHint}>
                      Pick a database and the jar is fetched from Maven Central; the URL and driver
                      class below are filled in for you.
                    </span>
                  </label>
                </div>
                <div className={styles.formRow}>
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>JDBC URL</span>
                    <input
                      className={styles.formInput}
                      placeholder="jdbc:db2://host:50000/SAMPLE"
                      value={form.jdbcUrl}
                      onChange={e => updateField('jdbcUrl', e.target.value)}
                    />
                  </label>
                </div>
                <div className={styles.formRow}>
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>Driver .jar file(s)</span>
                    <textarea
                      className={[styles.formInput, 'u-resize-vertical u-font-family-monospace u-font-size-11px'].filter(Boolean).join(' ')}
                      rows={2}
                      placeholder="C:\drivers\db2jcc4.jar ; C:\drivers\db2jcc_license.jar"
                      value={form.jdbcJars}
                      onChange={e => updateField('jdbcJars', e.target.value)}
                    />
                    <span className={styles.formHint}>
                      Full paths, separated by ; or a new line. Add any companion jars the driver
                      needs — if one is missing the error names the class it could not find.
                    </span>
                  </label>
                </div>
                <div className={styles.formRow}>
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>Driver class (optional)</span>
                    <input
                      className={styles.formInput}
                      placeholder="com.ibm.db2.jcc.DB2Driver — usually detected automatically"
                      value={form.jdbcDriver}
                      onChange={e => updateField('jdbcDriver', e.target.value)}
                    />
                    <span className={styles.formHint}>
                      Needs a Java runtime (Java 8 or newer) on the machine running the server.
                      Any JDBC driver works: Db2, Informix, Teradata, Sybase, SAP HANA,
                      Vertica, Trino, Hive, Firebird…
                    </span>
                  </label>
                </div>
              </>
            )}
            {form.type === 'odbc' && (
              <div className={styles.formRow}>
                <label className={styles.formField}>
                  <span className={styles.formLabel}>ODBC connection string or DSN</span>
                  <input
                    className={styles.formInput}
                    placeholder="Driver={PostgreSQL ODBC Driver(UNICODE)};Server=localhost;Port=5432;Database=mydb;  — or just a DSN name"
                    value={form.connectionString}
                    onChange={e => updateField('connectionString', e.target.value)}
                  />
                  <span className={styles.formHint}>
                    Any installed ODBC driver works. The driver&apos;s bitness must match the
                    server process (64-bit) — a 32-bit driver cannot be loaded.
                  </span>
                  <span className={styles.formHint}>
                    Windows sign-in: for SQL Server add Trusted_Connection=yes; the PostgreSQL ODBC driver uses it when the server asks and no password is given. It signs in as the account that runs this app, so it is refused in network mode and from other computers.
                  </span>
                </label>
              </div>
            )}
            <div className={styles.formRow}>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Workspace</span>
                <input className={styles.formInput} list="workspace-options" placeholder="e.g. Analytics, Client A" value={form.workspace} onChange={e => updateField('workspace', e.target.value)} />
                <datalist id="workspace-options">
                  {workspaceOptions.map(w => <option key={w} value={w} />)}
                </datalist>
              </label>
              <label className={styles.formField}>
                <span className={styles.formLabel}>Environment</span>
                <select
                  className={styles.formInput}
                  value={form.environment}
                  onChange={e => updateField('environment', e.target.value)}
                  title="Marking a connection Production colours it everywhere and adds a confirmation before anything schema-changing or destructive runs against it"
                >
                  <option value="">Unmarked</option>
                  <option value="dev">Development</option>
                  <option value="staging">Staging</option>
                  <option value="production">Production</option>
                </select>
              </label>
            </div>
            <div className={styles.formRow}>
              <label className={styles.formField}>
                <span className={styles.formLabel}>
                  Engine <span className={styles.engineCount}>{ENGINES.length} engines · {NATIVE_COUNT} need no install</span>
                </span>
                <select className={styles.formSelect} value={form.type} onChange={e => changeEngine(e.target.value)}>
                  {ENGINE_GROUPS.map(g => (
                    <optgroup key={g.label} label={g.label}>
                      {g.types
                        .filter(t => ENGINE_BY_TYPE[t])
                        .map(t => <option key={t} value={t}>{ENGINE_BY_TYPE[t].label}</option>)}
                    </optgroup>
                  ))}
                </select>
                <span className={styles.formHint}>
                  {SUPPORT_NOTE[ENGINE_BY_TYPE[form.type]?.support] || ''}
                  {' '}Not listed? <strong>ODBC</strong> reaches any installed driver and <strong>JDBC</strong> any
                  driver <code>.jar</code> — between them, essentially every database there is.
                </span>
              </label>
            </div>
            {isFileBased(form.type) ? (
              <div className={styles.formRow}>
                <FilePathField value={form.filepath} onChange={(v) => updateField('filepath', v)} />
                {form.type === 'sqlite' && (
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>Encryption key (SQLCipher)</span>
                    <input className={styles.formInput} type="password" autoComplete="new-password" placeholder={editingId ? 'Unchanged' : 'Only if the file is encrypted'} value={form.password} onChange={e => updateField('password', e.target.value)} />
                  </label>
                )}
              </div>
            ) : (
              <>
                {formWire !== 'bigquery' && (
                  <div className={styles.formRow}>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>{HOST_LABELS[formWire] || 'Host'}</span>
                      <input className={styles.formInput} placeholder={HOST_LABELS[formWire] || 'localhost'} value={form.host} onChange={e => updateField('host', e.target.value)} />
                    </label>
                    {formWire !== 'snowflake' && (
                      <label className={styles.formFieldSmall}>
                        <span className={styles.formLabel}>Port</span>
                        <input className={styles.formInputSmall} type="number" placeholder="Port" value={form.port} onChange={e => updateField('port', Number(e.target.value))} />
                      </label>
                    )}
                  </div>
                )}
                {!NO_DATABASE.has(formWire) && (
                  <div className={styles.formRow}>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>{DATABASE_LABELS[formWire] || 'Database'}</span>
                      <input className={styles.formInput} placeholder={DATABASE_LABELS[formWire] || 'Database name'} value={form.database} onChange={e => updateField('database', e.target.value)} />
                    </label>
                  </div>
                )}
                {warehouse && (
                  <div className={styles.formRow}>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>{SETTING_LABELS[formWire]}</span>
                      <input className={styles.formInput} placeholder={SETTING_HINTS[formWire]} value={form.subsystem} onChange={e => updateField('subsystem', e.target.value)} />
                    </label>
                  </div>
                )}
                {DEFAULT_SCHEMA[formWire] && (
                  <div className={styles.formRow}>
                    {formWire === 'snowflake' && (
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>Role</span>
                        <input className={styles.formInput} placeholder="Your default role" value={driverProps.role || ''} onChange={e => setProp('role', e.target.value)} />
                      </label>
                    )}
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>Schema</span>
                      <input className={styles.formInput} placeholder={DEFAULT_SCHEMA[formWire]} value={driverProps.schema || ''} onChange={e => setProp('schema', e.target.value)} />
                    </label>
                  </div>
                )}
                <div className={styles.formRow}>
                  {formWire !== 'bigquery' && formWire !== 'databricks' && (
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>{USER_LABELS[formWire] || 'Username'}</span>
                      <input className={styles.formInput} placeholder={USER_LABELS[formWire] || 'Username'} value={form.username} onChange={e => updateField('username', e.target.value)} />
                    </label>
                  )}
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>{PASSWORD_LABELS[formWire] || 'Password'}</span>
                    <input className={styles.formInput} type="password" placeholder={editingId ? 'Unchanged' : PASSWORD_LABELS[formWire] || 'Password'} value={form.password} onChange={e => updateField('password', e.target.value)} />
                  </label>
                </div>
                {SIGN_IN_HINTS[formWire] && <p className={styles.formHint}>{SIGN_IN_HINTS[formWire]}</p>}
                {(form.type === 'mssql' || form.type === 'postgresql') && (
                  <p className={styles.formHint}>
                    {form.type === 'mssql'
                      ? 'To sign in as the Windows account that runs this app, with no password, make it an ODBC connection.'
                      : 'Windows (SSPI) and Kerberos sign-in are not possible with this connection type. The PostgreSQL ODBC driver can do them.'}
                    {' '}<button type="button" className="btn" onClick={useOdbc}>Use Windows sign-in (ODBC)</button>
                  </p>
                )}
                {form.type !== 'postgresql' && ['postgres', 'mysql', 'oracle', 'mongodb'].includes(formWire) && (
                  <p className={styles.formHint}>Windows and Kerberos sign-in are not possible with this connection type.</p>
                )}
                {otherAuth && (
                  <>
                    <label className={styles.formLabel}>Authentication</label>
                    <select
                      className="select"
                      value={form.authMode || 'password'}
                      onChange={e => updateField('authMode', e.target.value === 'password' ? '' : e.target.value)}
                    >
                      <option value="password">Password / SSH</option>
                      {otherAuth === 'aws-iam' && <option value="aws-iam">AWS IAM (RDS / Aurora token)</option>}
                      {otherAuth === 'entra' && <option value="entra">Microsoft Entra ID</option>}
                    </select>
                  </>
                )}
                {iam && (
                  <div className={styles.sslFiles}>
                    <span className={styles.formHint}>
                      A short-lived RDS token is generated per connection from these credentials —
                      no database password is stored. Leave the keys blank to use the machine's
                      AWS environment (AWS_ACCESS_KEY_ID etc.). The token is signed for the exact
                      user and host below.
                    </span>
                    <div className={styles.formRow}>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>AWS region</span>
                        <input className={styles.formInput} placeholder="us-east-1" value={form.awsRegion} onChange={e => updateField('awsRegion', e.target.value)} />
                      </label>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>Access key ID</span>
                        <input className={styles.formInput} placeholder="From env if blank" value={form.awsAccessKeyId} onChange={e => updateField('awsAccessKeyId', e.target.value)} />
                      </label>
                    </div>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>Secret access key</span>
                      <input className={styles.formInput} type="password" placeholder={editingId ? 'Unchanged' : 'From env if blank'} value={form.awsSecretAccessKey} onChange={e => updateField('awsSecretAccessKey', e.target.value)} />
                    </label>
                  </div>
                )}

                {(!warehouse || formWire === 'databricks') && (
                  <div className={styles.formAdvanced}>
                    {!warehouse && (
                      <label className={styles.sslRow}>
                        <Shield size={13} /> TLS
                        <select
                          className={styles.formSelectSmall}
                          value={tlsMode}
                          onChange={e => updateField('sslMode', e.target.value)}
                        >
                          {SSL_MODES.filter(m => !iam || requiresTls(m)).map(m => <option key={m} value={m}>{labelMode(m)}</option>)}
                        </select>
                      </label>
                    )}
                    <label className={styles.timeoutRow}>
                      <Clock size={13} /> Timeout
                      <input className={styles.formInputTiny} type="number" min="1" max="120" value={form.timeout} onChange={e => updateField('timeout', Number(e.target.value))} /> s
                    </label>
                  </div>
                )}
                {formWire === 'databricks' && (
                  <label className={styles.formField}>
                    <span className={styles.formLabel}>CA certificate{' (optional)'}</span>
                    <input className={styles.formInput} placeholder="/path/to/ca.crt" value={form.sslCa} onChange={e => updateField('sslCa', e.target.value)} />
                  </label>
                )}
                {/* Spelling out what the mode gives you: "require" reads like
                    the safe choice in a dropdown and does not authenticate the
                    server at all. */}
                {!warehouse && (
                  <p className={`${styles.sslNote} ${
                    modeStrength(tlsMode) === 2 ? styles.sslStrong
                      : modeStrength(tlsMode) === 1 ? styles.sslWeak : styles.sslNone}`}>
                    {describeMode(tlsMode)}
                  </p>
                )}
                {!warehouse && tlsMode !== 'disable' && tlsMode !== 'allow' && (
                  <div className={styles.sslFiles}>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>
                        CA certificate{authenticatesServer(form.sslMode) ? ' (required)' : ' (optional)'}
                      </span>
                      <input className={styles.formInput} placeholder="/path/to/ca.crt" value={form.sslCa} onChange={e => updateField('sslCa', e.target.value)} />
                    </label>
                    <div className={styles.formRow}>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>Client certificate</span>
                        <input className={styles.formInput} placeholder="Only for mutual TLS" value={form.sslCert} onChange={e => updateField('sslCert', e.target.value)} />
                      </label>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>Client key</span>
                        <input className={styles.formInput} placeholder="Goes with the certificate" value={form.sslKey} onChange={e => updateField('sslKey', e.target.value)} />
                      </label>
                    </div>
                    {certHints && (
                      <p className={[styles.formHint, 'u-margin-top-2px'].filter(Boolean).join(' ')}>
                        {certHints.note} Defaults on this machine: <code>{certHints.ca}</code>,{' '}
                        <code>{certHints.cert}</code>, <code>{certHints.key}</code>.
                      </p>
                    )}
                    <div className={styles.formRow}>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>Key passphrase</span>
                        <input className={styles.formInput} type="password" placeholder={editingId ? 'Unchanged' : 'Only if the key is encrypted'} value={form.sslKeyPassword} onChange={e => updateField('sslKeyPassword', e.target.value)} />
                      </label>
                      {form.sslMode === 'verify-full' && (
                        <label className={styles.formField}>
                          <span className={styles.formLabel}>Certificate hostname</span>
                          <input className={styles.formInput} placeholder="If it differs from the host above" value={form.sslServerName} onChange={e => updateField('sslServerName', e.target.value)} />
                        </label>
                      )}
                    </div>
                    {form.sslMode === 'verify-full' && (
                      <span className={styles.formHint}>
                        Set the certificate hostname when you reach the server by IP or through an
                        SSH tunnel — the certificate names the real host, not 127.0.0.1.
                      </span>
                    )}
                  </div>
                )}
                {!warehouse && (
                  <div className={styles.formAdvanced}>
                    <label className={styles.checkRow}>
                      <input type="checkbox" checked={form.sshEnabled} onChange={e => updateField('sshEnabled', e.target.checked)} />
                      <Network size={13} /> SSH tunnel
                    </label>
                    {poolable && (
                      <label className={styles.checkRow} title="Reuse a cached connection pool with automatic reconnect (faster repeated queries)">
                        <input type="checkbox" checked={form.pooled && !tunnelled} disabled={tunnelled} onChange={e => updateField('pooled', e.target.checked)} />
                        <Zap size={13} /> Connection pooling
                      </label>
                    )}
                  </div>
                )}
                {poolable && tunnelled && <p className={styles.formHint}>Connection pooling is not used through an SSH tunnel or a proxy.</p>}
                {formWire !== 'bigquery' && formWire !== 'databricks' ? (
                  <details className={styles.sessionBox}>
                    <summary className={styles.sessionSummary}>Session settings</summary>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>Init SQL</span>
                      <textarea
                        className={styles.formTextarea}
                        rows={3}
                        spellCheck={false}
                        placeholder={warehouse ? SNOWFLAKE_INIT : 'SET search_path TO app;\nSET statement_timeout = 30000;'}
                        value={form.initSql}
                        onChange={e => updateField('initSql', e.target.value)}
                      />
                      <span className={styles.formHint}>
                        Runs on every new session for this connection. Session setup only —
                        SET, ALTER SESSION, USE or PRAGMA. A statement that fails fails the query,
                        rather than letting it run against the wrong settings.
                      </span>
                    </label>
                    {!warehouse && (
                      <>
                        <div className={styles.formRow}>
                          <label className={styles.formFieldSmall}>
                            <span className={styles.formLabel}>Keep-alive</span>
                            <input
                              className={styles.formInputSmall}
                              type="number"
                              min="0"
                              placeholder="0"
                              value={form.keepAlive}
                              onChange={e => updateField('keepAlive', Number(e.target.value))}
                            />
                          </label>
                          <label className={styles.formField}>
                            <span className={styles.formLabel}>Driver properties (JSON)</span>
                            <input
                              className={styles.formInput}
                              spellCheck={false}
                              placeholder={'{"application_name":"workbench"}'}
                              value={form.driverProps}
                              onChange={e => updateField('driverProps', e.target.value)}
                            />
                          </label>
                        </div>
                        <span className={styles.formHint}>
                          Keep-alive is in seconds; 0 leaves the driver alone. Driver properties are
                          checked against what the engine accepts — anything deciding where the
                          connection goes or how it is secured is refused, and saving says which.
                        </span>
                      </>
                    )}
                  </details>
                ) : form.initSql && <p className={styles.formHint}>Init SQL saved for this connection is not run on this database.</p>}
                {sshOn && (
                  <>
                    <div className={styles.formRow}>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>SSH Host</span>
                        <input className={styles.formInput} placeholder="Bastion host" value={form.sshHost} onChange={e => updateField('sshHost', e.target.value)} />
                      </label>
                      <label className={styles.formFieldSmall}>
                        <span className={styles.formLabel}>SSH Port</span>
                        <input className={styles.formInputSmall} type="number" placeholder="22" value={form.sshPort} onChange={e => updateField('sshPort', Number(e.target.value))} />
                      </label>
                    </div>
                    <div className={styles.formRow}>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>SSH User</span>
                        <input className={styles.formInput} placeholder="SSH user" value={form.sshUser} onChange={e => updateField('sshUser', e.target.value)} />
                      </label>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>SSH password or key passphrase</span>
                        <input className={styles.formInput} type="password" placeholder={editingId ? 'Unchanged' : 'SSH password or key passphrase'} value={form.sshPassword} onChange={e => updateField('sshPassword', e.target.value)} />
                      </label>
                    </div>
                    <div className={styles.formRow}>
                      <label className={styles.formField}>
                        <span className={styles.formLabel}>SSH Private Key</span>
                        <textarea className={[styles.formInput, 'u-resize-vertical u-font-family-monospace u-font-size-11px'].filter(Boolean).join(' ')} rows={2} placeholder="Optional. Used instead of the password; if it has a passphrase, enter that above" value={form.sshPrivateKey} onChange={e => updateField('sshPrivateKey', e.target.value)} />
                      </label>
                    </div>
                  </>
                )}
                {!warehouse && (
                  <div className={styles.formRow}>
                    <label className={styles.formFieldSmall}>
                      <span className={styles.formLabel}>Proxy</span>
                      <select
                        className={styles.formInputSmall}
                        value={form.proxyType}
                        onChange={e => updateField('proxyType', e.target.value)}
                      >
                        <option value="">Direct</option>
                        <option value="socks5">SOCKS5</option>
                        <option value="socks4">SOCKS4</option>
                        <option value="http">HTTP</option>
                      </select>
                    </label>
                    {proxied && (
                      <>
                        <label className={styles.formField}>
                          <span className={styles.formLabel}>Proxy host</span>
                          <input className={styles.formInput} placeholder="proxy.internal" value={form.proxyHost} onChange={e => updateField('proxyHost', e.target.value)} />
                        </label>
                        <label className={styles.formFieldSmall}>
                          <span className={styles.formLabel}>Proxy port</span>
                          <input
                            className={styles.formInputSmall}
                            type="number"
                            placeholder={form.proxyType === 'http' ? '8080' : '1080'}
                            value={form.proxyPort || ''}
                            onChange={e => updateField('proxyPort', Number(e.target.value))}
                          />
                        </label>
                      </>
                    )}
                  </div>
                )}
                {proxied && (
                  <div className={styles.formRow}>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>Proxy user</span>
                      <input className={styles.formInput} placeholder="Optional" value={form.proxyUser} onChange={e => updateField('proxyUser', e.target.value)} />
                    </label>
                    <label className={styles.formField}>
                      <span className={styles.formLabel}>Proxy password</span>
                      <input className={styles.formInput} type="password" placeholder={editingId ? 'Unchanged' : 'Optional'} value={form.proxyPassword} onChange={e => updateField('proxyPassword', e.target.value)} />
                    </label>
                  </div>
                )}
                {proxied && sshOn && (
                  <div className={styles.formRow}>
                    <span className={styles.formHint}>
                      An SSH tunnel is already configured, so it is used and the proxy is ignored —
                      the bastion is the outer hop.
                    </span>
                  </div>
                )}
              </>
            )}
            <button className={styles.saveBtn} onClick={handleSave} disabled={saving}>
              <Save size={14} /> {saving ? 'Saving...' : editingId ? 'Update Connection' : 'Save Connection'}
            </button>
          </div>
        )}

        {error && (
          <div className={styles.error}>
            <AlertTriangle size={14} />
            {error}
          </div>
        )}

        {loading ? (
          <div className={styles.loading}>
            <Loader size={16} className={styles.spin} />
            Loading connections...
          </div>
        ) : (
          <div className={styles.list}>
            {!showForm && connections.length === 0 && !error && (
              <div className={styles.empty}>
                <div className={styles.emptyIcon}><Database size={26} /></div>
                <div className={styles.emptyTitle}>No connections yet</div>
                <div className={styles.emptyDesc}>
                  Connect to PostgreSQL, MySQL, SQLite, SQL Server and more — then browse schemas,
                  run queries, and draw live ER diagrams.
                </div>
                <button className="btn btn-primary" onClick={openCreate}>
                  <Plus size={14} /> New connection
                </button>
              </div>
            )}

            {favList.length > 0 && (
              <Section icon={<Star size={12} />} label="Favorites">
                {favList.map(conn => <ConnRow key={`f${conn.id}`} {...rowProps(conn)} />)}
              </Section>
            )}

            {recentList.length > 0 && (
              <Section icon={<Clock size={12} />} label="Recent">
                {recentList.map(conn => <ConnRow key={`r${conn.id}`} {...rowProps(conn)} />)}
              </Section>
            )}

            {connections.length > 0 && groupNames.map(g => (
              <CollapsibleGroup key={g} label={g === 'Ungrouped' ? 'Ungrouped' : g} count={groups[g].length} collapsed={collapsedGroups.has(g)} onToggle={() => toggleGroup(g)}>
                {groups[g].map(conn => <ConnRow key={conn.id} {...rowProps(conn)} />)}
              </CollapsibleGroup>
            ))}
          </div>
        )}
      </div>
    </div>
      <DriverManagerModal
        open={driverMgrOpen}
        onClose={() => setDriverMgrOpen(false)}
        toast={toast}
        onUse={(d) => {
          // Fill everything the connection needs from the catalogue entry, so
          // the user never has to know the driver class or the URL syntax.
          updateField('jdbcJars', d.jar || '');
          updateField('jdbcDriver', d.driverClass || '');
          if (!form.jdbcUrl) updateField('jdbcUrl', d.urlTemplate || '');
          if (!form.port && d.defaultPort) updateField('port', d.defaultPort); // a typed port stays
          setDriverMgrOpen(false);
          toast?.(`${d.name} selected — Host, Port and Database fill the blanks in the URL`, 'success');
        }}
      />
    </>
  );
}

function Section({ icon, label, count, children }) {
  return (
    <div className={styles.section}>
      <div className={styles.sectionHeader}>
        {icon}
        <span className={styles.sectionLabel}>{label}</span>
        {count != null && <span className={styles.sectionCount}>{count}</span>}
        <span className={styles.sectionRule} />
      </div>
      {children}
    </div>
  );
}

// A workspace group with a collapsible, clickable header (chevron toggles expand/collapse).
function CollapsibleGroup({ label, count, collapsed, onToggle, children }) {
  return (
    <div className={styles.section}>
      <button
        type="button"
        className={styles.groupHeader}
        onClick={onToggle}
        aria-expanded={!collapsed}
        title={collapsed ? 'Expand group' : 'Collapse group'}
      >
        {collapsed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
        <FolderClosed size={12} />
        <span className={styles.sectionLabel}>{label}</span>
        <span className={styles.sectionCount}>{count}</span>
        <span className={styles.sectionRule} />
      </button>
      {!collapsed && children}
    </div>
  );
}

function ConnRow({ conn, isActive, isTesting, isFav, testResult, onConnect, onTest, onEdit, onDuplicate, onDelete, onToggleFav }) {
  const chip = chipFor(conn.type);
  const meta = isFileBased(conn.type) ? (conn.filepath || '')
    : ENGINE_BY_TYPE[conn.type]?.wire in SETTING_LABELS ? [conn.host, conn.database].filter(Boolean).join('/')
      : `${conn.host}:${conn.port}/${conn.database}`;
  return (
    <div className={`${styles.connItem} ${isActive ? styles.connActive : ''}`}>
      <button className={`${styles.starBtn} ${isFav ? styles.starOn : ''}`} onClick={() => onToggleFav(conn.id)} title={isFav ? 'Unfavorite' : 'Favorite'}>
        <Star size={14} />
      </button>
      <span className={`${styles.chip} ${styles[chip.tint]}`} title={ENGINE_LABELS[conn.type] || conn.type}>{chip.code}</span>
      <div className={styles.connInfo}>
        <div className={styles.connName}>
          <span className={`${styles.statusDot} ${isActive ? styles.statusOn : ''}`} title={isActive ? 'Connected' : 'Not connected'} />
          <span className={styles.connNameText}>{conn.name}</span>
          {conn.ssl ? <Shield size={11} className={styles.sslBadge} title="SSL enabled" /> : null}
          {envOf(conn).short && (
            <span
              className={`${styles.envBadge} ${isProduction(conn) ? styles.envProd : ''}`}
              title={`Marked ${envOf(conn).label}`}
            >
              {envOf(conn).short}
            </span>
          )}
          {isActive && <span className={styles.liveBadge}>Connected</span>}
        </div>
        {/* direction:rtl on the wrapper truncates long paths from the LEFT; the inner dir="ltr" keeps the text itself reading normally. */}
        <div className={styles.connDetail} title={meta}>
          <span dir="ltr">{meta}</span>
        </div>
      </div>
      <div className={styles.connActions}>
        <button
          className={`${styles.connectBtn} ${isActive ? styles.disconnectBtn : ''}`}
          onClick={() => onConnect(conn)}
          title={isActive ? 'Disconnect' : 'Connect'}
        >
          {isActive ? <X size={13} /> : <Plug size={13} />}
          {isActive ? 'Disconnect' : 'Connect'}
        </button>
        <button className={styles.actionBtn} onClick={() => onTest(conn.id)} disabled={isTesting} title="Test connection">
          {isTesting ? <Loader size={14} className={styles.spin} /> : <Terminal size={14} />}
        </button>
        <button className={styles.actionBtn} onClick={() => onEdit(conn)} title="Edit"><Pencil size={14} /></button>
        <button className={styles.actionBtn} onClick={() => onDuplicate(conn.id)} title="Duplicate"><Copy size={14} /></button>
        <button className={`${styles.actionBtn} ${styles.dangerBtn}`} onClick={() => onDelete(conn.id)} title="Delete"><Trash2 size={14} /></button>
      </div>
      {testResult && (
        <div className={styles.testResultWrap}>
          {testResult.success
            ? <div className={styles.testOk}><CheckCircle2 size={14} /> Connection successful</div>
            : <Diagnostics diagnostics={testResult.diagnostics} message={testResult.error} />}
        </div>
      )}
    </div>
  );
}
