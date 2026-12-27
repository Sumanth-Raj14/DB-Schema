import js from '@eslint/js'
import globals from 'globals'
import react from 'eslint-plugin-react'
import reactHooks from 'eslint-plugin-react-hooks'
import reactRefresh from 'eslint-plugin-react-refresh'
import { defineConfig, globalIgnores } from 'eslint/config'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{js,jsx,mjs}'],
    plugins: { react },
    extends: [
      js.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    languageOptions: {
      ecmaVersion: 2020,
      globals: { ...globals.browser, __APP_VERSION__: 'readonly' },
      parserOptions: {
        ecmaVersion: 'latest',
        ecmaFeatures: { jsx: true },
        sourceType: 'module',
      },
    },
    rules: {
      'no-unused-vars': ['error', { varsIgnorePattern: '^[A-Z_]' }],
      'no-undef': 'error',
      // core no-undef does NOT see <Foo /> as a reference to Foo, so an icon
      // that was used but never imported built cleanly and then crashed the
      // whole app at runtime. This is the rule that actually catches it.
      'react/jsx-no-undef': 'error',
      // A const named before its declaration IN THE SAME SCOPE is a
      // temporal-dead-zone ReferenceError the moment that line runs — in a
      // component, a hook's dependency array runs on every render, so the
      // whole view dies ("Cannot access 'activeConn' before initialization").
      // variables:false leaves alone uses inside callbacks, which run later.
      'no-use-before-define': ['error', { functions: false, classes: true, variables: false }],
    },
  },
  {
    // Backend + Electron main run under Node, not the browser.
    files: ['server/**/*.js', 'electron/**/*.js'],
    languageOptions: {
      globals: globals.node,
    },
  },
  {
    // Tests, scripts and the CLI are Node too. They were written as .mjs, which
    // the glob above did NOT match until now — so every test file in this repo
    // was parsed but had ZERO rules applied, and `npx eslint .` passing said
    // nothing about them. Proven by giving a .js and a .mjs file identical
    // `no-undef` and `no-unused-vars` violations: the .js reported three
    // problems and the .mjs reported none.
    files: ['test/**/*.{js,mjs}', 'scripts/**/*.{js,mjs}', 'bin/**/*.{js,mjs}'],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // A test may legitimately import a symbol only to assert that importing
      // it works, so an unused binding there is weaker evidence of a mistake
      // than in source. Everything else stays at error.
      'no-unused-vars': ['warn', { varsIgnorePattern: '^[A-Z_]' }],
    },
  },
])
