import { Router } from 'express';
import { listAudit } from '../audit.js';
import { authEnabled } from '../auth.js';

const router = Router();

// Recent audit entries. When auth is enforced, restricted to the owner role.
router.get('/', (req, res) => {
  try {
    if (authEnabled() && req.user?.role !== 'owner') {
      return res.status(403).json({ success: false, error: 'Owner role required' });
    }
    res.json({ success: true, entries: listAudit(req.query.limit) });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
