import '@testing-library/jest-dom/vitest'

// No matchMedia / ResizeObserver shims: none of the components under test
// (ReviewView, ResultChart, AchievementsPanel) touch either API. Add them here
// if a panel that does gets a test.

// jsdom does not implement Element.scrollIntoView; every browser does. The
// command palette and the AI assistant call it from a mount effect, so without
// this they throw the moment they open — in jsdom only.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// jsdom's canvas getContext already returns null, but logs "Not implemented"
// through its virtual console each time. null is the honest headless answer
// (the PLC diagram minimap checks for it); this just returns it quietly, so a
// test can treat any jsdom error as a real one.
if (typeof HTMLCanvasElement !== 'undefined') {
  HTMLCanvasElement.prototype.getContext = () => null;
}

// jsdom does not implement Range.getClientRects or getBoundingClientRect.
// CodeMirror measures the document through them, so mounting SqlEditor raised
// an UNHANDLED error — every test still passed while the run exited non-zero,
// which is the worst shape a failure can take. Empty geometry is the honest
// answer in a headless DOM: it makes posAtCoords return null, and the editor
// already falls back to the caret when it does.
if (typeof Range !== 'undefined') {
  if (!Range.prototype.getClientRects) {
    Range.prototype.getClientRects = () => Object.assign([], { item: () => null });
  }
  if (!Range.prototype.getBoundingClientRect) {
    Range.prototype.getBoundingClientRect = () => ({
      x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0,
      toJSON: () => ({}),
    });
  }
}
