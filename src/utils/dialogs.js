/**
 * dialogs.js — in-app replacements for window.prompt.
 *
 * Electron does not implement `window.prompt`: it throws
 * "prompt() is and will not be supported". Seven call sites used it, and the
 * worst was the production guard in environment.js — so in the packaged desktop
 * app the one safety mechanism that stands between a user and a production
 * database threw instead of asking. A browser-only test can never see this,
 * because in a browser it works.
 *
 * So the prompt is a React modal. This module is the part with no React in it:
 * a single-subscriber store that a host component listens to, which keeps the
 * callers as plain `await askText(...)` instead of threading modal state through
 * every component that needs to ask a question.
 */

let host = null;

/**
 * Register the component that renders prompts. Returns an unsubscribe.
 * Single-subscriber on purpose: two hosts would both render the same question.
 */
export function registerPromptHost(fn) {
  host = fn;
  return () => { if (host === fn) host = null; };
}

/** For tests and for asserting the host is actually mounted. */
export const hasPromptHost = () => host !== null;

/**
 * Ask the user for a line of text.
 *
 * Resolves to the string, or null if they cancelled — the same contract
 * window.prompt had, so call sites keep their `if (x == null) return;` shape.
 *
 * With `confirmWord`, the OK button stays disabled until the typed text matches
 * it exactly. That is the production guard: an OK button trains people to click
 * through, and typing the connection name is what breaks autopilot.
 */
export function askText({
  title = 'Enter a value',
  message = '',
  defaultValue = '',
  placeholder = '',
  confirmWord = null,
  confirmLabel = 'OK',
  danger = false,
} = {}) {
  return new Promise((resolve) => {
    if (!host) {
      // No host mounted (a unit test, or a render that has not reached App yet).
      // Refusing is the safe answer: every caller treats null as "cancelled",
      // so a missing host can never silently approve a destructive action.
      resolve(null);
      return;
    }
    host({ title, message, defaultValue, placeholder, confirmWord, confirmLabel, danger, resolve });
  });
}

/**
 * Ask a yes/no question. `window.confirm` does work in Electron, but mixing a
 * native grey box with an in-app modal looks broken, and a native dialog cannot
 * show the list of statements a destructive action is about to run.
 */
export function askConfirm({ title = 'Are you sure?', message = '', confirmLabel = 'OK', danger = false } = {}) {
  return askText({ title, message, confirmLabel, danger, confirmWord: null, defaultValue: null })
    .then((v) => v !== null);
}
