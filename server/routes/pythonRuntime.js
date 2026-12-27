import { Router } from 'express';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// The files of the Python that report scripts use. It is WebAssembly and runs in
// the reader's own browser, in the script sandbox; no Python runs on this server.
const DIR = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'node_modules', 'pyodide');
export const RUNTIME_FILES = ['pyodide.js', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const router = Router();

router.get('/:file', (req, res) => {
  if (!RUNTIME_FILES.includes(req.params.file)) return res.status(404).json({ success: false, error: 'Not found' });
  res.type('application/octet-stream');
  res.sendFile(join(DIR, req.params.file), { maxAge: '7d', cacheControl: true }, (err) => {
    if (err && !res.headersSent) res.status(500).json({ success: false, error: 'The Python runtime is not installed on the server. Run npm install.' });
  });
});

export default router;
