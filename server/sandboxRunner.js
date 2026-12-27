/**
 * sandboxRunner.js — run learner SQL in its own process, with a clock on it.
 *
 * SQLite runs synchronously, so one endless query on the server's own thread
 * stops the workbench for everybody. A worker thread would not help: it cannot
 * be stopped while native code is running. A process can.
 */
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const CHILD = fileURLToPath(new URL('./sandboxChild.js', import.meta.url));
const TIME_LIMIT_MS = 5000;
const START_LIMIT_MS = 30000;
const MAX_RUNNING = 4;
let running = 0;

/** Statements that reach files outside the sandbox database. */
export const blockedStatement = (sql) => {
  const word = /\b(ATTACH|VACUUM)\b/i.exec(String(sql || ''));
  return word ? `${word[1].toUpperCase()} is not allowed in the sandbox.` : null;
};

/** Run one job in a fresh process. Always resolves; a failure is `{ error }`. */
export function runSandboxed(job, { timeLimit = TIME_LIMIT_MS } = {}) {
  if (running >= MAX_RUNNING) return Promise.resolve({ error: 'The sandbox is busy. Try again in a moment.' });
  running += 1;
  return new Promise((resolve) => {
    // The child needs no database credentials or keys, so it is given none.
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    const child = fork(CHILD, { env, execArgv: ['--max-old-space-size=256'], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    let result = { error: 'The sandbox stopped unexpectedly.' };
    // Starting the process is not the query's fault, so the query's clock starts
    // only once the child says it is ready.
    let timer = setTimeout(() => stop('The sandbox did not start in time.'), START_LIMIT_MS);
    child.on('message', (m) => {
      if (!m.ready) { result = m; child.kill(); return; }
      clearTimeout(timer);
      timer = setTimeout(() => stop(`The query took longer than ${timeLimit / 1000} seconds and was stopped.`), timeLimit);
      child.send(job, () => { /* a dead child is reported by exit */ });
    });
    child.once('error', (e) => { result = { error: e.message }; finish(); });
    child.once('exit', finish);
    function stop(error) { result = { error }; child.kill('SIGKILL'); }

    let done = false;
    function finish() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      running -= 1;
      resolve(result);
    }
  });
}
