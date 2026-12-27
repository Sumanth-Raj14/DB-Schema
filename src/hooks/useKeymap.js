import { useEffect, useState } from 'react';
import { buildKeymap, loadOverrides, KEYMAP_EVENT } from '../utils/keymap';

/**
 * The live keymap: defaults plus the user's saved overrides, rebuilt whenever
 * they change (saveOverrides fires KEYMAP_EVENT), so a remap takes effect in
 * every mounted consumer at once.
 */
export function useKeymap() {
  const [keymap, setKeymap] = useState(() => buildKeymap(loadOverrides()));
  useEffect(() => {
    const refresh = () => setKeymap(buildKeymap(loadOverrides()));
    window.addEventListener(KEYMAP_EVENT, refresh);
    return () => window.removeEventListener(KEYMAP_EVENT, refresh);
  }, []);
  return keymap;
}
