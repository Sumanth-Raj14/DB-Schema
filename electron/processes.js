import { spawn as nodeSpawn } from 'node:child_process';

const MAX_COMMAND = 4000;

/** The command as it will run, with nothing in it able to hide: quoted, control characters escaped. */
export const showCommand = (program, args) => [program, ...args].map((a) => (/^[\w./:\\=@%+,-]+$/.test(a) ? a : JSON.stringify(a).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`))).join(' ');

/**
 * Programs started by a form's script. A form can come from anyone, so none
 * starts until the person at the computer has read the exact command and agreed.
 * No shell is involved: the program gets its arguments as they are.
 *
 * `ask(details)` resolves { allow, remember }; `remember` lasts until the app closes.
 */
export function createProcessHost({ ask, spawn = nodeSpawn }) {
  const running = new Map();
  const allowed = new Set();
  const key = (sender, id) => `${sender.id}/${id}`;
  const own = (sender, id) => running.get(key(sender, id));

  return {
    async start(sender, job) {
      const { id, program, args = [], cwd, form } = job && typeof job === 'object' ? job : {};
      if (typeof id !== 'string' || !id || typeof program !== 'string' || !program.trim()
        || !Array.isArray(args) || !args.every((a) => typeof a === 'string') || (cwd !== undefined && typeof cwd !== 'string')) return { ok: false, error: 'That is not a program to run.' };
      const command = showCommand(program, args);
      if (command.length > MAX_COMMAND) return { ok: false, error: `The command is too long to show in full (${command.length} characters), so it cannot be approved. Put the script in a file and run that.` };
      const same = JSON.stringify([program, args, cwd ?? '']);
      if (!allowed.has(same)) {
        const answer = await ask({ command, cwd: cwd ? showCommand(cwd, []) : '', form: String(form || '').slice(0, 200) });
        if (!answer?.allow) return { ok: false, error: 'You did not allow this program to run.' };
        if (answer.remember) allowed.add(same);
      }
      if (own(sender, id)) return { ok: false, error: 'That id is in use.' };
      return new Promise((resolve) => {
        const tell = (event, data) => { if (!sender.isDestroyed()) sender.send('process:event', { id, event, data }); };
        let child;
        try { child = spawn(program, args, { cwd, shell: false, windowsHide: true }); } catch (e) { resolve({ ok: false, error: e.message }); return; }
        running.set(key(sender, id), child);
        child.stdout.setEncoding('utf8').on('data', (t) => tell('output', t));
        child.stderr.setEncoding('utf8').on('data', (t) => tell('error', t));
        child.stdin.on('error', () => {});      // it may close its input first
        child.once('spawn', () => { resolve({ ok: true, id }); tell('started', { pid: child.pid }); });
        child.on('error', (e) => { if (child.pid === undefined) running.delete(key(sender, id)); resolve({ ok: false, error: e.code === 'ENOENT' ? `"${program}" was not found on this computer.` : e.message }); });
        child.once('close', (code, signal) => { if (child.pid === undefined) return; running.delete(key(sender, id)); tell('finished', { code, signal }); });
      });
    },
    write: (sender, id, text) => { own(sender, id)?.stdin.write(String(text)); },
    closeInput: (sender, id) => { own(sender, id)?.stdin.end(); },
    kill: (sender, id) => { own(sender, id)?.kill(); },
    killAll: () => { for (const c of running.values()) c.kill(); },
  };
}
