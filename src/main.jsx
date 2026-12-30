import { loadLanguage } from './utils/i18n.js'
import { fillInsecureContext } from './utils/insecureContext.js'
import { ignoreDragsOntoBackdrops } from './utils/backdrop.js'

fillInsecureContext()
ignoreDragsOntoBackdrops(window)

// The language first: much of the interface is built from lists that are read
// once, when their file is loaded.
await loadLanguage()
await import('./boot.jsx')
