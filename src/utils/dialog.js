/**
 * The one behaviour every pop-up window has. Spread `{...dialog}` on the window
 * itself, name it with aria-label, and put `data-dialog-close` on its close button:
 *
 *   <div className={styles.modal} {...dialog} aria-label="Server info">
 *     <button data-dialog-close onClick={onClose}>
 *
 * Focus moves in, Tab stays in, and focus goes back where it was afterwards.
 * Escape presses the close button of the topmost window and nothing else, so it
 * asks, waits or refuses exactly where that button does. Set `data-busy` on a
 * window while it runs something that closing it would leave running.
 *
 * A floating window adds `aria-modal={undefined}`: it does not hold Tab, and
 * Escape reaches it only while focus is inside it.
 */
const open = [];   // the windows on screen, each above the ones before it
const seen = [];   // what has had focus, newest last: where to hand it back

const TABBABLE = 'a[href], button, input, select, textarea, summary, iframe, [tabindex], [contenteditable="true"]';
const WINDOW = '[role="dialog"], [role="alertdialog"]';
const isModal = (d) => d.getAttribute('aria-modal') === 'true';

/** The window a key belongs to: a floating one only while it holds focus. */
function topDialog() {
  const held = open.findLast((d) => d.contains(document.activeElement));
  return held && !isModal(held) ? held : open.findLast(isModal);
}

/** Does to the topmost window what its close button does. False when none is open. */
export function closeTopDialog() {
  const top = topDialog();
  if (!top) return false;
  const button = [...top.querySelectorAll('[data-dialog-close]')].find((b) => b.closest(WINDOW) === top);
  if (!button || button.disabled || top.dataset.busy !== undefined) return true;
  const at = document.activeElement;
  // A field that keeps its text on being left must do so before the window looks for unsaved work.
  if (top.contains(at) && at.matches('input, textarea, [contenteditable="true"]')) {
    at.blur();
    setTimeout(() => button.click());
  } else button.click();
  return true;
}

function keepTabIn(top, e) {
  const all = [...top.querySelectorAll(TABBABLE)].filter((el) => el.tabIndex >= 0 && !el.matches(':disabled')
    && el.type !== 'hidden' && !el.closest('[hidden], [inert]') && (el.checkVisibility?.({ checkVisibilityCSS: true }) ?? true));
  // Tab enters a radio group at its chosen button only.
  const items = all.filter((el) => el.type !== 'radio' || el.checked || !all.some((o) => o.type === 'radio' && o.name === el.name && o.checked));
  const at = document.activeElement;
  const first = items[0];
  const last = items.at(-1);
  let to = null;
  if (!first) to = top;
  else if (!top.contains(at)) to = e.shiftKey ? last : first;
  else if (e.shiftKey ? at === first || at === top : at === last) to = e.shiftKey ? last : first;
  if (to) { e.preventDefault(); to.focus(); }
}

function onKey(e) {
  if (e.defaultPrevented || e.isComposing) return;   // something inside has used the key
  const top = (e.key === 'Escape' || e.key === 'Tab') && topDialog();
  if (!top) return;
  if (e.key === 'Tab') { if (isModal(top)) keepTabIn(top, e); return; }
  e.preventDefault();   // tells the app's own shortcut handler that the key is spent
  if (!e.repeat) closeTopDialog();
}

// Added on first import, so ahead of any listener a component adds later.
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', onKey);
  document.addEventListener('focusin', (e) => { seen.push(e.target); if (seen.length > 30) seen.shift(); });
}

function dialogRef(node) {
  if (!node) return undefined;
  const opener = seen.findLast((el) => el.isConnected && !node.contains(el));
  // A window that is already open inside this one stays above it.
  const inner = open.findIndex((d) => node.contains(d));
  open.splice(inner < 0 ? open.length : inner, 0, node);
  if (!node.contains(document.activeElement)) node.focus({ preventScroll: true });
  return () => {
    open.splice(open.indexOf(node), 1);
    // Looked at once the window has left the page, and only if nothing else has taken focus.
    queueMicrotask(() => {
      const at = document.activeElement;
      if (node.isConnected || (at && at !== document.body && at.isConnected)) return;
      (opener?.isConnected ? opener : topDialog())?.focus({ preventScroll: true });
    });
  };
}

/** Spread on a window. Its name goes on it as aria-label, so that it is translated. */
export const dialog = { ref: dialogRef, role: 'dialog', 'aria-modal': true, tabIndex: -1 };
