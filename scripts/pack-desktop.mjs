/**
 * pack-desktop.mjs — build the Windows installer into dist-electron/.
 *
 * Run it from a clean checkout after `npm ci`: it packages the node_modules that are there.
 * The installer is unsigned, so Windows warns before running it.
 */
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('The installer is built on Windows.');
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const run = (command) => execSync(command, { cwd: root, stdio: 'inherit' });

run('npm run build');
try { run('npm run jdbc:build'); } catch { console.warn('No Java compiler: JDBC connections will not work in this build.'); }
const runtime = join(root, 'dist-electron', 'node-runtime');
mkdirSync(runtime, { recursive: true });
copyFileSync(process.execPath, join(runtime, basename(process.execPath)));
run('npx --yes electron-builder@26.18.0 --win --publish never');
