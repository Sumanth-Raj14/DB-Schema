import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { translatePlugin } from './src/utils/translateSource.mjs'

// Component and screen tests only. The node:test files (test/**/*.test.mjs) are run by
// `npm test` and are deliberately NOT matched here.
// CSS Modules need no config: Vite compiles them natively, so `styles.foo`
// resolves to a real class string inside the test run too.
export default defineConfig({
  plugins: [translatePlugin(import.meta.dirname), react()],
  test: {
    environment: 'jsdom',
    setupFiles: ['./test/ui/setup.js'],
    include: ['test/ui/**/*.test.jsx'],
  },
})
