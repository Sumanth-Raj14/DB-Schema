/**
 * On http://<address of a PC> a browser leaves out crypto.randomUUID and the
 * clipboard, and network mode is served from exactly such an address.
 */
function randomUUID(crypto) {
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  return [...b].map((x, i) => ([4, 6, 8, 10].includes(i) ? '-' : '') + x.toString(16).padStart(2, '0')).join('');
}

async function writeText(document, text) {
  const back = document.activeElement;
  const box = document.createElement('textarea');
  box.value = text;
  box.style.cssText = 'position:fixed;opacity:0';
  // Outside an open dialog nothing can be focused.
  (back?.closest?.('dialog') || document.body).append(box);
  box.select();
  const done = document.execCommand('copy');
  box.remove();
  back?.focus?.();
  if (!done) throw new Error('The browser refused to copy.');
}

export function fillInsecureContext(win = globalThis) {
  const { crypto, navigator, document } = win;
  if (!crypto.randomUUID) crypto.randomUUID = () => randomUUID(crypto);
  if (!navigator.clipboard) {
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: (text) => writeText(document, String(text)) } });
  }
}
