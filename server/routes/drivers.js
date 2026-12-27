import { Router } from 'express';
import {
  JDBC_CATALOG, CATALOG_BY_ID, mavenUrl, jarName, buildJdbcUrl,
  downloadDriver, removeDriver, installedDrivers, driversDir,
} from '../jdbcCatalog.js';

// JDBC driver manager. JDBC connections worked before this, but only if the
// user sourced the jar themselves and knew the driver class and URL syntax for
// their database. These routes make the catalogue browsable and fetch the jar
// from Maven Central on request — the difference between "supports any
// database" as a claim and as something a user can actually do.
const router = Router();

/** The catalogue, annotated with what is already on disk. */
router.get('/', (_req, res) => {
  try {
    const installed = new Map(installedDrivers().map((d) => [d.id, d]));
    res.json({
      success: true,
      dir: driversDir(),
      drivers: JDBC_CATALOG.map((e) => ({
        id: e.id,
        name: e.name,
        version: e.version,
        driverClass: e.driverClass,
        urlTemplate: e.url,
        defaultPort: e.port,
        coordinates: `${e.group}:${e.artifact}:${e.version}`,
        mavenUrl: mavenUrl(e),
        jar: installed.get(e.id)?.jar || null,
        size: installed.get(e.id)?.size || 0,
        installed: installed.has(e.id),
      })),
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

/** Download one driver jar. Slow (a few MB), so the client shows progress. */
router.post('/:id/download', async (req, res) => {
  const { id } = req.params;
  if (!CATALOG_BY_ID[id]) {
    return res.status(404).json({ success: false, error: `Unknown driver "${id}".` });
  }
  try {
    const r = await downloadDriver(id);
    res.json({
      success: true,
      ...r,
      name: CATALOG_BY_ID[id].name,
      driverClass: CATALOG_BY_ID[id].driverClass,
      urlTemplate: CATALOG_BY_ID[id].url,
    });
  } catch (err) {
    // Network failures here are the common case and the message already says
    // what to check, so pass it through rather than flattening it to 500.
    res.status(502).json({ success: false, error: err.message });
  }
});

router.delete('/:id', (req, res) => {
  try {
    res.json({ success: true, ...removeDriver(req.params.id) });
  } catch (err) {
    res.status(404).json({ success: false, error: err.message });
  }
});

/** Build a connection-ready URL from a catalogue entry plus host/port/database. */
router.post('/:id/url', (req, res) => {
  const entry = CATALOG_BY_ID[req.params.id];
  if (!entry) return res.status(404).json({ success: false, error: `Unknown driver "${req.params.id}".` });
  const { host, port, database } = req.body || {};
  res.json({
    success: true,
    url: buildJdbcUrl(entry, { host, port, database }),
    driverClass: entry.driverClass,
    jar: installedDrivers().find((d) => d.id === entry.id)?.jar || null,
    jarName: jarName(entry),
  });
});

export default router;
