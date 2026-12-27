import { loadLanguage } from './utils/i18n.js'

// The language first: much of the interface is built from lists that are read
// once, when their file is loaded.
await loadLanguage()
await import('./boot.jsx')
