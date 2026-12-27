# Gold-Standard Feature Discovery (category-leader ideas)

Beyond matching competitors — features that would make this product a **category
leader**, prioritizing its unique multi-paradigm export DNA and industrial origin.

## A. Where competitors are weak (attack these)

| Gap in the market | Who lacks it | Our opportunity |
|---|---|---|
| **Cross-paradigm modeling** (relational + time-series + document + graph in ONE model) | DbSchema, DrawSQL, dbdiagram, Navicat | We already export to all of them — make it a *first-class modeling concept* |
| **Live drift detection that's trivial to run** | DbSchema/Navicat have it but it's heavyweight | One-click "is my live DB different from my model?" using existing introspection + `schemaDiff` |
| **IoT/Industry-4.0 schema modeling** (PLC registers, telemetry, downsampling) | nobody serves this | Native to our data model (register types already exist) |
| **AI that *edits the model*, not just chats** | most are bolting on chat | Diff-preview-apply on every AI action |
| **Beautiful + dense desktop UX with collaboration** | DBeaver dense-but-ugly; DrawSQL pretty-but-shallow | Be both |

## B. Flagship differentiators

1. **Polyglot Schema Compiler.** One canonical model → governed, validated DDL/IaC for
   13+ targets with a *compatibility linter* ("this CHECK isn't supported on ClickHouse";
   "this type narrows on MySQL"). Turn the export breadth into a *guarantee*, not a
   best-effort dump. *(Builds on `exportUtils` + `schemaDiff`.)*

2. **One-click Drift Guard.** Continuously (or on-demand) compare a connection's live
   schema to the model and alert on drift, with a generated reconciliation migration.
   *(Wire `introspectSchema` → `diffSchemas`; the pieces already exist.)*

3. **Time-Travel + Branch/Merge for schemas.** Server-versioned model with git-like
   branches, 3-way merge (reuse `schemaDiff`), and "blame" per object. Bring software
   version control to data models — DBeaver/Navicat don't truly do this.

4. **Telemetry/IoT modeling pack.** Native modeling of measurements, tags, retention/
   downsampling policies, hypertables (Timescale), MergeTree keys (ClickHouse), and MQTT
   topic ↔ schema mapping. Our origin makes this authentic and unmatched.

5. **AI Schema Architect.** NL → model, normalization/index/PII analysis, and migration
   authoring — all as reviewable diffs. Plus "explain this schema to a new engineer."

6. **Embedded data preview + sampling.** Browse/sample rows from a live connection inside
   the modeler; infer types/PII from samples to seed the model.

7. **Reverse-engineer → beautiful ER instantly.** Connect → introspect → auto-laid-out,
   orthogonally-routed diagram with subject areas in one action (DrawSQL-grade output
   from a live DB — a workflow most tools make clunky).

8. **Schema-as-Code + CI gate.** A CLI (`plc-schema`) + GitHub/GitLab app that fails a PR
   when the proposed model drifts from policy (naming, PK presence, index coverage, PII
   tagging). Liquibase/Flyway changelog emit for the apply side.

9. **Compliance & PII map.** Tag columns as PII/PHI/PCI; generate a data-classification
   report and masking DDL; export a GDPR data-map. Enterprise buyers love this.

10. **Multiplayer with presence + comments + review** (DrawSQL-class), but on a desktop-
    capable, multi-paradigm modeler — a combination nobody ships.

## C. Delight / retention features

- **Command palette (Cmd-K)** with fuzzy actions over objects and commands.
- **Diagram themes & export to SVG/PDF/PNG** with print-ready layouts.
- **Templates gallery** (e-commerce, SaaS multi-tenant, IoT telemetry, star schema).
- **Inline schema linter** with quick-fixes (missing PK, unindexed FK, naming).
- **Keyboard-first table creation** (type `users(id, email uq, created_at)` → table).
- **Shareable read-only model viewer** (server-backed, access-controlled).

## D. Moonshots

- **Bi-directional sync** model ⇄ live DB with conflict resolution.
- **Cost/perf estimator** for warehouse targets (BigQuery/Snowflake) from the model.
- **Natural-language querying** across a connected DB grounded in the model.

## Strategic read
The fastest path to "category leader" is **#1 Polyglot Compiler + #2 Drift Guard + #4
IoT pack** — all three lean on code that already exists (`exportUtils`, `schemaDiff`,
`drivers.js`) and occupy whitespace the incumbents ignore. Collaboration/governance
(#3, #10) are necessary for enterprise but are *catch-up*; lead with the differentiators.
