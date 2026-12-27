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
  EVIDENCE: automatic-evidence=v1; definition-sha256=fb0cb9c76ca7710349606e323a7c3bd053063aa49bb4a5c4cfbeaa960a66fc83; exit=0; EXPECT=matched; output-sha256=7ed22aab3745b8aa3fd8e992886fdc63743e0ab681efcbc3a0b9f4bd4d8279ef; output-bytes=1097; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] D2: the connection picker and the server dispatcher cannot disagree about any engine
  CHECK: node --test test/engineCatalog.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=fbe8e878d7d070eca9d30bd88c97f188be63eddb3e2cf8424dfba6f92a3588d1; exit=0; EXPECT=matched; output-sha256=638f78cf46851ac2ef87be5a93a0a0f5cfe1336ef861f1e7486e3e898f7629de; output-bytes=1064; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] D3: every engine advertised as a one-click JDBC download has a jar that is actually reachable on Maven Central
  CHECK: node scripts/verify-drivers.mjs
  EXPECT: VERIFY DRIVERS OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=84ef9c730b21a64d92f0a687a50bd81a07ca69d565349508e84d5535d1dbe413; exit=0; EXPECT=matched; output-sha256=56c6c90790f53331028f152abd00e066c97ff022134e6e87aca7bbb5cdd053eb; output-bytes=586; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] D4: every engine the picker offers is reachable in a group, with a chip, and declares its support tier
  CHECK: node --test test/engineCoverage.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=4a11cd2102cab67bd6d49a309eb3a1d556d15e7b1b741dac3a4b1e2fcf03ac33; exit=0; EXPECT=matched; output-sha256=b70ccaa361bc268c15a892c500e854b61cfd8055a97a1e7d94674c4b1dc2126e; output-bytes=422; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

## Already present — regression guards

These are features from the vendor lists that this tool already implements. The
check names the implementation, because auditing by the vendor's wording was
wrong six times out of twenty-five.

- [x] P1: Database CI — schema snapshot, source-control history, schema diff
  CHECK: node scripts/verify-feature-presence.mjs --section "Database CI"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3066d4edef6a0ec3877c0e6664c56b443380ac13e66ae3c6c5e47130edc1d2e5; exit=0; EXPECT=matched; output-sha256=d46327ab2f25f1dfcb7add33e71e80f5ca39fe6a30547482a781601b73f27eec; output-bytes=62; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P2: dump and load, including full-table paging with no silent truncation
  CHECK: node scripts/verify-feature-presence.mjs --section "Dump and load"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=7b6331836186b52e9014d374d95c1bdc5093d69c7af6780ca154d913e7e3d4ec; exit=0; EXPECT=matched; output-sha256=a3b543cb37a8968603bd5a96ec51b27d9c9bb4c3843fa53fd5f320499a2c236e; output-bytes=64; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P3: SQL search across the database, and query-history search
  CHECK: node scripts/verify-feature-presence.mjs --section "SQL search"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=57bb227b467f0fffdcd1eef5b3e79470a64b5c4c02b92e07505af844af87e75c; exit=0; EXPECT=matched; output-sha256=90fe59bc61eabde8e9bc5adb3654272155c40c8a17401e5341c61bd2258b15e9; output-bytes=61; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P4: utility — CLI, CLI reports, data transfer with chunked batches and honest cap disclosure, import wizard with saved mappings, SQLite diagnose and compact, SSH/SSL, generated documentation
  CHECK: node scripts/verify-feature-presence.mjs --section "Utility"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=8bc78c53c45270a8341bbc7b6620849e2f1bf4377a97e58bdf6b0fabb134618b; exit=0; EXPECT=matched; output-sha256=b388ad5a0dd248f8b6dda9109fd428257117d2084c51ccae884c70a50d0611a0; output-bytes=59; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P5: productivity — bookmarks, connection import/export, tour, shortcuts, remappable keymap, snippets, workspaces, dark theme, command palette
  CHECK: node scripts/verify-feature-presence.mjs --section "Productivity"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=514a89927e9b28aecd404243ed1fa7d15c83e5c8bb1e2d6284143aa50b8b46a3; exit=0; EXPECT=matched; output-sha256=2f8e0527863df913b78b08cbad3a847f384314313ad4d268d2a6e7b72172847d; output-bytes=64; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P6: server administration — users, roles, sessions, server info, health, MongoDB admin, production guard
  CHECK: node scripts/verify-feature-presence.mjs --section "Server administration"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3c967f08a3364a4bb8d9824690f79b1f6b1e31597bff9f973cd3805cf730eabe; exit=0; EXPECT=matched; output-sha256=73f0b354f9be3a025031545056f0f6852828d9e3cd322b1e3756425d45250de7; output-bytes=72; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P7: SQL editor — autocomplete, multiple cursors, cancel, format, function browser, parameters, inspections, unsafe-command gating, EXPLAIN, charts, per-statement results, snippets, themes
  CHECK: node scripts/verify-feature-presence.mjs --section "SQL editor"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=9d3988fe8f9061b9c02bf5b982513b8093a9e4594b993c9345f10f302d2cc1e0; exit=0; EXPECT=matched; output-sha256=3aed60fcf00b65bf59ef377c135b975ff77f2f7a966a513dcceb8cb21e1a9839; output-bytes=62; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P8: data editor — editing, transaction mode, saved filters and layouts, number formatting, Excel paste, cell viewer, mock data, FK navigation, five export formats, entry form
  CHECK: node scripts/verify-feature-presence.mjs --section "Data editor"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=4de40b26cb4fc7e434509f2b5c5d562d95c4440c4c6c82041726fb2eb8e69ad2; exit=0; EXPECT=matched; output-sha256=9e5330283c5434be9c1898c41e19b6022923f5405b1f0512597fd94de0041399; output-bytes=63; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P9: schema editor and diagramming — tree, live ERD, reverse and forward engineering, zoom, virtual FKs, object editor, property inspector
  CHECK: node scripts/verify-feature-presence.mjs --section "Schema and diagramming"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=9a97b4ebfba3a858673fb4dc048f5876090dbbe70a8f984ee9749c6f13d5df1d; exit=0; EXPECT=matched; output-sha256=479a140cd34523bf1fbb1b15e7b3434dc556a6433a9ea95fa4460030597a4962; output-bytes=73; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P10: visual query builder generating SELECT, INSERT, UPDATE and DELETE
  CHECK: node scripts/verify-feature-presence.mjs --section "Query builder"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3b516842b68de51e051a1c9db89bda62e568b7291263b9a2a2d31a60a658913a; exit=0; EXPECT=matched; output-sha256=5b6493e8d19c0e8d30ab047c38585546722fd0e8648c0fc5a7073c403e92a6dd; output-bytes=64; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P11: report viewer — HTML, print/PDF, grouping and aggregates, barcodes
  CHECK: node scripts/verify-feature-presence.mjs --section "Reports"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=ee4ba1a8ac956a459ea37c7c1a28ad4a63c2bf21712d3d90cf6179cf579e7c34; exit=0; EXPECT=matched; output-sha256=eda8774f1d745a61dba67354295a9c6b48583bf242baede1e8b4b1466e5516c9; output-bytes=58; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P12: export formats reachable from the live-database lane, including the non-relational engines and diagram export
  CHECK: node scripts/verify-feature-presence.mjs --section "Export formats"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=fe3a00441cf33ddf1e11afcae9866729e1789868bcda7ed07c65d5879fac2901; exit=0; EXPECT=matched; output-sha256=1e148aa104341ed8d52e59a9e05916657ec22df6bfeafe488501679a448a79a9; output-bytes=65; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P13: safety — read-only write gate, read-only PRAGMA allow-list, in-app prompt that works in Electron
  CHECK: node scripts/verify-feature-presence.mjs --section "Safety"
  EXPECT: feature presence verified
  EVIDENCE: automatic-evidence=v1; definition-sha256=3c0949af24de3fda29088883843c006e87770e1427af07f8d54a71f82468f5c6; exit=0; EXPECT=matched; output-sha256=c3a0167673c14e9b1c173ccbb544a88fa86fcb0c180412b3de7812f2cf5e342b; output-bytes=57; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] P14: the whole suite stays green — lint, node tests, component tests, production build
  CHECK: node scripts/verify-build-gate.mjs
  EXPECT: BUILD GATE OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=67065d6b14dc944709527b7b54fe64e1ab5856c50f4a274227bb20c7489f9a75; exit=0; EXPECT=matched; output-sha256=155957588a629b5995a8f7209b877981f71b598e92754e6439724c53d4bf77e6; output-bytes=413; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] F1: every row of the owner's vendor feature list is accounted for — implemented with named evidence, or tracked as a gate, a decision, an abandonment or a reasoned exclusion
  CHECK: node scripts/verify-feature-coverage.mjs
  EXPECT: feature coverage verification passed
  EVIDENCE: automatic-evidence=v1; definition-sha256=cc29d2ec76b072286900f3f4cecd0642715c9c9258ac1d6707353c5e1fd2c65c; exit=0; EXPECT=matched; output-sha256=b617814273834c5fcc5e1521e11f3fad69badb9a55869a012eed9b904bc31409; output-bytes=222; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

## To build

- [x] B1: Valentina "Error Look Up" — explain a vendor error code in plain words, for SQL Server and the other engines we drive
  CHECK: node --test test/errorLookup.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7db7ef6a77b318725aac9d24b6644b798982859aff90ac5442cd24e0cbf30452; exit=0; EXPECT=matched; output-sha256=2d5eb21f15b433a08cf96999e86910f890e851b6ca8da12c60dd741c0023ede6; output-bytes=2335; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B2: Valentina "Errors Console Panel" — one accumulating list of every statement error in the session, separate from per-statement results
  CHECK: node --test test/errorLog.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=6e4ec5b13e3f36ad233e7494fc43ffb85ac6bbc61c1a324fc98fac9a5ab6b692; exit=0; EXPECT=matched; output-sha256=114afb217c10ddf6d400f280cf0b74b6660de47071fe2e8201f04007127e8333; output-bytes=1620; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B3: database-specific cell editors — SQL Server RowVersion, DateTimeOffset, SmallDateTime, UniqueIdentifier, VarBinary, Image; PostgreSQL arrays, Enum and Geometry
  CHECK: node --test test/cellTypes.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=866fd96e4b8bc85cd0234c6d54538d58d155a7f6475aa62af8545a2151992b7f; exit=0; EXPECT=matched; output-sha256=45007936b106ee5a33d6053d48c10b98b133f7aec32e873873078e4eaeccfad5; output-bytes=1750; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B4: MySQL Workbench `.mwb` diagram import
  CHECK: node --test test/fromMwb.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8c45854b7a7171ebcea61dbab8ebf6fa6a7c0e93011c36d5bf6e883efd1a4289; exit=0; EXPECT=matched; output-sha256=2aa7e45e59c565eed23e22de5b00af01de57a4348d2a78e8d2f673449a42fdca; output-bytes=1158; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B5: virtual links reach the query editor, data editor and autocompletion, not only the ERD
  CHECK: node --test test/virtualLinks.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=566bf64e3c67b5c0c39f4545eedb5da86fa82f9256b1ae565c70715f5c0cdddf; exit=0; EXPECT=matched; output-sha256=fcc5e0c49b8360f972ce5fed87c3483f17181ac9e2fd4c8429217b2e3a38d574; output-bytes=1062; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B6: data transfer reads in pages, so a table larger than the current read cap can actually be moved rather than copied partially with a warning
  CHECK: node --test test/bulkScope.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8869ea550e9cb1a750221a3f8312e30ee5af80fe63b9eaaccfd6414483fcf0fa; exit=0; EXPECT=matched; output-sha256=7f73d4b49abe9aff9fcdbe89324564a8bdf9b93d931a3185dea33a8cba2cd753; output-bytes=1736; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B7: keyboard shortcut SETS with conflict warnings (Valentina "Keyboard Shortcuts Sets / Warnings")
  CHECK: node --test test/keymapSets.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=cb663569548349a06bc1282f62973e396be860ef9fa9f150f2d9b95df85db1aa; exit=0; EXPECT=matched; output-sha256=ea91211505a5d032973ea42e9b4e460b4a27604809302cd9ddb645541caddad5; output-bytes=976; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B8: SQL editor — "execute only the selected SQL", find/replace within a selection, and move line/statement commands
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=7eacbfea5eb252c07a548db9a9c8221d1fc261f5fdf81744c07784e8719753c0; output-bytes=3360; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B9: Valentina Script Editor — a JavaScript editor with autocomplete and code templates, WITHOUT the QProcess shell-out surface
  CHECK: node --test test/scriptRuntime.test.mjs test/scriptTemplates.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=c23f9fad9625f4cefb766d825ef5950c462adbe33b5cdf831dc60ef7cf1d71e2; exit=0; EXPECT=matched; output-sha256=c2079e5f105a432f837468ef517d9089d7072d8a9ef0498386d579cdb25769e8; output-bytes=2893; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B10: Project Manager — named projects holding datasources, saved reports, scripts and resources
  CHECK: node --test test/projects.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=899ce7e64e71cfb329019ef37c890274494371c431e38a57efb620f9dfe39a0f; exit=0; EXPECT=matched; output-sha256=b34480bd60a9be0f632f334f0c0b180e7d987fec141c28abf144910a5bbd5ac9; output-bytes=1116; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B11: report model and renderer — parts (header, detail, footer, last-page footer, multi-part through sections), controls with size, rotation, foreground/background, text and border opacity, justified text and fill-in, conditional styles (=, <, >), parameters, watermark, double-sided labels, and lossless JSON save/load of all of it including each control's position (the position as printed, and a second detail part, are B43)
  CHECK: node --test test/reportModel.test.mjs test/reportRender.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e97ef3c1eede563ab44d4ab745561ad2032abc097a5b100917b0a867c6a8f07d; exit=0; EXPECT=matched; output-sha256=a1392368b29b97103e7505a25189dafc36740d981411949a28ed916e4706c0f0; output-bytes=3454; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B43: the rendered report puts every control at its own x/y position, and draws every detail part of a multi-part report, not only the first
  CHECK: node --test --test-name-pattern=B43 test/reportLayout.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=5c94755d6ba8c061965a6d31513565bb336a4e0ce17d8248903cb328716cd69a; exit=0; EXPECT=matched; output-sha256=1524358caf6ad0d697511c81c3434770ddc3b2c02f631663a7f094f41e18cb15; output-bytes=280; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B39: visual report designer — drag and drop controls and fields, part tabs reordered by dragging, convert a control's type from a context menu, multi-select copy/paste/delete of parameters, reachable from the report dialog
  CHECK: node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B39
  EXPECT: /^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=5982881300bce8db108ec491571d2f019ba342e4be066f5e7555623ce726de29; exit=0; EXPECT=matched; output-sha256=481fd5874e5162fe3294bf2fff0cb6bb5206b7e6df9aa533aa229d46ad63b541; output-bytes=258; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B40: report scripts — JavaScript in the sandboxed worker, SQL through the read-only write gate, MongoDB query as JSON or JavaScript, each run logged
  CHECK: node --test test/reportScripts.test.mjs test/scriptRuntime.test.mjs test/readOnlySqlEngines.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B40
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=25c6f22426c39e4969b5113106c08ebffeb59fed42a7329ec2afb5137fd24c13; exit=0; EXPECT=matched; output-sha256=6202577f3fa75dcdaba7d31340832583d7635a44df037604b04a421052700603; output-bytes=5730; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B41: the print log records, with each print from the report dialog and from the designer, the printer chosen in the app's printer picker (the default preselected) and the print options; the browser says plainly why it cannot name a printer (that the desktop list is real and is the printer the job went to is B44)
  CHECK: node --test test/printLog.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B41
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=5bb11a31eb68fbdeee48251b78e64fdfe0428ca517c82ecb5e5b7a36b32ca85b; exit=0; EXPECT=matched; output-sha256=66846d2413c81edbcf54b76e238b5885d1d9f51825c8bed5a92197d06154d370; output-bytes=884; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B44: in the desktop app the logged printer is the printer the job really went to — the picker's list comes from Electron's own printer list over the preload bridge, and the job is sent to the chosen printer instead of being re-chosen, unseen, in the system print dialog
  CHECK: node --test test/printReport.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B44
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=0777d546539c6ce8e6ca7ae2191cd7bc622aef874ad29a2396d0a4928840a983; exit=0; EXPECT=matched; output-sha256=3bf5a9df3c1042d439da4dfa3264992d50d19cd911fd3bd268047c595a8f7801; output-bytes=642; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B42: report profiling — render cost per region counted in draws, and where regions split across pages (region, row and starting page), shown under the designer's preview (the time per region is B45)
  CHECK: node --test test/reportRender.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B42
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=f1c54c5c413d21ed48370f4d54578bc972dd93b5d49d99038047fe46f51f7da8; exit=0; EXPECT=matched; output-sha256=5a922fd0854b8fb84b32106df92953f9157cbb740fa7ceb13484a23144557c33; output-bytes=2366; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B45: report profiling measures render time per region — a region that is costlier to draw reports more milliseconds than a cheap one, and the designer shows that measured time
  CHECK: node --test --test-name-pattern=B45 test/reportLayout.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B45
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7dbe14f70b23729866834e4e079e3f733705754f5a33914df730b78c9c0268bf; exit=0; EXPECT=matched; output-sha256=8eabd2070dc57fec4a8045535b748340f1f5da318f1e40378c4418db6f71c5a1; output-bytes=463; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B46: report objects support JavaScript — a control or part carries its own script or JavaScript expression over fields and parameters, evaluated in the sandboxed worker when the report renders
  CHECK: node --test --test-name-pattern=B46 test/reportScripts.test.mjs test/reportLayout.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B46
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=58cf8cbdffa0844ef5844a16164e5aa9b4acef0f0c0892057ea29b9569c45b5d; exit=0; EXPECT=matched; output-sha256=b469fc956d6127ba4d6243feb2135655286ab63b956ef557b0b6345884526bbb; output-bytes=962; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B47: a report can be generated from JSON data — a JSON document of rows, pasted or opened from a file, is a report data source alongside JavaScript, SQL and MongoDB
  CHECK: node --test --test-name-pattern=B47 test/reportScripts.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B47
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1645dc67330683d666aa275256044a6f2c21de35dfc7d28bde928eca0d866bef; exit=0; EXPECT=matched; output-sha256=5e975908983aa256d1eff983304bf1a940bd8f84c36d1505c4858e3ed686ca87; output-bytes=493; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B48: multi-column report layout — detail rows flow into several columns, filled across or down, with column header and column footer regions, while the page header and footer still print
  CHECK: node --test --test-name-pattern=B48 test/reportLayout.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/ReportDesigner.test.jsx -t B48
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed(?: \| \d+ skipped)? \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=99f0080d19798ba3b4fe0df11357ae165665400a1a9ce2061fa00db093399478; exit=0; EXPECT=matched; output-sha256=99ed55ff7ed7c17343b7c52eb66b796d1bde9428c82f7e9f911a0b9538836386; output-bytes=815; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B12: forms work end to end in a real browser — a form designed by drag and drop, saved and used; every built-in control; subforms; filters; editing a view; JavaScript and Python scripts with own and third-party modules; reports printed from a script; opened from the command line
  CHECK: node scripts/verify-forms.mjs
  EXPECT: /^FORMS OK\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=268396e072e63e312bfc3acf5c2cfc08da6caf1a098eff50c1fe493da0c880e8; exit=0; EXPECT=matched; output-sha256=7e781baa1ac4169120cf31a80588c268841c726f8bacb878838add485a83c9f9; output-bytes=1437; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B49: the form document — layouts, multi-control edits, a form generated from a table, and files that round-trip or are cut down to what is known
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B49 test/forms.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=bb46fc179948f1d081c3e4d26ef39574f42e42ffec9b7c63772c0e08cf531881; exit=0; EXPECT=matched; output-sha256=d75f96f4ed598c7bb4ecf8ccb42e72c9a80632c8a6387ec7ddd0cd2ca399d2fe; output-bytes=402; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B51: form records — move, edit, add, delete, required fields, bound parameters, subforms by field or parameter, lists, and views edited on SQLite and on a real PostgreSQL
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B51 test/forms.test.mjs && node scripts/verify-form-views.mjs
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^FORM VIEWS OK\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=ce90858888f9749737c945b65b6c62a501a83b36cd2c4b46f2f2f844e480a86f; exit=0; EXPECT=matched; output-sha256=262c4d971117355cc9fecb5f5c54c9f715c6645100a10a1e84fafaaf49a82163; output-bytes=678; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B52: form scripts — change records and controls, pass values, stop a save, name the line of an error, are stopped when stuck, stay in their sandbox; completion and templates
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B52 test/forms.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=a40c5d4d1b87d5612f6841289516ead4f4904fa374b9af437df63e97d2169b57; exit=0; EXPECT=matched; output-sha256=3bce1576d63e12fedfa8f3ac2213288e748f2f75a565033233d49ddb7581bc02; output-bytes=637; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B53: where forms live — local projects, projects shared on the server without overwriting newer work, start-up scripts, windows that do not block, and an address with parameters
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B53 test/forms.test.mjs && node node_modules/vitest/vitest.mjs run test/ui/Forms.test.jsx
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^\s*Tests\s+\d+ passed \(\d+\)\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1d33a825840054383c5f2d819b1963bc6732d2015e6f7c3b078f1cfcf0ee04c4; exit=0; EXPECT=matched; output-sha256=2401a863940be95c7a86383a0202d043ba5dcbda3912260cd33d5b6e092c7a6c; output-bytes=621; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B54: reports from form scripts — made in code with their own data, printed with checked options
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B54 test/forms.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=728dd99ab94774dc6547ecadacb25823425466f7e8372df78b6ce74941262d60; exit=0; EXPECT=matched; output-sha256=e428ee6cc9341f79fbba3ccedf2e69b635c4f644714954c45d2c726685c72b7f; output-bytes=224; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] B55: programs from form scripts, desktop app only — asked about with the exact command, started without a shell, both ways of input and output; PowerShell, Python, Node and bash run for real
  CHECK: node --test --test-timeout=30000 --test-name-pattern=B55 test/forms.test.mjs && node node_modules/electron/cli.js scripts/verify-form-programs.mjs
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^FORM PROGRAMS OK\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=89dd3eb9ecedc9ba6ef226e55258fd559d229e2e049a4029abe8463f999681a4; exit=0; EXPECT=matched; output-sha256=c833718e868f740881109cb9e81787b9fa6d745276b4b9033bada9ff8fa7e675; output-bytes=416; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries


- [x] B14: SQL search results are navigable — open a hit in the schema tree, browse hits by object and by path, and build the search filter visually
  CHECK: node --test test/searchResults.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=87f4532ebefd81c106e82efcfc2c2c509886a5e3af95ad2be47972a07bf76554; exit=0; EXPECT=matched; output-sha256=07ce9a99405185cdd2102226a57466fffb01decbf780f13c2dd5e59ca9a28ac3; output-bytes=878; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B15: preferences — a feedback entry in Help, toggling the bundled examples, and showing default SSL key paths in the connect dialog
  CHECK: node --test test/appPrefs.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=783aa6c440ca62632cc76cb7e5393f1e79916890dfb1d922e53f3e4e85987e0b; exit=0; EXPECT=matched; output-sha256=8dd87b5340057b63ebd23fb68c5ed33a6d93dd1feeceb98957cdd2629880211a; output-bytes=834; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B16: snippets can be associated with specific databases, and the picker says how many are hidden by the current filter
  CHECK: node --test test/snippetScoping.test.mjs test/snippets.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=25d9b13469b76a68f1911da030511f4b7b5239d4953941d8afdb13db7fa9af87; exit=0; EXPECT=matched; output-sha256=4f45407ef7114dd84e4499d6def5eab648bf3ed558d681836b5550309302f7d2; output-bytes=3356; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B17: a workspace also captures bookmarks, recent databases, recent queries and snippets
  CHECK: node --test test/workspaces.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=c4bb08270cf44aa4b657f44500b546c29ee4581999f3689344510cfc148c9d28; exit=0; EXPECT=matched; output-sha256=8ef61bdefcf49f1c140595f4605b3245f99c601ec41cc7c61633ff52abcf3b27; output-bytes=1078; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B18: view the server's own log for PostgreSQL and MySQL, read-only, naming the grant needed when permission is refused
  CHECK: node --test test/serverLogs.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=143f81c6ddf76f8afc2d15af20dfc717600921590f54a06cbba65a165b16b731; exit=0; EXPECT=matched; output-sha256=fb884e4a6f2c216e91121b91b41ad46b3e1dc08e2d4a1f3169fb905ca157c2a9; output-bytes=504; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B19: dialect quirks — filter out MySQL's DELIMITER command, and recognise the MariaDB-only keywords
  CHECK: node --test test/dialectQuirks.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=c0b2482b9760a27e2ef98c2d32fc3ea0cacce260a58dc14c91bfb6046f6af082; exit=0; EXPECT=matched; output-sha256=3862756829a9a69a90942863ed42d0757832f0d0f8a52c11e749af0a9b7804b7; output-bytes=1146; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B20: MongoDB command templates (basic, aggregation, query and write), searchable and reachable from the Mongo tools modal
  CHECK: node --test test/mongoTemplates.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=102cbb8eb2aeb3f7cd09d79dd94ce412546230b5f186aa6c090ad0667b4a1028; exit=0; EXPECT=matched; output-sha256=bf892e5bf26fb07e9ec34f78c03747f1367190588addbff16028324d22ae17a0; output-bytes=1317; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B21: PostgreSQL schema objects beyond tables — notification channels, domains, user-defined types, function category, generated columns, and readable function arguments in a DROP confirmation
  CHECK: node --test test/pgObjects.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=3139c236fbb35a95ecd5caa6c6bdaf2040c4e0175f431fdc910e4a81dc3bfe7d; exit=0; EXPECT=matched; output-sha256=9432844fdfd1b8ed981b7ace645b8d5e63303c3a805b1ec9e4204c59aa9ece79; output-bytes=1560; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B22: edit the result of a VIEW where the engine allows it
  CHECK: node --test test/updatableView.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=489f9eae0c586902a64b5d7403ccea2ddea4dbe6883bd6027c3ffd44c901fd5e; exit=0; EXPECT=matched; output-sha256=eadf09a94bfd6bd55a34d79a96dfd37abd7f7fea50a18360676f862c2fa5f70d; output-bytes=2056; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B23: autocomplete resolves table aliases, so "o." offers the columns of the table o refers to
  CHECK: node --test test/sqlAliases.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=09a455b3310150d2c3df7a6a2f92fc5ea8876d687c80baedfcd5547e32a79dd3; exit=0; EXPECT=matched; output-sha256=d092475275b5695b6fa19cb4c0f00dd6ed63799bf9f1d60492053acaf7590ba0; output-bytes=996; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B24: the editor reacts to the session — refresh the schema after DDL runs, and offer a default-schema menu per engine
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=edf38bb2af53dc6d3892b4216005ca834b5d3e6a0abf821c3a49aa43d0c5553f; output-bytes=3360; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B25: drag several schema objects from the tree into the SQL editor, which inserts a join-aware SELECT rather than bare names
  CHECK: node --test test/objectDrag.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e3dee98dc99bd880c7b6057f923368645003b2128b504039d3ed98a0fb1732bf; exit=0; EXPECT=matched; output-sha256=a0701ffed24c098a871152d847f4b49b142ba0ba029334fa27089cf043bf38f9; output-bytes=1468; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B26: editor conveniences — Excel export with images, quote and escape clean-up, a visual format bar, and value-list highlighting
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=5195cffa946e5ca5b563c2f7bcbd232d6b1cd11d6ede25aad4222ca7c5a25ceb; output-bytes=3358; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B27: warn when an INSERT's column list and value list are different lengths
  CHECK: node --test test/insertArity.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7e9a869a3b798251163316764dd10cdb0b0962d329d2125afdc4e5eedcaeab85; exit=0; EXPECT=matched; output-sha256=e8323ee72966970d93cf0009714c161672dce595576649a936fea5aed536316d; output-bytes=757; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B28: set one value across all rows, or across the filtered rows
  CHECK: node --test test/bulkScope.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=8869ea550e9cb1a750221a3f8312e30ee5af80fe63b9eaaccfd6414483fcf0fa; exit=0; EXPECT=matched; output-sha256=fdc165b813215199b060404ed5dcb65b115e76322342ceedd4c87046806e92cb; output-bytes=1741; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B29: export the visible grid rows to HTML and to SQL
  CHECK: node --test test/rowExportHtmlSql.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=608b456a513e8db4adb1b9aae9403badde29004a82d158b9d6927e6644f03759; exit=0; EXPECT=matched; output-sha256=b9de3824297d39344a89aba05dff40fd7980b8593c8a5d64581223f1753a7778; output-bytes=1062; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B30: duplicate a saved query, and generate a query against a temporary or in-memory table
  CHECK: node --test test/tempTableSql.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7086cc0367e2b3eae1773a2c27fc381c6fb2d861a318f0cb936c812b954a0c49; exit=0; EXPECT=matched; output-sha256=9f9401cb5d4255d63068e55e10013b9d50a2d428aca29812130131ed4332ebe6; output-bytes=1375; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B31: diagram print settings — paper size, orientation, scale-to-fit and a link-count property
  CHECK: node --test test/diagramPrint.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=63dd03a1bf97c91ec88542f5acbcd5f277acf3e90929f5d5c6991cd46001a493; exit=0; EXPECT=matched; output-sha256=22600d07d4765a876f3d36ced6fd8f6ee2989fc8f311136c94061b39be802a6b; output-bytes=819; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B32: export a report to PostScript and to OpenDocument Text
  CHECK: node --test test/reportExportFormats.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=555cf55aa384a855e59da6b880893cda6c2b846c0a1caa87c9e298d129df82aa; exit=0; EXPECT=matched; output-sha256=a874542406057968e1e220c79f7285606f948db8b04bcb89ac6e97dfb81c0cf8; output-bytes=631; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B33: dollar-quoted string literals are highlighted in the editor and masked by the inspector
  CHECK: node --test test/dollarQuoting.test.mjs test/editorDialect.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=639534ae2bb304c364479b531a3aa429855aabeb5cba4603f357f643d6d7a07f; exit=0; EXPECT=matched; output-sha256=96f702c1b19e837fd20e6ae1e1120bb2d7e5921b14089ad792711ede2c21e14c; output-bytes=1107; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B34: the Mongo collection editor remembers the view mode (list or columns) it was last left in
  CHECK: node --test test/keymapSets.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=cb663569548349a06bc1282f62973e396be860ef9fa9f150f2d9b95df85db1aa; exit=0; EXPECT=matched; output-sha256=00944bf9b539558a0be4e4c60400ea8152af7234ef872c5fac1007565ac0c2d3; output-bytes=975; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B35: the remaining autocomplete refinements — regex-style matching, suggestions for SET inside an INSERT, and lower-priority keyword suggestions ranked below real identifiers
  CHECK: node --test test/editorCommands.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=73ba96eef0c922ae8717b864d8018f54f8d9dbe598ae8b8feaa4d503c5b474be; exit=0; EXPECT=matched; output-sha256=a9fbae49aac10a811b250c2327744f1fe165f5a45c036d87aa19a7a7ea2d42df; output-bytes=3360; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B36: a default font can be chosen for the diagram and is used by the SVG and PDF export
  CHECK: node --test test/diagramFont.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=633920a4901ca1bded5d907d7be27732118ee3954f0399ec746b1d097c8583bc; exit=0; EXPECT=matched; output-sha256=c278bc9e0188d47027cdb1f43d5c16e1f92cf790d81557f7e634620c18c9ca1d; output-bytes=528; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B37: the ER diagram is a drop target too, so dragged tables are added to the canvas
  CHECK: node --test test/objectDrag.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=e3dee98dc99bd880c7b6057f923368645003b2128b504039d3ed98a0fb1732bf; exit=0; EXPECT=matched; output-sha256=1f318d61d43999a2d7468fe5fe40c7b8dcbf0d92bb5dd204fa6b7c63822a91c9; output-bytes=1467; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

- [x] B38: virtual links are offered by SQL autocompletion, as real foreign keys are
  CHECK: node --test test/virtualLinks.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=566bf64e3c67b5c0c39f4545eedb5da86fa82f9256b1ae565c70715f5c0cdddf; exit=0; EXPECT=matched; output-sha256=a607dcae7e2aded0076f9a5e1b7b15924de1b708c41f45f95224a836f785f452; output-bytes=1068; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=ed20e8ada670/67 entries

## Needs an owner decision before it can be built honestly

- [x] X5: a server-side dump store, so dumps can be listed, filtered and restored without the user tracking files themselves
  CHECK: node --test test/dumpStore.test.mjs && npx vitest run test/ui/RestoreModal.test.jsx
  EXPECT: /^\W*fail 0\s*$[\s\S]*Tests\s+1 passed/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=b5f36f8307c61ea03166c09a8dfac7eca482866307b32baf1bdc2c2cb5f9563a; exit=0; EXPECT=matched; output-sha256=5d0f80477803a529728bdb4b6e68ae851c893cb3381a6d6053baa9558edc5828; output-bytes=654; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X6: Python report scripts, with built-in, custom and third-party modules, run in the browser sandbox (Pyodide) and never on the server
  CHECK: node scripts/verify-python.mjs
  EXPECT: PYTHON SCRIPTS OK
  EVIDENCE: automatic-evidence=v1; definition-sha256=13c9055aebb29135e573be637ac48727c0f94d8d35403d3fe62e8caf404bf621; exit=0; EXPECT=matched; output-sha256=33aaed3480dbb709728a15582bf01d8c36e86821c39a9a2978ab7a44414d8c60; output-bytes=410; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X1: the interface in French, German, Italian, Japanese, Korean, Polish, Russian, Spanish and Ukrainian — text written in the interface components is translated with its values kept, and in a real browser every tab opens in each language without overlaps (the user guide, lessons, server messages and some names held in code stay in English)
  CHECK: node --test --test-name-pattern=X1 test/i18n.test.mjs && node scripts/verify-sync-languages.mjs
  EXPECT: /^(?=[\s\S]*^\W*fail 0\s*$)(?=[\s\S]*^SYNC AND LANGUAGES OK\s*$)/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7e5fffb65368243c7890f27b5e7d1c2cb21abb996a3f10534553bc1d2ae9511b; exit=0; EXPECT=matched; output-sha256=5342747de38efc24fd6d1ec474c2941f9d52deecc9f4df2bcc34a1ff53914894; output-bytes=1847; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X2: SQLCipher encrypt / decrypt / rekey for SQLite databases
  CHECK: node --test test/sqliteCipher.test.mjs && npx vitest run test/ui/EncryptionModal.test.jsx
  EXPECT: /^\W*fail 0\s*$[\s\S]*Tests\s+2 passed/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=a4c698d4e20fbaf98881404556213429da184ee5d88f729c820e0bf2645ebb55; exit=0; EXPECT=matched; output-sha256=e482a92dd16dc9e2d4e9f676d52cedf9ea423ce437c96c2a5bc6263ffd39925b; output-bytes=794; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X3: Bonjour / mDNS discovery of database servers on the local network
  CHECK: node --test test/discovery.test.mjs && npx vitest run test/ui/DiscoveryModal.test.jsx
  EXPECT: /^\W*fail 0\s*$[\s\S]*Tests\s+2 passed/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=7af9c567c781e5fe812904c6136a6d3ddd210a33ffa77ff2c2448be88b1bbe20; exit=0; EXPECT=matched; output-sha256=5bdb3e2e334bec26e4374c157a834219d9841a5c1ad76e212df77df4bfaec181; output-bytes=716; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

- [x] X4: synchronise bookmarks and snippets through Google Drive or Dropbox
  CHECK: node --test test/cloudSync.test.mjs
  EXPECT: /^\W*fail 0\s*$/m
  EVIDENCE: automatic-evidence=v1; definition-sha256=1ef9af5bc954f0899cb36ea0aba352374a9b57f2ec3eef693af8040885c10574; exit=0; EXPECT=matched; output-sha256=d079fe8e388c1a8f042713e780dbd922985aa195dd0056b3629d4d51afc165fe; output-bytes=720; shell=C:\WINDOWS\system32\cmd.exe; cwd=C:\Users\tsuma\Downloads\csv - Copy\db\plc-schema-react; path=4420007ac400/79 entries

## Cannot be built here

- [ ] Z1: ValentinaDB and Valentina Server administration — register databases and projects, manage the licence, server state, backups, INI file, diagnose/clone/compact/defragment, print via a Valentina-attached printer, and the SQLite-to-ValentinaDB converter
  EVIDENCE: pending

- [ ] Z2: ValentinaDB-specific data types and editors — KeyValue fields, ObjectPtr links and their broken-link warnings
  EVIDENCE: pending

- [ ] Z3: AppleScript started from a form's script on macOS
  EVIDENCE: pending

ABANDON: Z1 ValentinaDB and Valentina Server are a proprietary product with no public wire protocol, driver or specification. Nothing in this tool can speak to them. Handoff: the owner would have to license Valentina Server and its SDK; the underlying DuckDB and SQLite that Valentina Server fronts are already supported directly.
ABANDON: Z2 These types exist only inside ValentinaDB, which this tool cannot connect to (see Z1). Handoff: none available; the equivalent needs for JSON, arrays and foreign keys are covered by the existing cell viewer and virtual foreign keys.
ABANDON: Z3 The call exists (app.runAppleScript) but AppleScript runs only on macOS and this was built and tested on Windows, so it has never been run. Handoff: someone with a Mac has to try it once.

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
