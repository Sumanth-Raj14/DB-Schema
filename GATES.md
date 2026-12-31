# Gates: every feature from the Valentina Studio, DbSchema and DBeaver lists

OWNS: src/**, server/**, scripts/**, test/**, bin/**, docs/**, COMPETITOR_COVERAGE.md

Scope: every datasource and every feature named in the three vendor lists the owner
supplied is either present in this tool and proven by a check, or carries an
explicit ABANDON with a reason and a handoff. Nothing is silently dropped.

Ids are grouped: `D*` datasources, `P*` already present (regression guards),
`B*` to build, `X*` requires an owner decision before it can be built honestly.

## Datasources

- [x] D1: every database named by DbSchema, DBeaver and Valentina resolves to a catalogue engine the server can dispatch, or appears in a reasoned exclusion list
  CHECK: node scripts/verify-datasource-lists.mjs
  EXPECT: datasource list verification passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=fb0cb9c76ca7710349606e323a7c3bd053063aa49bb4a5c4cfbeaa960a66fc83; exit=0; EXPECT=matched; output-sha256=4988a214a2af5d6884ef5267ff85e88384bed720dc0225df5193bbf3d6dcf1ef; output-bytes=1097; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] D2: the connection picker and the server dispatcher cannot disagree about any engine
  CHECK: node --test test/engineCatalog.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=fbe8e878d7d070eca9d30bd88c97f188be63eddb3e2cf8424dfba6f92a3588d1; exit=0; EXPECT=matched; output-sha256=b118602c1ae587c408c210a787701f668001d5a6bf0d4104a96a980acfb5ee55; output-bytes=1063; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] D3: every engine advertised as a one-click JDBC download has a jar that is actually reachable on Maven Central
  CHECK: node scripts/verify-drivers.mjs
  EXPECT: VERIFY DRIVERS OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=84ef9c730b21a64d92f0a687a50bd81a07ca69d565349508e84d5535d1dbe413; exit=0; EXPECT=matched; output-sha256=d8f5f3c7d3ee92f9c4c093aa6f716390e232ada2e68310f7388f0bdddf115ac7; output-bytes=599; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] D4: every engine the picker offers is reachable in a group, with a chip, and declares its support tier
  CHECK: node --test test/engineCoverage.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=4a11cd2102cab67bd6d49a309eb3a1d556d15e7b1b741dac3a4b1e2fcf03ac33; exit=0; EXPECT=matched; output-sha256=4eccbeb83a1132a44814db1a97af8be497f29cd6bdfe6ca63b7c58e95edc241b; output-bytes=422; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Already present — regression guards

These are features from the vendor lists that this tool already implements. The
check names the implementation, because auditing by the vendor's wording was
wrong six times out of twenty-five.

- [x] P1: Database CI — schema snapshot, source-control history, schema diff
  CHECK: node scripts/verify-feature-presence.mjs --section "Database CI"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3066d4edef6a0ec3877c0e6664c56b443380ac13e66ae3c6c5e47130edc1d2e5; exit=0; EXPECT=matched; output-sha256=d46327ab2f25f1dfcb7add33e71e80f5ca39fe6a30547482a781601b73f27eec; output-bytes=62; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P2: dump and load, including full-table paging with no silent truncation
  CHECK: node scripts/verify-feature-presence.mjs --section "Dump and load"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=7b6331836186b52e9014d374d95c1bdc5093d69c7af6780ca154d913e7e3d4ec; exit=0; EXPECT=matched; output-sha256=a3b543cb37a8968603bd5a96ec51b27d9c9bb4c3843fa53fd5f320499a2c236e; output-bytes=64; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P3: SQL search across the database, and query-history search
  CHECK: node scripts/verify-feature-presence.mjs --section "SQL search"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=57bb227b467f0fffdcd1eef5b3e79470a64b5c4c02b92e07505af844af87e75c; exit=0; EXPECT=matched; output-sha256=90fe59bc61eabde8e9bc5adb3654272155c40c8a17401e5341c61bd2258b15e9; output-bytes=61; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P4: utility — CLI, CLI reports, data transfer with chunked batches and honest cap disclosure, import wizard with saved mappings, SQLite diagnose and compact, SSH/SSL, generated documentation
  CHECK: node scripts/verify-feature-presence.mjs --section "Utility"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=8bc78c53c45270a8341bbc7b6620849e2f1bf4377a97e58bdf6b0fabb134618b; exit=0; EXPECT=matched; output-sha256=b388ad5a0dd248f8b6dda9109fd428257117d2084c51ccae884c70a50d0611a0; output-bytes=59; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P5: productivity — bookmarks, connection import/export, tour, shortcuts, remappable keymap, snippets, workspaces, dark theme, command palette
  CHECK: node scripts/verify-feature-presence.mjs --section "Productivity"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=514a89927e9b28aecd404243ed1fa7d15c83e5c8bb1e2d6284143aa50b8b46a3; exit=0; EXPECT=matched; output-sha256=2f8e0527863df913b78b08cbad3a847f384314313ad4d268d2a6e7b72172847d; output-bytes=64; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P6: server administration — users, roles, sessions, server info, health, MongoDB admin, production guard
  CHECK: node scripts/verify-feature-presence.mjs --section "Server administration"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3c967f08a3364a4bb8d9824690f79b1f6b1e31597bff9f973cd3805cf730eabe; exit=0; EXPECT=matched; output-sha256=73f0b354f9be3a025031545056f0f6852828d9e3cd322b1e3756425d45250de7; output-bytes=72; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P7: SQL editor — autocomplete, multiple cursors, cancel, format, function browser, parameters, inspections, unsafe-command gating, EXPLAIN, charts, per-statement results, snippets, themes
  CHECK: node scripts/verify-feature-presence.mjs --section "SQL editor"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=9d3988fe8f9061b9c02bf5b982513b8093a9e4594b993c9345f10f302d2cc1e0; exit=0; EXPECT=matched; output-sha256=3aed60fcf00b65bf59ef377c135b975ff77f2f7a966a513dcceb8cb21e1a9839; output-bytes=62; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P8: data editor — editing, transaction mode, saved filters and layouts, number formatting, Excel paste, cell viewer, mock data, FK navigation, five export formats, entry form
  CHECK: node scripts/verify-feature-presence.mjs --section "Data editor"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=4de40b26cb4fc7e434509f2b5c5d562d95c4440c4c6c82041726fb2eb8e69ad2; exit=0; EXPECT=matched; output-sha256=9e5330283c5434be9c1898c41e19b6022923f5405b1f0512597fd94de0041399; output-bytes=63; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P9: schema editor and diagramming — tree, live ERD, reverse and forward engineering, zoom, virtual FKs, object editor, property inspector
  CHECK: node scripts/verify-feature-presence.mjs --section "Schema and diagramming"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=9a97b4ebfba3a858673fb4dc048f5876090dbbe70a8f984ee9749c6f13d5df1d; exit=0; EXPECT=matched; output-sha256=479a140cd34523bf1fbb1b15e7b3434dc556a6433a9ea95fa4460030597a4962; output-bytes=73; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P10: visual query builder generating SELECT, INSERT, UPDATE and DELETE
  CHECK: node scripts/verify-feature-presence.mjs --section "Query builder"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3b516842b68de51e051a1c9db89bda62e568b7291263b9a2a2d31a60a658913a; exit=0; EXPECT=matched; output-sha256=5b6493e8d19c0e8d30ab047c38585546722fd0e8648c0fc5a7073c403e92a6dd; output-bytes=64; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P11: report viewer — HTML, print/PDF, grouping and aggregates, barcodes
  CHECK: node scripts/verify-feature-presence.mjs --section "Reports"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=ee4ba1a8ac956a459ea37c7c1a28ad4a63c2bf21712d3d90cf6179cf579e7c34; exit=0; EXPECT=matched; output-sha256=eda8774f1d745a61dba67354295a9c6b48583bf242baede1e8b4b1466e5516c9; output-bytes=58; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P12: export formats reachable from the live-database lane, including the non-relational engines and diagram export
  CHECK: node scripts/verify-feature-presence.mjs --section "Export formats"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=fe3a00441cf33ddf1e11afcae9866729e1789868bcda7ed07c65d5879fac2901; exit=0; EXPECT=matched; output-sha256=1e148aa104341ed8d52e59a9e05916657ec22df6bfeafe488501679a448a79a9; output-bytes=65; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P13: safety — read-only write gate, read-only PRAGMA allow-list, in-app prompt that works in Electron
  CHECK: node scripts/verify-feature-presence.mjs --section "Safety"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3c0949af24de3fda29088883843c006e87770e1427af07f8d54a71f82468f5c6; exit=0; EXPECT=matched; output-sha256=c3a0167673c14e9b1c173ccbb544a88fa86fcb0c180412b3de7812f2cf5e342b; output-bytes=57; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] P14: the whole suite stays green — lint, node tests, component tests, production build
  CHECK: node scripts/verify-build-gate.mjs
  EXPECT: BUILD GATE OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=67065d6b14dc944709527b7b54fe64e1ab5856c50f4a274227bb20c7489f9a75; exit=0; EXPECT=matched; output-sha256=fd5ee0ddf6b31d2be44a475ac95728bc741442f244016f3427b318b975770e86; output-bytes=431; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] F1: every row of the owner's vendor feature list is accounted for — implemented with named evidence, or tracked as a gate, a decision, an abandonment or a reasoned exclusion
  CHECK: node scripts/verify-feature-coverage.mjs
  EXPECT: feature coverage verification passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=cc29d2ec76b072286900f3f4cecd0642715c9c9258ac1d6707353c5e1fd2c65c; exit=0; EXPECT=matched; output-sha256=ee5b6e13cb3d6565484ca017268eb563f31db488aba44948e3b5597a801ec50d; output-bytes=219; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## To build

- [x] B1: Valentina "Error Look Up" — explain a vendor error code in plain words, for SQL Server and the other engines we drive
  CHECK: node --test test/errorLookup.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7db7ef6a77b318725aac9d24b6644b798982859aff90ac5442cd24e0cbf30452; exit=0; EXPECT=matched; output-sha256=daf5477b66143d856991c82df619516bd71961921dfad2ddd32645513bfde9b8; output-bytes=2331; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B2: Valentina "Errors Console Panel" — one accumulating list of every statement error in the session, separate from per-statement results
  CHECK: node --test test/errorLog.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=6e4ec5b13e3f36ad233e7494fc43ffb85ac6bbc61c1a324fc98fac9a5ab6b692; exit=0; EXPECT=matched; output-sha256=72cbfb7ab1b3265513808aa61181799b063bc0dffdaedec1c3e8663ca4a356d2; output-bytes=1621; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B3: database-specific cell editors — SQL Server RowVersion, DateTimeOffset, SmallDateTime, UniqueIdentifier, VarBinary, Image; PostgreSQL arrays, Enum and Geometry
  CHECK: node --test test/cellTypes.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=866fd96e4b8bc85cd0234c6d54538d58d155a7f6475aa62af8545a2151992b7f; exit=0; EXPECT=matched; output-sha256=fbfb0d23db0f0d92956ca533cbf7c4c2962e74d37516cd7a9aac4d26432f8418; output-bytes=1752; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B4: MySQL Workbench `.mwb` diagram import
  CHECK: node --test test/fromMwb.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8c45854b7a7171ebcea61dbab8ebf6fa6a7c0e93011c36d5bf6e883efd1a4289; exit=0; EXPECT=matched; output-sha256=b36b1ac0ff14e83693e68aa6e28c9fe2316b4e0c99c9e0849e3a9719a7fbcafb; output-bytes=1159; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B5: virtual links reach the query editor, data editor and autocompletion, not only the ERD
  CHECK: node --test test/virtualLinks.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=566bf64e3c67b5c0c39f4545eedb5da86fa82f9256b1ae565c70715f5c0cdddf; exit=0; EXPECT=matched; output-sha256=5b917f081a1a10eda5c207508801e9f0cf23227276102b05853b97bfd04d9b29; output-bytes=1065; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B6: data transfer reads in pages, so a table larger than the current read cap can actually be moved rather than copied partially with a warning
  CHECK: node --test test/bulkScope.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8869ea550e9cb1a750221a3f8312e30ee5af80fe63b9eaaccfd6414483fcf0fa; exit=0; EXPECT=matched; output-sha256=531ed7c1f66b038732c3337c822272defdfbeb075aecf97efb81c68ee86b17a3; output-bytes=1738; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B7: keyboard shortcut SETS with conflict warnings (Valentina "Keyboard Shortcuts Sets / Warnings")
  CHECK: node --test test/keymapSets.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=cb663569548349a06bc1282f62973e396be860ef9fa9f150f2d9b95df85db1aa; exit=0; EXPECT=matched; output-sha256=d4e4529f80c82af43250f04b9c8ada823605fb68eb0dcdbbc9dd68e859ad297c; output-bytes=976; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B8: SQL editor — "execute only the selected SQL", find/replace within a selection, and move line/statement commands
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=0858f4f15f47d7bb38b8bb3c546d8ce8f05f632480bb254c1b3b7b61553e1faf; output-bytes=3275; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B9: Valentina Script Editor — a JavaScript editor with autocomplete and code templates, WITHOUT the QProcess shell-out surface
  CHECK: node --test test/scriptRuntime.test.mjs test/scriptTemplates.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=c23f9fad9625f4cefb766d825ef5950c462adbe33b5cdf831dc60ef7cf1d71e2; exit=0; EXPECT=matched; output-sha256=437e25c1e2901bfb836831fc668da0f5272f619f093fc6b94ff3e33b7af3d44a; output-bytes=2896; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B10: Project Manager — named projects holding datasources, saved reports, scripts and resources
  CHECK: node --test test/projects.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=899ce7e64e71cfb329019ef37c890274494371c431e38a57efb620f9dfe39a0f; exit=0; EXPECT=matched; output-sha256=df7c67adcd46d2ae37467e8990edbfaf5efb5e4d341b0efce70cc4c219c34fbf; output-bytes=1112; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B11: report model and renderer — parts (header, detail, footer, last-page footer, multi-part through sections), controls with size, rotation, foreground/background, text and border opacity, justified text and fill-in, conditional styles (=, <, >), parameters, watermark, double-sided labels, and lossless JSON save/load of all of it including each control's position (the position as printed, and a second detail part, are B43)
  CHECK: node --test test/reportModel.test.mjs test/reportRender.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e97ef3c1eede563ab44d4ab745561ad2032abc097a5b100917b0a867c6a8f07d; exit=0; EXPECT=matched; output-sha256=9dd5343bdea0386f7f9a87045fa446cb4da104a109b968df59195d08f1e43995; output-bytes=3454; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B43: the rendered report puts every control at its own x/y position, and draws every detail part of a multi-part report, not only the first
  CHECK: node --test --test-name-pattern=B43 test/reportLayout.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=5c94755d6ba8c061965a6d31513565bb336a4e0ce17d8248903cb328716cd69a; exit=0; EXPECT=matched; output-sha256=430673732b9c5b66c3b78e963b08665c42b0c9888123f5582582f61ce8fb4111; output-bytes=281; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B39: visual report designer — drag and drop controls and fields, part tabs reordered by dragging, convert a control's type from a context menu, multi-select copy/paste/delete of parameters, reachable from the report dialog
  CHECK: node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B39
  EXPECT: /^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=5982881300bce8db108ec491571d2f019ba342e4be066f5e7555623ce726de29; exit=0; EXPECT=matched; output-sha256=b8c6cb4262ef89294fa533ac08eee1d749bf03538feba1b585c56c97f895621a; output-bytes=260; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B40: report scripts — JavaScript in the sandboxed worker, SQL through the read-only write gate, MongoDB query as JSON or JavaScript, each run logged
  CHECK: node --test test/reportScripts.test.mjs test/scriptRuntime.test.mjs test/readOnlySqlEngines.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B40
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=25c6f22426c39e4969b5113106c08ebffeb59fed42a7329ec2afb5137fd24c13; exit=0; EXPECT=matched; output-sha256=ea0210540a9a654ecb3b6bae34aef4039778cb258e8c38ea47dbf6cfcae0e019; output-bytes=6305; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B41: the print log records, with each print from the report dialog and from the designer, the printer chosen in the app's printer picker (the default preselected) and the print options; the browser says plainly why it cannot name a printer (that the desktop list is real and is the printer the job went to is B44)
  CHECK: node --test test/printLog.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B41
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=5bb11a31eb68fbdeee48251b78e64fdfe0428ca517c82ecb5e5b7a36b32ca85b; exit=0; EXPECT=matched; output-sha256=1346cea53e6b7d9b61a890f9f4908aa731b7a403d8e8e5f893b9cff9853d3f10; output-bytes=883; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B44: in the desktop app the logged printer is the printer the job really went to — the picker's list comes from Electron's own printer list over the preload bridge, and the job is sent to the chosen printer instead of being re-chosen, unseen, in the system print dialog
  CHECK: node --test test/printReport.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B44
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=0777d546539c6ce8e6ca7ae2191cd7bc622aef874ad29a2396d0a4928840a983; exit=0; EXPECT=matched; output-sha256=7d9fe4b8572f3d99ea5f410513919e5fe5b285a15ae578196c1088a6794c3825; output-bytes=642; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B42: report profiling — render cost per region counted in draws, and where regions split across pages (region, row and starting page), shown under the designer's preview (the time per region is B45)
  CHECK: node --test test/reportRender.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B42
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=f1c54c5c413d21ed48370f4d54578bc972dd93b5d49d99038047fe46f51f7da8; exit=0; EXPECT=matched; output-sha256=67aa062420c2cd937e7856096182524d548291121839e6337da83bf104f27b84; output-bytes=2366; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B45: report profiling measures render time per region — a region that is costlier to draw reports more milliseconds than a cheap one, and the designer shows that measured time
  CHECK: node --test --test-name-pattern=B45 test/reportLayout.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B45
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7dbe14f70b23729866834e4e079e3f733705754f5a33914df730b78c9c0268bf; exit=0; EXPECT=matched; output-sha256=c7e03b97b69c6ff8fe9db3b7d5c86d58f6fbf59e79c25578515bc333dac7ea80; output-bytes=461; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B46: report objects support JavaScript — a control or part carries its own script or JavaScript expression over fields and parameters, evaluated in the sandboxed worker when the report renders
  CHECK: node --test --test-name-pattern=B46 test/reportScripts.test.mjs test/reportLayout.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B46
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=58cf8cbdffa0844ef5844a16164e5aa9b4acef0f0c0892057ea29b9569c45b5d; exit=0; EXPECT=matched; output-sha256=1c50c804e0295873e0e23f282aaf803f8a450c6deff72601646eb207b11add24; output-bytes=961; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B47: a report can be generated from JSON data — a JSON document of rows, pasted or opened from a file, is a report data source alongside JavaScript, SQL and MongoDB
  CHECK: node --test --test-name-pattern=B47 test/reportScripts.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B47
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1645dc67330683d666aa275256044a6f2c21de35dfc7d28bde928eca0d866bef; exit=0; EXPECT=matched; output-sha256=b361ae86a210693a75927fe386c075bcb1400dc4a99207caec485d641a46418c; output-bytes=493; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B48: multi-column report layout — detail rows flow into several columns, filled across or down, with column header and column footer regions, while the page header and footer still print
  CHECK: node --test --test-name-pattern=B48 test/reportLayout.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B48
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=99f0080d19798ba3b4fe0df11357ae165665400a1a9ce2061fa00db093399478; exit=0; EXPECT=matched; output-sha256=21847c773c9cc5b4b62c8c61fd3fee189d623b3f738907e2381fe53b6a82f4c5; output-bytes=815; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B12: forms work end to end in a real browser — a form designed by drag and drop, saved and used; every built-in control; subforms; filters; editing a view; JavaScript and Python scripts with own and third-party modules; reports printed from a script; opened from the command line
  CHECK: node scripts/verify-forms.mjs
  EXPECT: /^FORMS OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=268396e072e63e312bfc3acf5c2cfc08da6caf1a098eff50c1fe493da0c880e8; exit=0; EXPECT=matched; output-sha256=0dbf147c18233554e6e28bf0198cebd822f1a141a77fb4cab9e67e8d90f1ece9; output-bytes=1437; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B49: the form document — layouts, multi-control edits, a form generated from a table, and files that round-trip or are cut down to what is known
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B49 test/forms.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=bb46fc179948f1d081c3e4d26ef39574f42e42ffec9b7c63772c0e08cf531881; exit=0; EXPECT=matched; output-sha256=9e5ec1a032605135a07a37ee84f37fd93949db7f0a8b252716ec57c977a33d58; output-bytes=403; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B51: form records — move, edit, add, delete, required fields, bound parameters, subforms by field or parameter, lists, and views edited on SQLite and on a real PostgreSQL
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B51 test/forms.test.mjs && node scripts/verify-form-views.mjs
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^FORM VIEWS OK\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ce90858888f9749737c945b65b6c62a501a83b36cd2c4b46f2f2f844e480a86f; exit=0; EXPECT=matched; output-sha256=c2366b25bb0540399dbdde5d65beff8c1f9342d6bc8e2abfd4641612eacbeb8e; output-bytes=680; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B52: form scripts — change records and controls, pass values, stop a save, name the line of an error, are stopped when stuck, stay in their sandbox; completion and templates
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B52 test/forms.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=a40c5d4d1b87d5612f6841289516ead4f4904fa374b9af437df63e97d2169b57; exit=0; EXPECT=matched; output-sha256=9d35f36c043aa36e43fe3b42ba588256f1efe151cf420da02ef6920d539671a7; output-bytes=637; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B53: where forms live — local projects, projects shared on the server without overwriting newer work, start-up scripts, windows that do not block, and an address with parameters
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B53 test/forms.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/Forms.test.jsx
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1d33a825840054383c5f2d819b1963bc6732d2015e6f7c3b078f1cfcf0ee04c4; exit=0; EXPECT=matched; output-sha256=dcbdce53ae9491d6e8a2c46ab18ba096eece93d474d04c85191e1448f74ef736; output-bytes=624; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B54: reports from form scripts — made in code with their own data, printed with checked options
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B54 test/forms.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=728dd99ab94774dc6547ecadacb25823425466f7e8372df78b6ce74941262d60; exit=0; EXPECT=matched; output-sha256=365e0d916c00b8d4d21a9bcda4f1177f7306784832ed8f54b7fd0a5c589d9c66; output-bytes=224; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B55: programs from form scripts, desktop app only — asked about with the exact command, started without a shell, both ways of input and output; PowerShell, Python, Node and bash run for real
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B55 test/forms.test.mjs && node node_modules/electron/cli.js scripts/verify-form-programs.mjs
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^FORM PROGRAMS OK\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=89dd3eb9ecedc9ba6ef226e55258fd559d229e2e049a4029abe8463f999681a4; exit=0; EXPECT=matched; output-sha256=be3c6261f6410ac3579b76e61d0d130b9dbaaf38b9ece498ca69119241e3de56; output-bytes=416; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B56: the built app, not the dev server — behind sign-in as the network mode serves it, and from file:// under the desktop policy — starts in German and runs a JavaScript and a Python form with no console error other than the blocked web font
  CHECK: node node_modules/electron/cli.js scripts/verify-production.mjs
  EXPECT: /^PRODUCTION OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1045bb8225f7b3ff2386e5945a86b0ccfb94071cc693c0002bdfa5477b8dec01; exit=0; EXPECT=matched; output-sha256=c258b36b103187809cf8ef224c9233b99826c38dd43230c415e4d58b9e19eea7; output-bytes=463; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries


- [x] B14: SQL search results are navigable — open a hit in the schema tree, browse hits by object and by path, and build the search filter visually
  CHECK: node --test test/searchResults.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=87f4532ebefd81c106e82efcfc2c2c509886a5e3af95ad2be47972a07bf76554; exit=0; EXPECT=matched; output-sha256=2bc1b9e7109ab383aab6827e3012cb6c6aa9779852b74a7132b44b7ef05018d7; output-bytes=880; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B15: preferences — a feedback entry in Help, toggling the bundled examples, and showing default SSL key paths in the connect dialog
  CHECK: node --test test/appPrefs.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=783aa6c440ca62632cc76cb7e5393f1e79916890dfb1d922e53f3e4e85987e0b; exit=0; EXPECT=matched; output-sha256=4a05e038f68d3780cb897884fc9b42b0d997fcc88b2a30f66a7525349aad6747; output-bytes=834; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B16: snippets can be associated with specific databases, and the picker says how many are hidden by the current filter
  CHECK: node --test test/snippetScoping.test.mjs test/snippets.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=25d9b13469b76a68f1911da030511f4b7b5239d4953941d8afdb13db7fa9af87; exit=0; EXPECT=matched; output-sha256=907070dd7831f73d5aacb596dab444e130a185c40181c6c1628b4f2a23326481; output-bytes=3399; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B17: a workspace also captures bookmarks, recent databases, recent queries and snippets
  CHECK: node --test test/workspaces.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=c4bb08270cf44aa4b657f44500b546c29ee4581999f3689344510cfc148c9d28; exit=0; EXPECT=matched; output-sha256=11bcfe1446c4e846314a12721739a0c6d81bf00a7bed7b0178ddb754f1453840; output-bytes=1079; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B18: view the server's own log for PostgreSQL and MySQL, read-only, naming the grant needed when permission is refused
  CHECK: node --test test/serverLogs.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=143f81c6ddf76f8afc2d15af20dfc717600921590f54a06cbba65a165b16b731; exit=0; EXPECT=matched; output-sha256=c99087657c9674368350860a9158592b348d92a38957849f6b894a23d8fe8edc; output-bytes=504; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B19: dialect quirks — filter out MySQL's DELIMITER command, and recognise the MariaDB-only keywords
  CHECK: node --test test/dialectQuirks.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=c0b2482b9760a27e2ef98c2d32fc3ea0cacce260a58dc14c91bfb6046f6af082; exit=0; EXPECT=matched; output-sha256=187377c9fd007c9009c7a623811f5734009d70fd35d330ec4ac8e4b1f990f1de; output-bytes=1149; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B20: MongoDB command templates (basic, aggregation, query and write), searchable and reachable from the Mongo tools modal
  CHECK: node --test test/mongoTemplates.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=102cbb8eb2aeb3f7cd09d79dd94ce412546230b5f186aa6c090ad0667b4a1028; exit=0; EXPECT=matched; output-sha256=8980ad371fea988cbf7f4571aee4c046a50c1887f277a414e88fa710aeb99af8; output-bytes=1314; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B21: PostgreSQL schema objects beyond tables — notification channels, domains, user-defined types, function category, generated columns, and readable function arguments in a DROP confirmation
  CHECK: node --test test/pgObjects.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=3139c236fbb35a95ecd5caa6c6bdaf2040c4e0175f431fdc910e4a81dc3bfe7d; exit=0; EXPECT=matched; output-sha256=e3c2d45c15c87066dffec82c021cc154e40c6e46c8936ede3fc4b6ad7f295b97; output-bytes=1560; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B22: edit the result of a VIEW where the engine allows it
  CHECK: node --test test/updatableView.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=489f9eae0c586902a64b5d7403ccea2ddea4dbe6883bd6027c3ffd44c901fd5e; exit=0; EXPECT=matched; output-sha256=c8c3cea9b95f9e2436d5bbf5f15a9e3876f442f96d7f14f45d354c962a9f1a91; output-bytes=2055; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B23: autocomplete resolves table aliases, so "o." offers the columns of the table o refers to
  CHECK: node --test test/sqlAliases.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=09a455b3310150d2c3df7a6a2f92fc5ea8876d687c80baedfcd5547e32a79dd3; exit=0; EXPECT=matched; output-sha256=3253cc6a2542565d04a2d94afbdf2e259a2cbdd86439d7ad800f77529074d66d; output-bytes=1000; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B24: the editor reacts to the session — refresh the schema after DDL runs, and offer a default-schema menu per engine
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=7ea7e9dfc8aad99415ad9a24ca16631535e4df7bed946cf327cbeae300b65eb3; output-bytes=3273; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B25: drag several schema objects from the tree into the SQL editor, which inserts a join-aware SELECT rather than bare names
  CHECK: node --test test/objectDrag.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e3dee98dc99bd880c7b6057f923368645003b2128b504039d3ed98a0fb1732bf; exit=0; EXPECT=matched; output-sha256=247e008919bd732682f7579a4af1e9af953922b619b88002b6f6e5f0f369fa0c; output-bytes=1468; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B26: editor conveniences — Excel export with images, quote and escape clean-up, a visual format bar, and value-list highlighting
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=22402a7d3fa3085dde1cbce662103ec87ed074ec9ffeba80255c419387af11ec; output-bytes=3273; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B27: warn when an INSERT's column list and value list are different lengths
  CHECK: node --test test/insertArity.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7e9a869a3b798251163316764dd10cdb0b0962d329d2125afdc4e5eedcaeab85; exit=0; EXPECT=matched; output-sha256=d267fd6d5f66aaeb0e46d89df8f30eed324a72d78be6fd3827ebe10a918e9b70; output-bytes=761; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B28: set one value across all rows, or across the filtered rows
  CHECK: node --test test/bulkScope.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8869ea550e9cb1a750221a3f8312e30ee5af80fe63b9eaaccfd6414483fcf0fa; exit=0; EXPECT=matched; output-sha256=68f441b7baa17c5975fa3eb7a304c97f8c7bfc0d5004d5c86d64d436c7b47cb1; output-bytes=1740; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B29: export the visible grid rows to HTML and to SQL
  CHECK: node --test test/rowExportHtmlSql.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=608b456a513e8db4adb1b9aae9403badde29004a82d158b9d6927e6644f03759; exit=0; EXPECT=matched; output-sha256=08a213ca67cc1bb76a3d4f3f1bbe6834b28a87c02eaa3088c3e44b40bf90efec; output-bytes=1063; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B30: duplicate a saved query, and generate a query against a temporary or in-memory table
  CHECK: node --test test/tempTableSql.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7086cc0367e2b3eae1773a2c27fc381c6fb2d861a318f0cb936c812b954a0c49; exit=0; EXPECT=matched; output-sha256=0504a2774d833ee4e1a6b456fdd84287089666c2fb4c590a9ce759b7af62765e; output-bytes=1375; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B31: diagram print settings — paper size, orientation, scale-to-fit and a link-count property
  CHECK: node --test test/diagramPrint.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=63dd03a1bf97c91ec88542f5acbcd5f277acf3e90929f5d5c6991cd46001a493; exit=0; EXPECT=matched; output-sha256=8a5ff99f425b461b425b59ff8ae8accdc007d9fcebbac8131c74784e57f942c9; output-bytes=819; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B32: export a report to PostScript and to OpenDocument Text
  CHECK: node --test test/reportExportFormats.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=555cf55aa384a855e59da6b880893cda6c2b846c0a1caa87c9e298d129df82aa; exit=0; EXPECT=matched; output-sha256=ef15a20080e807ddd3aa2047c436851f9db808beb7e2ef5da63a2fd1775d943e; output-bytes=628; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B33: dollar-quoted string literals are highlighted in the editor and masked by the inspector
  CHECK: node --test test/dollarQuoting.test.mjs test/editorDialect.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=639534ae2bb304c364479b531a3aa429855aabeb5cba4603f357f643d6d7a07f; exit=0; EXPECT=matched; output-sha256=f74890d89169fba1022a0184601b0f24ee4538d9814c20fdf5bd0a51dc2c8d35; output-bytes=1106; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B34: the Mongo collection editor remembers the view mode (list or columns) it was last left in
  CHECK: node --test test/keymapSets.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=cb663569548349a06bc1282f62973e396be860ef9fa9f150f2d9b95df85db1aa; exit=0; EXPECT=matched; output-sha256=581c4ccdcb053f37dccb55c9c0e244cb4b2d84d11fd9897a47f521578fff7f9f; output-bytes=976; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B35: the remaining autocomplete refinements — regex-style matching, suggestions for SET inside an INSERT, and lower-priority keyword suggestions ranked below real identifiers
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=c12100034137b000213a7b8dddf6e830e4db341706affb271f86e0507ff710bf; output-bytes=3277; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B36: a default font can be chosen for the diagram and is used by the SVG and PDF export
  CHECK: node --test test/diagramFont.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=633920a4901ca1bded5d907d7be27732118ee3954f0399ec746b1d097c8583bc; exit=0; EXPECT=matched; output-sha256=b448bcb6c172a9a8ceea0035ffd4d50908a98517cc164daa7b4c3c1783742617; output-bytes=528; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B37: the ER diagram is a drop target too, so dragged tables are added to the canvas
  CHECK: node --test test/objectDrag.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e3dee98dc99bd880c7b6057f923368645003b2128b504039d3ed98a0fb1732bf; exit=0; EXPECT=matched; output-sha256=eab66c49d716adf7101e8a5a02fe123c8f1c0e3f02944b5305f69ddc806702d9; output-bytes=1468; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B38: virtual links are offered by SQL autocompletion, as real foreign keys are
  CHECK: node --test test/virtualLinks.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=566bf64e3c67b5c0c39f4545eedb5da86fa82f9256b1ae565c70715f5c0cdddf; exit=0; EXPECT=matched; output-sha256=720db2e900a9e90c55a2afb0531f41d74146134ac4eea9c077b42beb2a4bba1d; output-bytes=1068; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Needs an owner decision before it can be built honestly

- [x] X5: a server-side dump store, so dumps can be listed, filtered and restored without the user tracking files themselves
  CHECK: node --test test/dumpStore.test.mjs && npx vitest run test/ui/RestoreModal.test.jsx
  EXPECT: /^\W*fail 0\s*$[\s\S]*Tests\s+1 passed/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=b5f36f8307c61ea03166c09a8dfac7eca482866307b32baf1bdc2c2cb5f9563a; exit=0; EXPECT=matched; output-sha256=6ae7483116a948349ef334bd50328b0e9547e124558684e48853a6bb8bf399e5; output-bytes=653; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X6: Python report scripts, with built-in, custom and third-party modules, run in the browser sandbox (Pyodide) and never on the server
  CHECK: node scripts/verify-python.mjs
  EXPECT: PYTHON SCRIPTS OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=13c9055aebb29135e573be637ac48727c0f94d8d35403d3fe62e8caf404bf621; exit=0; EXPECT=matched; output-sha256=33aaed3480dbb709728a15582bf01d8c36e86821c39a9a2978ab7a44414d8c60; output-bytes=410; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X1: the interface in French, German, Italian, Japanese, Korean, Polish, Russian, Spanish and Ukrainian — text written in the interface components is translated with its values kept, and in a real browser every tab opens in each language without overlaps and none was saved or sent to the server in the 144-screen sweep (the user guide, lessons, starter model, AI replies and messages from the server and databases stay in English)
  CHECK: node --test --test-name-pattern=X1 test/i18n.test.mjs && node node_modules/vitest/vitest.mjs run --config vitest.pseudo.config.js && echo TEXT SWEEP OK && node scripts/verify-sync-languages.mjs
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^TEXT SWEEP OK\s*$)(?=[\s\S]*^SYNC AND LANGUAGES OK\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=08ff6e2563c6fcc1d51fca0c09aa4d58c9df18905d8615677850e0a927069f6b; exit=0; EXPECT=matched; output-sha256=f589f3b3012c2458ad7822cf71de052e93f0d153b823e99bdd1308a6bdccbea6; output-bytes=2121; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X2: SQLCipher encrypt / decrypt / rekey for SQLite databases
  CHECK: node --test test/sqliteCipher.test.mjs && npx vitest run test/ui/EncryptionModal.test.jsx
  EXPECT: /^\W*fail 0\s*$[\s\S]*Tests\s+2 passed/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=a4c698d4e20fbaf98881404556213429da184ee5d88f729c820e0bf2645ebb55; exit=0; EXPECT=matched; output-sha256=ab52c822941361265c05b0f3371e0a6fbd5e96729dc271aa4ee85128836fb8cb; output-bytes=792; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X3: Bonjour / mDNS discovery of database servers on the local network
  CHECK: node --test test/discovery.test.mjs && npx vitest run test/ui/DiscoveryModal.test.jsx
  EXPECT: /^\W*fail 0\s*$[\s\S]*Tests\s+2 passed/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7af9c567c781e5fe812904c6136a6d3ddd210a33ffa77ff2c2448be88b1bbe20; exit=0; EXPECT=matched; output-sha256=f4115715fdf38c516dbff74444f2ddf27f61ae282613083a6561b3dc4f778248; output-bytes=976; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X4: synchronise bookmarks and snippets through Google Drive or Dropbox
  CHECK: node --test test/cloudSync.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1ef9af5bc954f0899cb36ea0aba352374a9b57f2ec3eef693af8040885c10574; exit=0; EXPECT=matched; output-sha256=199b9b24699aa9fd0e93bbd77f177dd4de90453cfbb3813b728528a10058838c; output-bytes=721; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Time-series databases

Live gates (T1-T5) need the real servers: scripts/verify-timeseries.mjs takes their
addresses from PLC_TS_* variables and fails when one is missing, so a green result
can never come from a server that was not there.

- [x] T1: QuestDB connects, lists tables with their time column, partitioning and retention, pages the data grid newest first with nanoseconds intact, exports, explains and cancels
  CHECK: node scripts/verify-timeseries.mjs questdb
  EXPECT: /^questdb: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1fec3adfb4b4ad20b5753873729fa065bde5466695b3899d643b1b851289cc7c; exit=0; EXPECT=matched; output-sha256=391cd3ab508d2fe2c0a5faddc34de49d85caef53052174ec4a9b1e8d91ef5387; output-bytes=30; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T2: A read-only connection is refused writes on servers that speak the PostgreSQL protocol but ignore its read-only setting, and GreptimeDB lists its tables with time index and tags
  CHECK: node scripts/verify-timeseries.mjs greptimedb
  EXPECT: /^greptimedb: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7ae8ca0bdb39d8c34e67f2abe41cf745eb1dc07d1e9fafef8456dfb8016e1926; exit=0; EXPECT=matched; output-sha256=f362b812b784a3a330b94da743077ea6daa8ee03d96719c744b9be9464d21ac5; output-bytes=33; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T3: TimescaleDB shows hypertables with chunks, compression, retention and continuous aggregates, hides its chunk tables, and edits a row whose time has microseconds
  CHECK: node scripts/verify-timeseries.mjs timescaledb
  EXPECT: /^timescaledb: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=87bbaf3ef02482050fed39d1a389d9c31ed00367d89f8879ff6d518212165158; exit=0; EXPECT=matched; output-sha256=a32e063755200f7e4c3924909bb804c1fcbd74c8e5c5b795b08d89eb3fb73335; output-bytes=34; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T4: InfluxDB 1.x, 2.x and 3.x connect with their own sign-in, list measurements, tags and fields, fill the data grid, run InfluxQL, Flux and SQL, and refuse writes when read-only
  CHECK: node scripts/verify-timeseries.mjs influxdb
  EXPECT: /^influxdb: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=3d93e95e0bf716ab241344589831b1d799af8f880d15d554e979371ae9be7d25; exit=0; EXPECT=matched; output-sha256=98062c5d4bb5a72a7dc9f1082a46041023e437201556a7037574476f17868f86; output-bytes=31; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T5: Prometheus and VictoriaMetrics connect, list metrics with their labels, fill the data grid with raw samples and run PromQL
  CHECK: node scripts/verify-timeseries.mjs prometheus
  EXPECT: /^prometheus: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ab4daeb983407190fbaca27b21aa0ae3487d73967b349acdef4c69b2fe68aa78; exit=0; EXPECT=matched; output-sha256=176be445dce9f141498ad0c2642dbd9cebf9c8089b8814a9d6a4f5f7cfb644a3; output-bytes=33; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T6: The time-series drivers, including OpenTSDB and Graphite, pass their tests against recorded and stand-in answers without any server
  CHECK: node --test test/timeseries.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=70ac3bc96f79cb479749265ccef2f840bc640ada144b5cae46f577dc1e0a878f; exit=0; EXPECT=matched; output-sha256=3f4b35cb06d869f7db86d21f59a9d9201e43555e2f18b47f0b3b1c2e4a11a67c; output-bytes=1274; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T7: The connection picker has a Time series group, the form asks each engine for what it really needs, and the live table view shows a table's time column, partitioning and retention
  CHECK: npx vitest run test/ui/TimeSeriesUi.test.jsx
  EXPECT: /Tests\s+\d+ passed \(\d+\)/
  EVIDENCE: automatic-evidence=v1; definition-sha256=b0c16f633eaf82ad94ae929ec70aeed93ac221381c808daf55917c80213fe5f4; exit=0; EXPECT=matched; output-sha256=80786e6a4b5add63dfedd2a5cfcab035eea226c236edeefab0dc0af1830f18b8; output-bytes=244; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] T8: Graphite and OpenTSDB, which run only on Linux, connect, list their metrics and tags, page the grid, run functions and aggregations and refuse edits, on real servers in GitHub’s runner
  CHECK: node scripts/verify-ci-live.mjs timeseries
  EXPECT: CI LIVE OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=ceb39cade872a003dbcce471c0f947e17a14ab93f704e037c1dd84624d042784; exit=0; EXPECT=matched; output-sha256=9bc3eba7319466b1e00e5f6f6c0babd306b2ee5c8625798d9d38a88f9c948bf6; output-bytes=388; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Other engines, on real servers

Like T1-T5 these need their servers: verify-nosql.mjs takes addresses from PLC_NOSQL_*,
verify-mysql.mjs the server folders from MYSQL_BIN_DIR and MARIADB_BIN_DIR, and
verify-mssql.mjs makes and removes its own LocalDB instance.

- [x] E1: MySQL and MariaDB: exact values in every time zone, manual transactions, routines, streamed exports and dumps that restore as their own client reads them
  CHECK: node scripts/verify-mysql.mjs
  EXPECT: MYSQL OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=0d99a8cf6d9154b6e5b87f93b4d0bad2544f49bfb580f864149deae7d6d33cb5; exit=0; EXPECT=matched; output-sha256=fdce14c33923aeab11c527738c3b53b9247b7d9b5b05f255c8513312e1b603c6; output-bytes=14180; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E2: SQL Server: exact numbers and dates, scripts with GO, manual transactions, identity columns, imports that update or skip, roles, plans, pooled connections and a round trip with PostgreSQL
  CHECK: node scripts/verify-mssql.mjs
  EXPECT: MSSQL OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=febf1efb6e83745d380b97b17f356566cecb4e1dce3b864225266d5ed2efc0e1; exit=0; EXPECT=matched; output-sha256=53591e473641eb1cc67690dd1a930d5da4e6c15675ea67b6a391cb0f965fd639; output-bytes=3132; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E3: MongoDB through the app on a real server
  CHECK: node scripts/verify-nosql.mjs mongodb
  EXPECT: /^mongodb: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=d1d66388ff720127df166416099bea05b24d7651bc25cc326d0b90990acc8b12; exit=0; EXPECT=matched; output-sha256=0009912497125dcada2afb2e907f558acb39a6b8bd6c44861e9b7dfa872e9281; output-bytes=30; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E4: Redis 5 and 8, with and without TLS, through the app on real servers
  CHECK: node scripts/verify-nosql.mjs redis
  EXPECT: /^redis: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=2a23a5648541ace05a01176f633f882f9cab45adbe32bc71d8c6fdcee9e0ec39; exit=0; EXPECT=matched; output-sha256=45065e6b1d9de4692e33210ee6b02bcdf0683a138047d6d86b0d487a8cbf2df0; output-bytes=282; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E5: Elasticsearch and OpenSearch through the app on real servers
  CHECK: node scripts/verify-nosql.mjs elastic && node scripts/verify-nosql.mjs opensearch
  EXPECT: /^elastic: all \d+ checks passed$[\s\S]*^opensearch: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=13b889fab71f17e5344d3a0418c69c7b37b928d3922eaf8ddba01ec25d2cd2ff; exit=0; EXPECT=matched; output-sha256=03e4b19adb811a3f7b20fac5fb646fcb25788cba66fc88759d95463fe2afb58e; output-bytes=317; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E6: Cassandra through the app on a real server
  CHECK: node scripts/verify-nosql.mjs cassandra
  EXPECT: /^cassandra: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ce4ba659da414bbd466522f85943a9051397df2857e88933136ba65561581a61; exit=0; EXPECT=matched; output-sha256=edbc34006eaf88ff2f37512ae0e237f51acbf241f8fcc0ee2d621a9a248ba682; output-bytes=32; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E7: Neo4j through the app on a real server
  CHECK: node scripts/verify-nosql.mjs neo4j
  EXPECT: /^neo4j: all \d+ checks passed$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=22fada448a1b39653655947a112549cc0679b2d10dfa116c5e2c4ca425399f6c; exit=0; EXPECT=matched; output-sha256=3d738594eb8aca122f3cfd5629910c88bd85df6624d7d13bb43d791838bbc3db; output-bytes=28; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E8: Snowflake, BigQuery and Databricks connect, run, list and read the schema against local stand-ins; never tried with a real account
  CHECK: node --test test/warehouses.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=f5a7b29bf632f970f08669e54a9762a26c7600b2a74ca90a9ea5e5779a7d683c; exit=0; EXPECT=matched; output-sha256=2e31c73b92485cb80b27fe27d34ff4ffb6e4889a89e42873820d5d32f7fc8bb1; output-bytes=1314; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] E9: Discovery finds servers announced over real multicast by a responder that shares no code with it
  CHECK: node scripts/verify-discovery.mjs
  EXPECT: DISCOVERY OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=7c9a0b56eb96f6e47caba232829a6d83492ed00c4ec9d70c3fb362b8d57a42db; exit=0; EXPECT=matched; output-sha256=78c65e63ea1bd550dc7a8017936d09e5caa74564afdf8d693f43365ddf6c275d; output-bytes=763; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## The app’s own live checks

Each starts its own throwaway server and fails if that does not start.

- [x] L1: PostgreSQL data movement on a real server: exports, imports, copies between databases, dumps that restore, and generated rows
  CHECK: node scripts/verify-export.mjs && node scripts/verify-import.mjs && node scripts/verify-transfer.mjs && node scripts/verify-restore.mjs && node scripts/verify-seed.mjs && echo L1 LIVE OK
  EXPECT: /^L1 LIVE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=175093e1c0f6569a6e4f596ba8fad98fe88d3138a648e4e943ff3a9c0c9e06eb; exit=0; EXPECT=matched; output-sha256=7893cc8676692a92ab933c98f5c1d1d4039df9cc46dd15b33333302ef98f50cb; output-bytes=16899; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L2: PostgreSQL administration on a real server: roles, other objects, dependencies, locks, sessions, plans and bound values
  CHECK: node scripts/verify-roles.mjs && node scripts/verify-objects.mjs && node scripts/verify-deps.mjs && node scripts/verify-locks.mjs && node scripts/verify-session.mjs && node scripts/verify-explain.mjs && node scripts/verify-params.mjs && echo L2 LIVE OK
  EXPECT: /^L2 LIVE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=b3b21d4c9ba8fff76d4ade4f28a502462d982d30de13a02a46f777c74800e90e; exit=0; EXPECT=matched; output-sha256=e46b2f627877b1b14ea796d7cb32868d42143b9e011b8bc49c1d8244d6de019b; output-bytes=25591; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L3: PostgreSQL connections on a real server: introspection, the read-only refusal, loading a large schema in parts, and what each encryption mode guarantees
  CHECK: node scripts/verify-postgres-live.mjs && node scripts/verify-readonly.mjs && node scripts/verify-lazy.mjs && node scripts/verify-ssl.mjs && echo L3 LIVE OK
  EXPECT: /^L3 LIVE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=486db78eb6f31f96adf2339a53ec0e8ef0b3874693c1870f11780232fe08a49e; exit=0; EXPECT=matched; output-sha256=091729fd1880c6dec15bd6dac45fba3290d26e45a96afc11b6be1c513808301d; output-bytes=17917; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L4: MongoDB and Redis tools, the JDBC driver manager, moving settings between computers, and the script debugger
  CHECK: node scripts/verify-mongo-live.mjs && node scripts/verify-mongo-depth.mjs && node scripts/verify-redis-depth.mjs && node scripts/verify-driver-manager.mjs && node scripts/verify-portability.mjs && node scripts/verify-debugger.mjs && echo L4 LIVE OK
  EXPECT: /^L4 LIVE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=70e2bbf01d2ef3a0f2a29554fa0c77838fe16f3f9f56771e752eb1e6495baa96; exit=0; EXPECT=matched; output-sha256=64f1e7a44ffcaa4dc01270e3a73ce90d92f4ec4af2aa2be9ce6a3959905b247a; output-bytes=7110; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L5: Every tool is reachable from the interface of the running app and does its work there
  CHECK: node scripts/verify-ui-wiring.mjs && echo L5 LIVE OK
  EXPECT: /^L5 LIVE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ffd022540c7a1adc3026376f1751f61c1d9dbd6b2bad5964911b8e826c8fb915; exit=0; EXPECT=matched; output-sha256=6640a8bd18b55e8485cc46ccdf72f19c92024ffec351aabf6ad1eec20eb0de37; output-bytes=5615; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L6: The Databases tab opened from another PC’s address: it opens on the right schema, loads others in place, keeps its place between tabs, does not flicker, and SQL and copying work
  CHECK: node scripts/verify-databases-tab.mjs
  EXPECT: /^DATABASES TAB OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=adcd53dc142f57a1594a39c7207c2a8da6760316b1025b29657654180bf4320d; exit=0; EXPECT=matched; output-sha256=356abaea135aa44a2ec72500e09981bef8126a711535e6d093a65e3ad72aacd2; output-bytes=533; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Query translation

L7 and L8 take the MySQL folder from MYSQL_BIN_DIR and use the LocalDB of SQL
Server; without either the EXPECT does not match. "OK" means no translation gave
other rows without a warning; a translation that says it needs a look may fail.
All of these queries were seen while the rules were written, or fixed for since.
What counts is how queries went the first time, written by an AI agent that had
not seen the translator:

| first run of | right | wrong, with a warning | wrong or an error, without one |
|---|---|---|---|
| 246 translations (2026-12-28) | 138 (56%) | 49 | 59 |
| 226 others (2026-12-29) | 177 (78%) | 23 | 26 |
| 226 more, after fixes for those | 186 (82%) | 25 | 15 |

Expect something like the last row for new queries, not the score these gates
print. Oracle and the warehouses never ran.

- [x] L7: Between PostgreSQL, MySQL, SQL Server, SQLite and DuckDB, no known query translates to one that silently returns other rows
  CHECK: npx cross-env SET=main,held,blind QUIET=1 node scripts/verify-translate.mjs
  EXPECT: /mssql>mysql[\s\S]*^TRANSLATE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e1ef167baea9bebb269bbc9e32d4c99e0249042a37e12838ebb1f9b9179e6f3b; exit=0; EXPECT=matched; output-sha256=3a5242795a246921d6f0caf48bdef3eb386a286a1ffa506e3e04d381cd939311; output-bytes=1317; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L8: The same without knowing the types of the columns
  CHECK: npx cross-env COLUMNS=0 SET=main,held,blind QUIET=1 node scripts/verify-translate.mjs
  EXPECT: /mssql>mysql[\s\S]*^TRANSLATE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=a612101d6ca5866f6ed62ad3a34f7d221bc7cab57c8b9c237ac8888e78e91ca2; exit=0; EXPECT=matched; output-sha256=8dab71ebe159f076687a5c43a1de3900e1b3a05e177fed3804094de84c074284; output-bytes=1390; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L9: PostgreSQL to each warehouse dialect and back gives the same rows or a warning (the warehouses themselves never ran)
  CHECK: npx cross-env SET=warehouse QUIET=1 node scripts/verify-translate.mjs
  EXPECT: /there and back: snowflake[\s\S]*^TRANSLATE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1fb297b01484e360d1c55a623761391c8d0fac017d5d05a3bf9e473b8788745d; exit=0; EXPECT=matched; output-sha256=aebcd4bda5ce647385cfb8c3627a0641d9237d4ce0db22804c6972ceedd615c7; output-bytes=425; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L10: Every catalogue engine has a dialect or a written form, and the route and the assistant prompt work for both kinds
  CHECK: node --test test/translateQuery.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7c634e98dcf9330623aa734d8c2b153e7c53a59127b1421e7b38e2df5e647b27; exit=0; EXPECT=matched; output-sha256=ffde81fe5db73f37b117a41db28822647d434df528cb97bdcdce25b7d6e8ce21; output-bytes=642; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L11: Some 540 queries of one idiom each, and the queries of both later exams, go the same way: no other rows without a warning
  CHECK: npx cross-env SET=probes,exam QUIET=1 node scripts/verify-translate.mjs
  EXPECT: /mssql>mysql[\s\S]*^TRANSLATE OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=6c08f2f4aff9cdb54ffd72244a68c864d93cbccb6504e1aeb1fd9ce45baba3d2; exit=0; EXPECT=matched; output-sha256=a7bf0f507cb7418e50e6d916855a5c33d4a202a23890c86a752b76381dcbe36c; output-bytes=1409; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

### Engines without SQL

The same data in both, and both queries have to give the same rows. A
translation may be refused by name; MIN keeps refusing from being a way to
pass. First run of queries by an agent that had not seen the translator:

| first run of | right | refused | wrong, with a warning or a hint | wrong without one |
|---|---|---|---|---|
| 60 PostgreSQL queries to MongoDB (2026-12-29) | 55 (92%) | 3 | 2 | 0 |
| 58 MongoDB queries to PostgreSQL (2026-12-29) | 55 (95%) | 2 | 1 | 0 |
| 45 PostgreSQL queries to Elasticsearch | 37 (82%) | 8 | 0 | 0 |
| 45 Elasticsearch queries to PostgreSQL | 42 (93%) | 1 | 1 | 1 |
| 40 PostgreSQL queries to Neo4j | 40 (100%) | 0 | 0 | 0 |
| 40 Cypher queries to PostgreSQL | 38 (95%) | 2 | 0 | 0 |
| 25 PostgreSQL queries to InfluxDB 1.8 | 15 (60%) | 5 | 5 | 0 |
| 40 InfluxQL queries to PostgreSQL | 38 (95%) | 1 | 0 | 1 |
| 25 PostgreSQL queries to Cassandra | 17 (68%) | 6 | 2 | 0 |
| 35 CQL queries to PostgreSQL | 34 (97%) | 1 | 0 | 0 |
| 25 PostgreSQL queries to Prometheus | 8 (32%) | 13 | 2 | 2 |
| 45 PromQL queries to PostgreSQL | 36 (80%) | 7 | 2 | 0 |

"Right" counts those that also came with a warning. What was wrong without one
has been put right since; one of the two for Prometheus was only the comparison
rounding a last decimal. Redis, Graphite and OpenTSDB had no such exam. Without
the column types it is worse: 41 of the 60 queries to MongoDB, and 50 to 52 of
the 58 from it, were right without a warning, and 2 or 3 of the 58 wrong without
one. InfluxDB 3 is the exception to the rule, as it reads some InfluxQL in another
way. With the PostgreSQL queries: from it, 131 of 154 give the same rows, 11 are
refused and 12 give other rows with a hint that names the difference (LIMIT is
counted for each field, `elapsed()` starts with a 0, `SHOW TAG VALUES` covers one
day, ties of `first()`); 10 of the differences counted before were the check's
own, which sent those queries to InfluxDB 3 as SQL. Into it: InfluxDB 3 takes
SQL, so for a connection to it the translator writes SQL, and on InfluxDB 3.9.0
154 of the 168 PostgreSQL queries give the same rows (98 when InfluxQL was
written for it). The three kinds of result seen to differ with no sign of it
(`to_char` with PostgreSQL patterns, a time cast to a date and compared, `FILTER`
on a NULL condition with `GROUP BY`) now carry a warning, and some functions
(`variance`, `mode`, `percentile_disc` among them) fail with InfluxDB's own error.

Between two engines without SQL, and with fewer columns known (L23), the first
runs found nine mistakes of the translator without a warning, all put right
since. Queries nobody had seen were not tried there, so expect the two steps,
into SQL and out of it, to add up their errors. And not every pair is of use. Redis into
InfluxDB or one of the three metric databases is refused: keys on one side,
points by time on the other. No translation with the right rows was seen from
Prometheus, Graphite or OpenTSDB to Cassandra or Redis, from Graphite or OpenTSDB
to Elasticsearch, Neo4j or InfluxDB, or from Graphite to OpenTSDB: nearly all of
it was refused, or came with a warning. Those pairs are now refused with the
reason; L23 has not been run again since. These counts come by way of SQL over
tables with several columns, which the second step cannot find again from the
names of metrics, so they may say more of the check than of the translator. That
was so for Prometheus to InfluxDB: PromQL's own queries, run in Prometheus and
translated in InfluxDB 1.8 holding the same series as remote write stores them
(a measurement for each metric), give the same rows for 75 of 144, 67 are refused
and 2 give other rows with a warning (`TO=influxdb WAY=from COLUMNS=app` with
`verify-translate-other.mjs prometheus`).

- [x] L12: PostgreSQL, MySQL, SQL Server, SQLite and DuckDB queries give the same rows in MongoDB, are refused by name, or carry a warning
  CHECK: npx cross-env WAY=to MIN=780 QUIET=1 node scripts/verify-translate-other.mjs mongodb
  EXPECT: /mssql to mongodb[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ae9d1e642a7bba317326c7f96c5c48e7b2ed1d8e73ac6ee6ed826e3b7f020629; exit=0; EXPECT=matched; output-sha256=30688bd16cb66f11a73afde0411be52a5ac9823cb57a5685f4e7ad81d229f1a4; output-bytes=1302; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L13: MongoDB queries give the same rows in those five databases, are refused by name, or carry a warning
  CHECK: npx cross-env WAY=from MIN=740 QUIET=1 node scripts/verify-translate-other.mjs mongodb
  EXPECT: /mongodb to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=4f5be08583c1c38901bcdad853b28aa032aa81ae0f0bd4f46d9cc4095ef845d4; exit=0; EXPECT=matched; output-sha256=c11d18f6274ae1ce40011cc38fa8621176a3f88f2ed5cd34827579e0864b9f98; output-bytes=1081; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

Like T1-T5, L14 to L20 need their servers: PLC_NOSQL_* and PLC_TS_INFLUX1 are
addresses, PROMETHEUS_BIN_DIR and VICTORIA_BIN programs that are started for it.

- [x] L14: SQL to Elasticsearch and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=1650 QUIET=1 node scripts/verify-translate-other.mjs elasticsearch
  EXPECT: /mssql to elasticsearch[\s\S]*elasticsearch to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=6e77646a5dccf23a9640f22d95ff39704b0bd75ac853c64806448d718ed0cd84; exit=0; EXPECT=matched; output-sha256=a3107661a22a76bdf913e6ec2940b6d44ace501777a5a0d4831c95cd75447948; output-bytes=2372; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L15: SQL to Neo4j and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=1430 QUIET=1 node scripts/verify-translate-other.mjs neo4j
  EXPECT: /mssql to neo4j[\s\S]*neo4j to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=3f8c80ab4fc75ee4ba184b133e68fc2d386e2a079ddea4aaaf12153d7c00bc33; exit=0; EXPECT=matched; output-sha256=ba1c10d67387f6effd915ce30679b6c822a59e15b0ceda4d6bba6a43362595b4; output-bytes=2288; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L16: SQL to InfluxDB (InfluxQL, on InfluxDB 1.8) and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=820 QUIET=1 node scripts/verify-translate-other.mjs influxdb
  EXPECT: /postgresql to influxdb[\s\S]*influxdb to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=92c431493640049af52d011920ebfdbb9abe01198ef49d2160036b3a346877ae; exit=0; EXPECT=matched; output-sha256=16ec13666a790ba79e29650ce4d18801493734fd9b86c990028d34608c4ce655; output-bytes=2154; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L17: SQL to Cassandra and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=535 QUIET=1 node scripts/verify-translate-other.mjs cassandra
  EXPECT: /postgresql to cassandra[\s\S]*cassandra to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=15066d6b84241cf91259ed65e9ca43cfcea337e4f1a6f564b18c67a6b0142d0f; exit=0; EXPECT=matched; output-sha256=be603b61ac1dfd7caf7ba4415d331bdf801a5369599431d52d55003112ec04b4; output-bytes=2158; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L18: SQL to Prometheus and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=585 QUIET=1 node scripts/verify-translate-other.mjs prometheus
  EXPECT: /postgresql to prometheus[\s\S]*prometheus to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8e2db94641438cd13b38367cd0e64e6621f7375c2323faf6dbe96dd5c6b4c626; exit=0; EXPECT=matched; output-sha256=c825440f5698a87226fc354158eecebe49e6b7c6b8d32d35eb3814154d2a12ec; output-bytes=1326; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L19: SQL to VictoriaMetrics and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=560 QUIET=1 node scripts/verify-translate-other.mjs victoriametrics
  EXPECT: /postgresql to victoriametrics[\s\S]*victoriametrics to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ba7c10f61957621cc889ec4fe6c8cc98fc1c379bc7461a2037323d8b6078157f; exit=0; EXPECT=matched; output-sha256=96e05e0fb2dd64b3b0f7c8629fe933332d0fe38eaa0178727921669dde31cb75; output-bytes=1356; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L20: SQL to Redis and back gives the same rows, is refused by name, or carries a warning
  CHECK: npx cross-env MIN=180 QUIET=1 node scripts/verify-translate-other.mjs redis
  EXPECT: /postgresql to redis[\s\S]*redis to mssql[\s\S]*^OTHER OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=11feb388a64acf62859bc48a542dd14e5d58ae1c2d799a4759528e06a494fedd; exit=0; EXPECT=matched; output-sha256=a4f8ddb9110436e0046040858e6338f13fff331b0224c765463656ca41fb9c0c; output-bytes=1275; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L22: SQL to Graphite and OpenTSDB and back gives the same rows or is refused by name, on both servers in GitHub's Linux runner
  CHECK: node scripts/verify-ci-live.mjs translate
  EXPECT: CI LIVE OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=34de39631af0672074357958acd659ac1860c905ffac5d75150ca8942041ff0e; exit=0; EXPECT=matched; output-sha256=feec3ec4b4387a6a16af1a4ab02d932f2b18a902c2b1b53c2d3cef07fb70de02; output-bytes=9739; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L23: Between any two of MongoDB, Elasticsearch, Neo4j, InfluxDB, Cassandra, Redis and Prometheus, and with no column known or those the app finds, no known query gives other rows without a warning
  CHECK: npx cross-env MIN=6000 node scripts/verify-translate-pairs.mjs
  EXPECT: /5[6-9] pairs[\s\S]*^PAIRS OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e8fd91598f317543004819e74066fbca76ed6a93e03adcb2b2212148184e931e; exit=0; EXPECT=matched; output-sha256=22662994f3ac3d3354baf5c757cad7498324fb7e7f858858fd922dee6a7ac8c1; output-bytes=14937; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] L21: A text of 90,000 characters, or nested 30,000 deep, is translated or refused in seconds, whatever language it is in
  CHECK: node --test test/translateLong.test.mjs
  EXPECT: /^\W*pass 1\s[\s\S]*^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=6fc52e1116e951d8efcbff299d778117f40f4c1f6c07a947ba728e7ea7bfb45b; exit=0; EXPECT=matched; output-sha256=a8042dd6c885c4a05f9337ab8dd824a29dfbfbfd2ca582aecc7345b530d4609f; output-bytes=213; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Only on a Mac

- [x] Z3: AppleScript started from a form's script on macOS, run on a Mac in GitHub’s runner
  CHECK: node scripts/verify-ci-live.mjs applescript
  EXPECT: CI LIVE OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=ecad02a56805ad60ca36b4543699c5a00b4ee8a44e9ee9c74d6267045e8526f3; exit=0; EXPECT=matched; output-sha256=e4357d1aec804b2bd2dece71ff8e44ac7ecce155dbe93d5d99c77b4eb65a4356; output-bytes=545; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Cannot be built here

- [ ] Z1: ValentinaDB and Valentina Server administration — register databases and projects, manage the licence, server state, backups, INI file, diagnose/clone/compact/defragment, print via a Valentina-attached printer, and the SQLite-to-ValentinaDB converter
  EVIDENCE: pending

- [ ] Z2: ValentinaDB-specific data types and editors — KeyValue fields, ObjectPtr links and their broken-link warnings
  EVIDENCE: pending

ABANDON: Z1 ValentinaDB and Valentina Server are a proprietary product with no public wire protocol, driver or specification. Nothing in this tool can speak to them. Handoff: the owner would have to license Valentina Server and its SDK; the underlying DuckDB and SQLite that Valentina Server fronts are already supported directly.
ABANDON: Z2 These types exist only inside ValentinaDB, which this tool cannot connect to (see Z1). Handoff: none available; the equivalent needs for JSON, arrays and foreign keys are covered by the existing cell viewer and virtual foreign keys.

<!--
Working notes, not parsed.

Mode: solo. One ledger, worked in passes, because the deliverables share files
(SqlEditor, DataModal) and concurrent leaves would collide on them.

B11 and B12 are the Valentina report/forms designer. They are a product in their
own right — roughly 80 rows of the owner's list — and are the largest remaining
items by a wide margin. They are gates, not abandonments: the owner has asked for
them and they are buildable.

B9 deliberately narrows Valentina's scripting feature. Valentina's QProcess can
execute bash, PowerShell, AppleScript and arbitrary command lines from a saved
project. Building that would turn a saved project file into remote code
execution. The gate is the editor and templates without that surface; if the
owner wants the shell-out too, that is a separate, explicit decision.

X1-X4 waited on the owner until 2026-12-27, when the owner asked for all of them.
The X1 translations were written by Claude and no native speaker has read them.

2026-10-05 — B11/B39-B42 closed against their titles by mutation, not by name.
Each title word was broken in a scratch copy of src/ and the gate's CHECK run
there; a CHECK that stayed green meant that word was unproven. 71 mutations:
B39 13/13 and B40 11/11 caught. What survived, and where it went:
  - B11: the renderer ignoring a control's x or y (left:0 / top:0), and drawing
    only the first detail part, pass test/reportModel, test/reportRender AND
    test/ui/ReportDesigner. Split to B43. The model's position is proven (the
    round trip keeps x: 1.5); the printed position is not.
  - B41: removing ipcMain 'printers:list' or preload getPrinters breaks no test
    (the UI test stubs window.electronAPI). And ReportModal prints through the
    system dialog, which can change the printer unseen, so the logged name is
    the one picked in the app, not proven to be the one used. Split to B44.
  - B42: zeroing the per-part timer (t.ms) and printing a fixed "0.00 ms" in
    RenderProfile both pass: the tests only assert ms >= 0. Draw counts and
    splits are proven. Split to B45.
B46-B48 are vendor rows the coverage script had routed to B11/B40 although
neither title claims them: Valentina's "Objects Support JavaScript" (per-object
scripts/expressions), "Report from JSON" (JSON data as the source) and the
column half of "Horizontal and Vertical Options for Column and Label Editing"
(multi-column reports with column header/footer; the label half — across/down
order and gaps — is built and proven under B11).
-->
