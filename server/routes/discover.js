import { Router } from 'express';
import { announcedServers, localServers } from '../discovery.js';

// Database servers announced on the network (Bonjour) or running on this machine.
const router = Router();

router.get('/', async (_req, res) => {
  try {
    const [announced, local] = await Promise.all([announcedServers(), localServers()]);
    res.json({ success: true, servers: [...local, ...announced] });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

export default router;
