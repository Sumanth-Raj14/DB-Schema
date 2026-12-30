import process from 'node:process'
import pkg from './package.json' with { type: 'json' }
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { translatePlugin } from './src/utils/translateSource.mjs'

export default defineConfig({
  // Relative asset URLs. The default ('/') emits <script src="/assets/...">,
  // which Electron's packaged build loads over file:// — where a leading slash
  // means the FILESYSTEM ROOT, not the app folder. The window came up blank.
  base: './',
  // The app version, from package.json, so a bug report can state which build
  // it came from. Stringified because define does a raw text substitution.
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [translatePlugin(import.meta.dirname), react()],
  server: {
    // The dev server serves any file under the project, and data/ holds saved
    // connections and stored dumps. The first line is Vite's own default list,
    // which setting `deny` replaces.
    fs: {
      deny: ['.env', '.env.*', '*.{crt,pem}', '**/.git/**',
        '**/data/**', '*.{key,db,db-wal,db-shm,sqlite}', '.encryption-key'],
    },
    proxy: {
      '/api': {
        // Overridable so a throwaway API (a test store, a scratch database) can be
        // pointed at without editing this file.
        target: process.env.API_TARGET || 'http://localhost:3042',
        changeOrigin: true,
      },
      '/collab': {
        target: (process.env.API_TARGET || 'http://localhost:3042').replace(/^http/, 'ws'),
        ws: true,
      },
    },
  },
})
