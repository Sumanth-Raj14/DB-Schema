// Props for a dialog's backdrop: a click there closes it, but not when the press
// began inside the dialog (selecting text and letting go outside).
export const backdrop = (close) => ({
  onMouseDown: (e) => { e.currentTarget.dataset.inside = e.target === e.currentTarget ? '' : '1'; },
  onClick: (e) => { if (e.target === e.currentTarget && !e.currentTarget.dataset.inside) close(); },
});

/**
 * The same for every other window at once. A drag that starts inside one and ends on the dimmed page
 * arrives as a click on that page, which would close the window and lose what was typed in it.
 */
export function ignoreDragsOntoBackdrops(win) {
  let from = null;
  win.addEventListener('mousedown', (e) => { from = e.target; }, true);
  win.addEventListener('click', (e) => {
    const to = e.target;
    // Only a layer over the whole page: a press that wanders inside a button stays a click.
    if (to !== from && to.contains?.(from) && to.clientWidth >= win.innerWidth && to.clientHeight >= win.innerHeight) e.stopPropagation();
  }, true);
}
