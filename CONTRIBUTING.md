# Contributing to PLC Schema Editor

Thank you for your interest in contributing!

## Development Setup

```bash
# Clone the repository
git clone <repository-url>
cd plc-schema-react

# Install dependencies
npm install

# Start development server
npm run dev
```

## Code Style

- Use **ES6+** features and **React Hooks**
- Follow existing code patterns in the project
- Use **CSS Modules** for component styling
- Run `npm run lint` and `npm test` before committing

## Documentation Compliance (MANDATORY)

Documentation is a first-class deliverable. **No feature, fix, refactor, schema/API change,
UI/UX change, performance, or security change is complete until the relevant docs are updated
in the same change.** Never postpone or leave docs stale.

Before marking any task complete, verify:

- [ ] **CHANGELOG.md** — entry added (date, version, Added/Improved/Fixed/Security/Technical Notes)
- [ ] **FEATURE_CATALOG.md** — feature added/updated (purpose, modules, APIs, DB tables, validation, status)
- [ ] **SYSTEM_WORKFLOW.md** — affected workflows/diagrams updated
- [ ] **MODULE_REFERENCE.md** — new/changed files & interfaces documented
- [ ] **ARCHITECTURE.md** — updated if patterns/stack/data/security/deploy changed
- [ ] **TESTING_AND_VALIDATION.md** — test inventory & results updated
- [ ] **OPEN_ITEMS.md** — bugs/debt/risks/backlog reconciled
- [ ] **RELEASE_NOTES.md** — updated on release-worthy changes

See the document index in [`README.md`](README.md#documentation). Keep cross-references intact.
Run `node --test "test/**/*.test.mjs"` and `docs/QA_CHECKLIST.md` (live-DB §3) as applicable.

## Project Structure

```
plc-schema-react/
├── src/
│   ├── components/     # React components
│   ├── contexts/       # React Context providers
│   ├── utils/          # Utility functions
│   ├── assets/         # Static assets
│   └── App.jsx         # Main application
├── docs/               # Generated documentation
├── scripts/            # Build scripts
└── electron/           # Electron app (optional)
```

## Submitting Changes

1. Create a feature branch
2. Make your changes
3. Test thoroughly
4. Submit a pull request

## Reporting Issues

- Use GitHub Issues for bug reports
- Include steps to reproduce
- Include environment details

---

/// Blackbox Factories — Industrial Automation Solutions