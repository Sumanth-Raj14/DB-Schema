import { afterEach, beforeEach, expect } from 'vitest'
import { appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MARK } from './pseudo.js'

const FILE = join(tmpdir(), 'plc-text-sweep.jsonl')
let leaks = []
const watch = (where, v) => { let s = ''; try { s = typeof v === 'string' ? v : JSON.stringify(v) } catch { /* not data */ } if (s?.includes(MARK)) leaks.push(`${where}: ${s.slice(Math.max(0, s.indexOf(MARK) - 60), s.indexOf(MARK))}`) }
const save = Storage.prototype.setItem
Storage.prototype.setItem = function (k, v) { watch(`saved ${k}`, String(v)); return save.call(this, k, v) }
globalThis.onApiCall = (name, args) => watch(`api.${String(name)}`, args)

const plain = new Set()
const look = () => {
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (!n.data.includes(MARK) && /\p{L}{3}/u.test(n.data) && !n.parentElement.closest('code,pre,kbd,style,script,textarea,.cm-editor')) plain.add(n.data.trim())
  }
  for (const e of document.querySelectorAll('[title],[placeholder],[aria-label]')) for (const a of ['title', 'placeholder', 'aria-label']) { const v = e.getAttribute(a); if (v && !v.includes(MARK) && /\p{L}{3}/u.test(v)) plain.add(v) }
}
let seen
beforeEach(() => { leaks = []; seen = new MutationObserver(look); seen.observe(document.body, { childList: true, subtree: true }) })
// Before the test file's own cleanup: this file's afterEach is registered first and runs last,
// so the observer has already collected what was on screen.
afterEach(() => { seen.disconnect(); appendFileSync(FILE, `${JSON.stringify([...plain])}\n`); plain.clear(); expect(leaks).toEqual([]) })
