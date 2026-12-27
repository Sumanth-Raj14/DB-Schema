/** Stands in for src/utils/i18n.js: English plus a mark that counts as a space. */
export const MARK = '\uFEFF'
export const t = (key, ...args) => key.replace(/\{(\d)\}/g, (all, i) => (i < args.length ? String(args[i]) : all)) + MARK
export const plural = (key, word, suffix) => word + suffix + MARK
