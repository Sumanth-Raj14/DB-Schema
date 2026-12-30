// Props for a dialog's backdrop: a click there closes it, but not when the press
// began inside the dialog (selecting text and letting go outside).
export const backdrop = (close) => ({
  onMouseDown: (e) => { e.currentTarget.dataset.inside = e.target === e.currentTarget ? '' : '1'; },
  onClick: (e) => { if (e.target === e.currentTarget && !e.currentTarget.dataset.inside) close(); },
});
