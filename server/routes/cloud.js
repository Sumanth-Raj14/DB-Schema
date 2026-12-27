import { Router } from 'express';
import { listProvider, availableProviders, toConnection } from '../cloudExplorer.js';

// Cloud discovery: list managed databases an account can see, and turn one into
// a connection without copying an endpoint out of a console.
//
// Read-only by design — nothing here can create, stop or delete a cloud
// resource. See server/cloudExplorer.js for why.
const router = Router();

router.get('/providers', async (_req, res) => {
  try {
    res.json({ success: true, providers: await availableProviders() });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

router.get('/:provider/instances', async (req, res) => {
  const r = await listProvider(req.params.provider, {
    region: req.query.region,
    project: req.query.project,
    subscription: req.query.subscription,
  });
  // A missing SDK or an absent project id is a configuration answer, not a
  // server fault, so it comes back 200 with success:false and a reason the UI
  // can render as guidance.
  res.json(r);
});

/**
 * Build a connection definition from a discovered instance.
 * Deliberately does NOT save it: the user still has to supply a password, and
 * saving a connection that cannot connect is worse than not saving one.
 */
router.post('/connection', (req, res) => {
  try {
    const { instance, ...extra } = req.body || {};
    res.json({ success: true, connection: toConnection(instance, extra) });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

export default router;
