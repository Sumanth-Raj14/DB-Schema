import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import { translatePlugin } from './src/utils/translateSource.mjs'

// The app sweep with every looked-up text carrying an invisible mark, as if it
// had been translated: a control that depends on its English label breaks, a
// mark in a server call or in saved data is a translation leaking into data,
// and text on screen without a mark can never be translated.
//   npm run verify:text      results in <temp>/plc-text-sweep.jsonl
export default defineConfig({
  plugins: [translatePlugin(import.meta.dirname, 'test/ui/pseudo.js'), react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/ui/setup.js', './test/ui/pseudoSetup.js'],
    include: ['test/ui/AppMounts.test.jsx'],
  },
})
