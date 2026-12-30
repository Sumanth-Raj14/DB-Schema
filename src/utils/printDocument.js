// Prints a page the app built, from a hidden frame: the desktop app refuses new windows.
let frame = null;

export function printDocument(html) {
  frame?.remove();   // kept until the next print, as the dialog may still be reading it
  frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;';
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  win.document.open();
  win.document.write(html);
  win.document.close();
  // A tick for the drawing to lay out, or the preview can come up blank.
  setTimeout(() => { win.focus(); win.print(); }, 150);
}
