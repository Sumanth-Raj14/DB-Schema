# User Guide — Schema Editor

> Generated from the in-app guide (`src/components/UserGuide.jsx`) by
> `scripts/generate-user-guide.cjs`. Do not edit by hand — edit the component
> and re-run `npm run docs:guide`.


## Welcome to the Schema Editor

This tool helps you design, visualize, and export database schemas — whether you're designing a new database from scratch, exploring one that already exists, or documenting an industrial PLC model. No database experience? No problem. This guide walks you through everything step by step.

Beginner Friendly 176 Engines Live & Offline 38 Export Formats

## Quick Start

_Click any link to jump to that section_

Quick Wizard AI Assistant Getting Started Schema Editor Diagram View Collaboration Exporting Learn SQL Live Databases Working With Data Reports & Barcodes More Tools Glossary PLC / InfluxDB

## Quick start wizard

_Create a first schema by answering a few questions_

### For Complete Beginners

If you're new to database schemas, click the lightbulb button (Quick start wizard) in the top bar. It will guide you through creating your first schema with simple questions — no technical knowledge required!

> What you'll get: Pre-built templates for common designs — users and orders, inventory, audit logs — plus industrial templates for temperature monitoring, production lines and quality control.

### Ready-to-Use Templates

| Template | Fields | Use Case |
| --- | --- | --- |
| Temperature Monitoring | 8 | Track temp sensors with alarms |
| Production Line | 12 | Monitor assembly metrics |
| Quality Control | 10 | Inspection & test results |
| Equipment Maintenance | 6 | Log maintenance activities |

## AI schema assistant

_Ask questions about your schema and generate tables from a description_

### What Can AI Help With?

1

**Explain data types**  
Ask "What's the difference between VARCHAR and TEXT?" and get clear answers.

2

**Design new tables**  
Tell AI what you want to track (e.g., "I need to monitor robot positions") and it helps create the fields.

3

**Import schema**  
Pick a saved connection, or paste SQL, JSON documents or another format, and its tables become schema fields.

4

**Optimize your schema**  
Ask for suggestions on tags, indexes, and data types for better performance.

### How to Use

> Click the Assistant button in the top bar to open the assistant. It's like chatting with a database expert!

## 👥 Team Collaboration

_Share schemas with your team and track changes_

### Collaboration Features

| Feature | What It Does |
| --- | --- |
| Share Link | Copy a link that carries the whole PLC model |
| Versions | Save a snapshot of the PLC model and restore it later |
| Export | Download the PLC model as a JSON file |

### Workflow Tip

Before making big changes: create a version. If things go wrong, you can always restore from a previous version. Choose Tools → Share & collaborate; Create New Version is on its Versions tab.

### Typing together in a script

When collaboration is on (network mode has it), open a saved script in the SQL Editor and press Type together. Everyone who does the same sees one text and can type in it at once; viewers can watch but not type. Nothing is stored until someone presses Save. If your own text differs from the shared one when you join, or after the server restarts, yours is kept in a new tab. Leaving the SQL Editor stops sharing for you; your text stays in the tab.

## 1. Getting Started

_Everything you need to know to start using this tool_

### What is a Schema?

Think of a schema like a blueprint for a building. Just as an architect draws up plans showing where every room, door, and window goes, a database schema describes the structure of your data — what information you store and how it all fits together. A schema is the shape of your data: tables (or measurements, in the PLC model) that each hold a set of columns. Connect to a live database and the editor loads its real tables and SQL types; work offline and you design the shape first and generate the SQL afterwards.

### The Main Tabs

The top navigation bar has six tabs. Learn holds the lessons and this guide, Databases holds live connections, and the other four are below:

| Tab | Icon | What It Does | When To Use It |
| --- | --- | --- | --- |
| Table Editor |  | Shows all fields in a spreadsheet. Add/edit/delete rows, set data types, constraints. | Use this 90% of the time — this is your main workspace. |
| Diagram |  | Visual picture of your schema. Shows tables as boxes with fields inside, connected by lines. | Use this to understand relationships or present to others. |
| SQL Editor |  | Write and validate SQL queries. Has autocomplete and a 13-point validator. | Use this when you need to write actual SQL or learn the language. |
| Query Builder |  | Visual query designer. Pick tables and fields, set conditions — it writes SQL for you. | Use this if you don't know SQL yet. It builds queries visually. |

### Quick Tips for Beginners

> Tip: Press ? on your keyboard anytime to see all keyboard shortcuts.

> Tip: The sidebar lists your tables. Click one to filter the grid to just its columns.

> Tip: Changes aren't saved until you click Apply Changes or press Ctrl+S.

> Tip: Made a mistake? Press Ctrl+Z to undo, or Ctrl+Shift+Z to redo.

## 2. Using the Schema Editor

_How to add, edit, and organize your data fields_

### Step-by-Step: Your First Field

1

**Click the "Table Editor" tab**  
This opens the spreadsheet view with all 242 fields already loaded for you.

2

**Click "Add Row" to create a new field**  
A new empty row appears at the bottom, ready for a column name and type.

3

**Fill in the field details**  
Click each cell to edit it. The most important columns are: FIELD KEY — The name of your data field (e.g., temperature_sensor_1) PLC DTYPE — The data type (explained below) INFLUXDB — Whether it's an integer or float

4

**Click "Apply Changes" or press Ctrl+S**  
Your changes are saved. A red dot in the top bar means there are changes still to apply.

### Understanding Data Types

Think of data types as different containers for your data. Just like you wouldn't store milk in a shoebox, each kind of value needs the right container. These are the SQL types you will meet most often:

| Type | What It Stores | Example |
| --- | --- | --- |
| INTEGER / BIGINT | Whole numbers — counts, quantities, IDs | order_count |
| DECIMAL(p,s) / NUMERIC | Exact decimals. Use this for money — never a float | price DECIMAL(10,2) |
| REAL / DOUBLE | Approximate decimals — measurements, ratios | temperature_c |
| VARCHAR(n) / TEXT | Text. VARCHAR(n) caps the length; TEXT does not | email VARCHAR(255) |
| BOOLEAN | True / false | is_active |
| DATE / TIMESTAMP | A day, or a precise moment in time | created_at |
| UUID | A globally unique id — safe to generate anywhere | id UUID |
| JSON / JSONB | Nested structures. Handy, but harder to query and index | settings JSONB |

> Working with the PLC model instead? Its register types (u16, f32, bit0-bit15…) have their own section at the end of this guide.

### Constraints: Rules for Your Data

Constraints are rules that tell the database how to handle your data. Think of them like traffic rules for data:

| Column | Full Name | What It Does | Example |
| --- | --- | --- | --- |
| PK | Primary Key | Uniquely identifies each row (like a passport number) | Check PK checkbox |
| FK | Foreign Key | Links to another table (like a reference) | Type users(id) |
| NN | Not Null | Field can't be empty (required field) | Check NN checkbox |
| UQ | Unique | No two rows can have the same value here | Check UQ checkbox |
| CHK | Check | Value must pass a condition (e.g., must be > 0) | Type > 0 |
| AI | Auto-Increment | Automatically increases (1, 2, 3...) for each new row | Check AI checkbox |
| TAG | Tag | Marks a field as indexed for fast searching (InfluxDB) | Check TAG checkbox |

### Finding & Organizing Rows

When you have 242 fields, finding the right one is important. Here are your tools:

**Search Box**  
Type in the search bar to filter by column name, type, or description.

**Measurement Filter (Sidebar)**  
Click a table in the left sidebar to see only its columns.

**Sorting & Type Filters**  
Click column headers to sort. Use the "Type" pills (All/Integer/Float) to filter by data type.

**Multi-Select**  
Hold Ctrl and click to select multiple rows. Hold Shift to select a range. Right-click on any selected row for bulk actions.

## 3. Understanding the Diagram

_See your schema as a visual picture_

### What You're Looking At

The Diagram tab shows each table as a box with its fields listed inside. Lines between boxes show relationships (foreign keys connecting one table to another). You can drag boxes to rearrange them, zoom in/out with your mouse wheel, and pan by clicking and dragging on empty space. A diagram of one schema shows a link to another schema's table as an orange line to a small dashed card named schema.table. Choose that schema in the schema list to see the table's columns.

> The Diagram tab has two lanes, exactly like the Table Editor. Database ERD draws whichever database you are connected to; PLC modeldraws the register model. Connected? You land on the ERD.

### Reading a real database diagram

A diagram of five tables is a picture. A diagram of two hundred is a wall — so the first control to reach for is the detail level, which decides how much of each table is drawn:

| Level | Shows | Use it to |
| --- | --- | --- |
| All | Every column with its type | Work on one corner of the schema in detail |
| Keys | Only primary, foreign and unique key columns | Follow how tables connect without the noise |
| Entity | Table names only | See the shape of a large schema on one screen |

Switching level re-packs the whole diagram and re-frames it, so the picture stays filled rather than leaving holes where the columns used to be.

| Control | What it does |
| --- | --- |
| Search | Finds a table or a column — type customer_id to light up every table that has one, with the matching row highlighted |
| Views | Save a subset of tables as a named view, so a big schema becomes several small readable diagrams |
| Add note | Stick a coloured note on the canvas — it is saved and exported with the diagram |
| Colour tags | Select a table to tint it, for grouping by area or ownership |
| Relationship | Declare a virtual foreign key the database does not enforce, so an undeclared link still draws |
| New table / double-click | Create or edit a table from the diagram; the DDL is shown before anything runs |
| Export | PNG or a self-contained SVG, with the notes and colours included |
| Lock | Freeze the positions so a stray drag cannot disturb a layout you like |

> Positions are remembered per database and schema, so a layout you arranged is still there next time. The wand button re-runs the automatic layout if you want to start over.

### 4 Paradigm Views

Use the dropdown at the top of the Diagram to switch between 4 different visual styles:

| Mode | Looks Like | Best For |
| --- | --- | --- |
| ERD (Relational) | Boxes with rows, connected by FK lines | Traditional database design |
| Graph (Neo4j) | Colored circles with connection arrows | Showing how data flows between systems |
| Document (Mongo) | JSON code blocks | Understanding the data in NoSQL format |
| Time-Series (TSDB) | Line protocol format | Seeing how data gets ingested into InfluxDB |

### Creating Relationships (FK Drag)

In the PLC model diagram, each field has a small port handle (a tiny circle on the right edge). Drag from one field's port to another field to create a foreign key relationship. The tool auto-fills the FK column in the table editor for you!

On the Database ERD, drag from a column's handle to a column of another table, or use the Relationship button. This adds a virtual relationship: the app draws it and follows it in the data grid, and nothing is changed in the database.

## 4. Writing SQL

_Structured Query Language — the language databases speak_

### What is SQL?

SQL (Structured Query Language) is how you talk to databases. Think of it like giving commands:

| Command | Meaning | Example |
| --- | --- | --- |
| SELECT | Read/fetch data | SELECT * FROM plc_heartbeat — "Show me everything in this table" |
| INSERT | Add new data | INSERT INTO plc_heartbeat VALUES (...) — "Add a new row" |
| UPDATE | Change existing data | UPDATE plc_heartbeat SET ... — "Change some values" |
| DELETE | Remove data | DELETE FROM plc_heartbeat WHERE ... — "Remove specific rows" |

### Using the SQL Editor

1

**Type or paste SQL in the left pane**  
The editor has autocomplete — start typing and suggestions pop up. Hit Tab or Enter to select one.

2

**Click "Load SQL Template" for a head start**  
Pick from templates like "CREATE VIEW" or "INSERT PROCEDURE" to see real SQL examples.

3

**Click "Validate Syntax" or "Format"**  
Validate runs 13 checks (unbalanced parentheses, missing clauses, unknown tables, etc.) Format indents and capitalizes your SQL to make it readable.

4

**Moving a query to another database?**  
Press Translate above the editor and pick the database you need. It answers at once for every engine in the list, also for those without SQL: MongoDB, Elasticsearch, OpenSearch, Neo4j, Cassandra, Redis, InfluxDB, Prometheus, VictoriaMetrics, Graphite and OpenTSDB, in both directions and from one to the other. What an engine cannot do, such as a join in Elasticsearch, is refused by name. From one engine without SQL to another it helps most into MongoDB, Neo4j and Elasticsearch. PromQL, Graphite and OpenTSDB queries are not translated to Redis or Cassandra, nor Graphite and OpenTSDB queries to Elasticsearch, Neo4j or InfluxDB, nor Graphite to OpenTSDB; translate to PostgreSQL to see them as SQL. Notes under the result name the parts it is not sure of, but read all of it: a translation can still be wrong. The AI assistant can try what was refused, which needs an API key. With an InfluxDB 3 connection it writes SQL for InfluxDB and reads the SQL in the editor as SQL; for InfluxDB 1 and 2 it writes InfluxQL. Nothing is run: open the result in a new tab, read it, then run it yourself.

### Visual Query Builder (No SQL Needed!)

Don't know SQL yet? Use the Query Builder tab. Pick tables from the left, then configure fields in a visual spreadsheet:

> How it works: Check boxes for the fields you want. Set "Criteria" for filters (e.g., > 100). Pick "Sort" order. The SQL is auto-generated on the right panel. Click Copy to use the SQL elsewhere.

## 5. Exporting Your Schema

_Share your schema with any database system_

### 12 Export Formats

Your schema isn't locked into this tool. Export it to any database format with one click:

| Export Format | Best For | File Extension |
| --- | --- | --- |
| TSDB (LP) | InfluxDB — time series database | .lp |
| PostgreSQL | Popular open-source relational DB | .sql |
| MySQL | Most common web database | .sql |
| SQLite | Embedded/lightweight database | .sql |
| MS SQL Server | Microsoft enterprise database | .sql |
| ClickHouse | Columnar analytics database | .sql |
| Vector DB | AI/ML vector search databases | .json |
| MongoDB | NoSQL document store | .js |
| Neo4j (Cypher) | Graph database queries | .cypher |
| Redis | Key-value cache/store | .redis |
| Cassandra (CQL) | Wide-column distributed database | .cql |
| MQTT Topics | IoT message broker topics | .txt |

Those export the schema — the shape of the data. To export the rowsthemselves, use the Export menu in the data grid or on a query result:

| Row format | Best for | File |
| --- | --- | --- |
| CSV | Spreadsheets and almost every other tool | .csv |
| JSON | Scripts and APIs | .json |
| Excel | Opening straight in Excel or LibreOffice | .xls |
| XML | Systems that speak XML; nulls are marked, not blanked | .xml |
| Parquet | Analytics — DuckDB, Spark and pandas read it natively, and it stays small | .parquet |

For the PLC model, click Export / Import in the Table Editor and pick a format.

### HTML Documentation

For the PLC model, choose Tools → Generate docs; for a connected database, Databases → More → Export docs (HTML). You get an HTML documentation page of the whole schema. It includes a table of contents, field lists, constraints, and metadata — perfect for sharing with your team!

## 6. Learn SQL From Zero

_81 lessons, ten tracks, every answer checked against a real database_

### You do not need to know anything to start

Open the Learn tab. The first lesson explains what a database even is — not what SELECT does, but what the thing in front of you actually is. From there each lesson gives you an idea, a task, and a box to write real SQL in. Press Run and it is checked instantly against a real database: not by matching your text, but by comparing the rows you got against the rows the answer produces. Two different correct queries both pass.

Stuck? Show hint gives three escalating nudges — a direction, then the method, then nearly the answer. Show solution is always there, and using it is not cheating; reading a worked answer and then retyping it is how most people actually learn this.

> Nothing you write in Learn can touch your own data. Read lessons run against a small teaching database opened read-only, and the lessons that teach INSERT, UPDATE or DDL run on a private throwaway copy that is rebuilt fresh every single time you press Run.

### The ten tracks, in order

They are meant to be taken top to bottom. Each one assumes only what came before it.

| Track | Lessons | What you can do at the end of it |
| --- | --- | --- |
| Foundations | 10 | Read a query and know what will come back. Tables, types, NULL, and how to read an error message. |
| Beginner | 14 | SELECT, WHERE, ORDER BY, LIMIT, COUNT, GROUP BY and your first JOIN. |
| Querying | 13 | Filter and shape any single table: ranges, sets, patterns, custom sort order, text and date handling. |
| Intermediate | 8 | LEFT JOIN, COALESCE, CASE, string and date functions, UNION, correlated subqueries. |
| Aggregation | 8 | The three COUNTs, conditional aggregation, percentages, window functions and CTEs. |
| Relationships | 6 | Keys, every join type, self joins, set operations, and finding what is missing. |
| Advanced | 6 | CTEs, ROW_NUMBER, RANK, running totals, partitioned averages. |
| Design | 5 | Normal forms, when duplicating data is correct, constraints, and what an index really costs. |
| Operations | 4 | Transactions, ROLLBACK as a safety net, reading a query plan, and SQL injection. |
| Hands-on | 7 | Write for real: INSERT, UPDATE, DELETE, CREATE TABLE, ALTER, indexes, transactions. |

### What each lesson gives you

| Part | What it is for |
| --- | --- |
| Concept | The teaching. Written for somebody who has not done the earlier lessons, so every term is defined where it appears. |
| Why this matters | One sentence on where this shows up in real work — the reason to remember it. |
| In other tools | How the same idea looks in DBeaver, DataGrip, pgAdmin or Valentina, so the skill travels. |
| Your task | One concrete thing to write, precise about which columns should come back. |
| Hints | Three, escalating. Take the smallest one that unsticks you. |

Beyond the lessons the Learn tab also holds concept explainers (keys, joins, indexes, normalization, ACID), a SQL cheat sheet, per-track quizzes, a Review list that remembers what you got wrong, and Practice, where you can point the same exercises at a database file of your own.

> Every answer in the course is executed against the teaching database by the test suite. If a lesson's SQL ever stopped running, the build fails — so a wrong answer is your mistake to find, never the course's.

## 7. Connecting to a Live Database

_Read, edit and document a database that already exists_

### What you can connect to

Open Databases → New connection, pick an engine, fill in the details and press Test before saving. Two entries are worth knowing about:

| Engine | What it is | What you enter |
| --- | --- | --- |
| PostgreSQL family | Postgres, CockroachDB, YugabyteDB, TimescaleDB, Redshift, Aurora | Host, port, database, user |
| MySQL family | MySQL, MariaDB, Aurora MySQL | Host, port, database, user |
| SQL Server | SQL Server, Azure Synapse | Host, port, database, user |
| SQLite | A single database file on disk | A file path, typed or picked with Browse… — no host or port |
| DuckDB | SQLite's analytical cousin: a file, but built for large scans and aggregates | A file path, or blank for an in-memory scratch database |
| ODBC | Anything with a driver installed — DB2, Informix, Teradata, Sybase, SAP HANA, Firebird, Access, Excel, CSV | A DSN name or a full connection string |
| JDBC | Anything with a Java driver .jar — Db2, Informix, Teradata, Sybase, SAP HANA, Vertica, Trino, Hive, Firebird | A jdbc: URL and the driver jar file(s) |
| Oracle, MongoDB | Oracle, and MongoDB with its collections shown as tables | Host, port, service/database |
| Time series | QuestDB, TimescaleDB, InfluxDB, Prometheus, VictoriaMetrics, GreptimeDB, Graphite, OpenTSDB | Host, port, and a user or token if the server asks for one |
| NoSQL | Redis, Elasticsearch, OpenSearch, Cassandra, Neo4j | Host, port, user |

> ODBC and bitness: a 64-bit application cannot load a 32-bit driver. If a driver “is not found” even though you can see it in the ODBC panel, that mismatch is almost always why — the connection test says so explicitly.

### ODBC or JDBC: reaching a database with no native driver

The engines above cover most databases directly. For everything else there are two escape hatches, and between them they reach essentially any database that exists. They differ only in the kind of driver they load:

|  | ODBC | JDBC |
| --- | --- | --- |
| Driver format | Installed system-wide, listed in the ODBC panel | A .jar file you download and point at |
| Needs | Nothing extra on Windows; unixODBC on Linux/macOS | A Java runtime (Java 8 or newer) on the machine running the server |
| You enter | A DSN name, or a full connection string | A jdbc: URL, plus the driver jar path(s) |
| Best when | The driver is already installed, or it is a file source (Excel, Access, CSV) | The vendor ships a jar, or you need the exact driver a Java shop already uses |

A JDBC connection needs three things. The URL always starts with jdbc: and its shape is decided by the driver — for example jdbc:db2://host:50000/SAMPLE or jdbc:sqlite:/path/to/file.db. The driver jar is the file you downloaded from the vendor; give the full path, and separate several with ; or a new line. The driver class is almost always detected automatically, so leave it blank unless the jar does not declare one.

> If a driver needs a friend: many jars depend on a second one (a logging library, a compression library, an authentication library). If that is missing you get an error naming the exact class it could not find — add that jar to the list and try again. A missing jdbc: prefix on the URL is the other common mistake, and it is reported plainly.

Nothing here hard-codes a driver, which is the point: a driver this tool has never heard of works the same as one it ships with.

### Reaching a database you cannot dial directly

Databases usually sit behind something. Both routes are set per connection, and both are tested the moment you press Test — you never discover the tunnel is broken halfway through a query.

| Route | Use it when | You provide |
| --- | --- | --- |
| SSH tunnel | The database is only reachable from a bastion/jump host | Bastion host, user, and a password or private key |
| Proxy | Your network requires SOCKS5, SOCKS4 or an HTTP proxy | Proxy type, host, port, optional user and password |

If both are configured the SSH tunnel wins — the bastion is the outer hop. When a hop fails, the error names which hop failed, so you are never sent to check a database that was never contacted.

### Marking production

A connection can be tagged Development, Staging or Production. Only a production tag changes behaviour: anything schema-changing or destructive asks you to type the connection name first. Dev and staging are never interrupted — a prompt everyone clicks through is a prompt that has stopped working. That covers users and privileges, views, routines and sequences, database comments, MongoDB collections and Redis keys, ending a session, copying tables into the connection and committing in the script debugger.

> Writes are refused entirely unless the server was started in write mode (ALLOW_DB_WRITES=1). If you see “read-only mode”, that is the switch it means.

Windows sign-in. To sign in with your Windows account to SQL Server or PostgreSQL, press Use Windows sign-in (ODBC) in the connection form; PostgreSQL needs the PostgreSQL ODBC driver. In network mode, ODBC and JDBC connections that could sign in as the account running the server (Windows sign-in, a data source name, a PostgreSQL driver or no password) are refused.

## 8. Working With Data

_Browsing, filtering and editing the rows themselves_

### The grid

Open a table's rows with Browse data in the Table Editor — or right-click it in the Databases explorer and choose View data. Rows load in chunks as you scroll, so a million-row table opens as fast as a small one.

| Control | What it does |
| --- | --- |
| Edit a cell | Double-click it |
| Copy cells | Click, Shift+click or drag to mark a block, or click a row number to mark the row; then Ctrl+C, Copy cells or Copy with headers |
| Foreign keys | The arrow button beside a value opens the row it points at |
| Filter row | Type under a column heading to filter; text columns match anywhere, numbers match exactly |
| Filters menu | Save the current filters (and sort) under a name and recall them later — per table, per connection |
| Columns menu | Show, hide and reorder columns; save that arrangement as a named layout |
| Select + Set column | Tick rows, then set one column to the same value on all of them at once |
| Txn | Manual-commit mode: every edit stays private inside one transaction until you Commit or Roll back |
| Export | CSV, JSON, Excel, XML or Parquet — Parquet is the columnar format DuckDB, Spark and pandas read natively |

> A table with no primary key is read-only: without one there is no safe way to say which row an edit belongs to.

### Form view — one record at a time

Switch the grid to Form for data entry. Each column becomes the control that fits it — a date picker for dates, a checkbox for booleans, a number box for numbers, a lookup list for foreign keys — and you move through records with the arrows.

Press Design to change the form: hide fields you never fill in, rename labels to the words your team uses, change a control, and set a field to half or full width. Save it under a name and a table can have several forms — an “Entry” form and a “Review” form — without touching the schema.

### Big values and spatial columns

Click the expand icon in a cell to open the value viewer. It recognises what it is looking at: JSON is formatted, XML is indented, images are shown, binary gets a hex dump, and a geometry column is drawn — points, lines and polygons, whether the database returned WKB hex (what PostGIS gives you by default), WKT or GeoJSON. When the coordinates can be longitude and latitude, Show on map draws the shape over an outline map held on this computer. A file loaded into a cell can be up to 25 MB.

### The visual query builder

Query Builder writes SQL for you: add tables, accept the foreign-key joins it suggests, tick columns, add conditions. The SQL appears as you build, so it doubles as a way to learn what you are asking for.

The switch at the top of the builder changes the kind of statement: SELECT reads, and INSERT, UPDATE and DELETE write. A write always shows you the statement first and asks before it runs.

> An UPDATE or DELETE with no WHERE clause is refused outright — it would touch every row. Tick Affect all rows only when that is genuinely what you mean.

## 9. Reports, Labels & Barcodes

_Turn rows into something you can print, file or stick on a shelf_

### Building a report

Press Report in the data grid or on a query result. Choose the columns, give it a title, and shape it:

| Option | What it gives you |
| --- | --- |
| Group by | A heading and row count per group, plus a subtotal for every column you total |
| Then by | More group levels under the first |
| Calculated field | A column worked out from others; each :name in it gets a box for its value |
| Total (per column) | Sum, average, minimum, maximum or a count of filled cells — shown per group and as a grand total |
| Table / Labels | Rows in a grid, or one card per row for labels, tags and badges |
| Page | A4, Letter or A5, portrait or landscape — applied to the printed page, not just the screen |

What you see in the preview is the finished document, so nothing changes between the screen and the printer. Use Print / Save as PDF for a PDF, or Download HTML for a single self-contained file that opens anywhere, offline, forever.

Sub-reports. Press Design layout, add a Sub-report band and name its two link fields, for example the report's id and the sub-report's customer_id. Under Data source, set Rows go to to that sub-report and run a second query. Its rows print under each report row they match; a sub-report header and footer can hold captions and totals for them. A saved layout keeps the bands and links, not the queries.

### Barcodes

Pick a column under Barcode and every row gets a scannable symbol — in a table it becomes its own column, on a label it sits under the text. Which symbology you choose decides what the column may contain:

| Symbology | Accepts | Typical use |
| --- | --- | --- |
| Code 128 | Any printable ASCII | Asset tags, part numbers, shelf labels |
| Code 39 | A–Z, 0–9 and - . $ / + % | Older industrial and logistics scanners |
| EAN-13 | 13 digits including the check digit | Retail products |
| UPC-A | 12 digits | Retail, North America |
| ITF-14 | 14 digits | Shipping cartons |
| QR code | Any text, including URLs | Anything a phone should be able to scan |

> A value the chosen symbology cannot carry prints as “—” rather than as a barcode that looks fine and scans as nothing. If a whole column comes out that way, the symbology is the wrong one for that data.

## 10. Keyboard Shortcuts

_Speed up your workflow_

| Shortcut | Action |
| --- | --- |
| Ctrl + S | Save / Apply changes |
| Ctrl + Z | Undo last action |
| Ctrl + Shift + Z | Redo last action |
| Ctrl + Y | Redo last action (alternative) |
| Ctrl + Click | Multi-select rows |
| Shift + Click | Range-select rows |
| Right-click | Context menu (duplicate/delete) |
| Esc | Close modal / dialog |
| ? | Show this shortcuts reference |

## 11. Common Issues & Troubleshooting

_Common problems and how to fix them_

!

**"Warning: X Overlap(s) Detected!"**  
Two fields are claiming the same memory register. This applies to the PLC model only — see The PLC / InfluxDB Model for how to read and fix it.

!

**"Unsaved changes will be lost" warning**  
If you try to leave the page with unsaved changes, your browser warns you. Click Apply Changes or press Ctrl+S before closing to dismiss this.

!

**My changes disappeared**  
Check the status bar at the bottom of the table editor. If it shows "Unsaved" in amber, your changes haven't been persisted yet. Click Apply Changes or wait 30 seconds for auto-save. All data is stored in your browser's local storage — clearing your browser data will reset everything.

### Reset & Recovery

If you want to start fresh, use the Import feature with "Replace" mode to load a clean copy. You can also export your current work as JSON first (backup!), then re-import later. The Discard Changes button reverts to the last saved state.

## 12. Glossary — Plain English Definitions

_No jargon. Just clear, simple explanations._

Schema A blueprint or map of how your data is organized — like a table of contents for a database.

Measurement A group of related fields — the PLC model's name for what SQL calls a table and MongoDB calls a collection.

Field A single piece of data — a column. Example: email, or PLC_PC_HeartBeat in the PLC model.

Register PLC model. A memory location in a PLC where a value is stored — like a numbered mailbox. Example: D3100.

Data Type (DTYPE) The "shape" of a value — a whole number (INTEGER), text (VARCHAR), an exact decimal (DECIMAL), a date, or true/false.

Primary Key (PK) A special field that uniquely identifies each row — like a passport number. No two rows can share the same PK.

Foreign Key (FK) A field that links to another table's primary key — like saying "this order belongs to customer #42."

SQL The language used to talk to databases. Pronounced "sequel" or "ess-cue-ell." Short for Structured Query Language.

InfluxDB PLC model. A database built for time-stamped data, such as sensor readings arriving every second. Ingests Line Protocol.

Line Protocol (LP) PLC model. The format InfluxDB ingests. Looks like: measurement,tag=val field=0.0 timestamp.

Paradigm A way of organizing data. This tool supports 4: Relational (tables), Graph (nodes/edges), Document (JSON), and Time-Series.

Constraint A rule that data must follow — like "this field can't be empty" (NN) or "all values must be unique" (UQ).

Still have questions? Press ? for keyboard shortcuts, or explore the Info and Commands tabs for more details.

## 13. More Tools

_Where the rest is. Tools → Feature map lists everything and can be searched_

### Finding and keeping things

| Tool | Where | What it does |
| --- | --- | --- |
| Bookmarks | Right-click a table in the object tree → Bookmark | Pins it above the tree, for that connection |
| Search in tables | Databases → More → Search in tables | Looks for a value in the data of every table |
| Snippets | SQL Editor → Insert a snippet | Inserts saved pieces of SQL |
| Scripts and git | SQL Editor → Scripts, History, Commit, Git log | Saved scripts, their earlier versions, and commits to a git folder on the server machine |
| All schemas | The diagram's schema picker → All schemas | Every schema on one diagram, each in its own box |
| Sync | Databases (Manage, once connected) → Sync… | Moves snippets, bookmarks and connections through a Google Drive, Dropbox or OneDrive folder |
| Cloud discovery | Databases (Manage, once connected) → Cloud… | Lists managed databases in AWS, Google Cloud or Azure and turns one into a connection. It changes nothing in the cloud. The provider's library has to be installed first; the window names it |

### Changing and inspecting

| Tool | Where | What it does |
| --- | --- | --- |
| Compare schemas | Tools → Compare schemas | Lists the differences, writes the script to close them and can show them on the diagram |
| Defaults and primary keys | Table Editor → a table → Schema | Edit Default or tick PK, read the SQL shown, then press Apply to database |
| Views, routines and sequences | Databases → More → Views, routines & sequences | Edits views and routines, restarts a sequence or changes its step. Before a drop it lists the tables that point at the object |
| Step through a function | Right-click a function → Step through… | PostgreSQL with the pldbgapi extension: line by line, with variables, call stack and breakpoints. Changes are rolled back unless you keep them |
| MongoDB tools | Databases → More → MongoDB tools | Aggregation, validators and nested edits |
| Redis keys and slow log | Databases → More → Redis keys & slow log | Edits keys and reads the slow log. Watch channels shows published messages and live commands; with sign-in on, only administrators see it |
| Command-line console | Databases → More → Command-line console | psql, mysql or sqlcmd, already installed on your own computer. Needs write mode, and the console allowed for that connection. Not offered in network mode |

### Looking after a server

| Tool | Where | What it does |
| --- | --- | --- |
| Server info | Databases → More → Server info | What the server says about itself |
| Session monitor, Blocking | Databases → More → Session monitor, or Blocking & performance | Who is connected and who is waiting for whom |
| Users and privileges | Databases → More → User administration, or Database users & privileges | The database's own accounts and grants |
| Backup and restore | Databases → More → Backup (SQL dump), or Stored dumps and restore | Writes a dump and loads one back |
| Plug-ins | Tools → Plug-ins | Database engines and panels from one folder on the server machine. On a shared server they stay off until it is started with PLUGINS=1 |

For PostgreSQL, MySQL and MariaDB, Stored dumps and restore also has a button that downloads a pg_dump or mysqldump backup. The program must be installed on the computer the server runs on (or set PG_DUMP_PATH or MYSQLDUMP_PATH); restore the file with psql or mysql.

On PostgreSQL, MySQL, MariaDB and SQLite, a SQL dump backup shows the database as it was at one moment. On other engines, rows in a table without a primary key that change during the backup may be missing or doubled, and the backup says so.

For Redis, the session monitor lists the connected clients with each one's last command name and the time since it, and can end a client's connection when changes are allowed. Its dashboard shows commands per second, key hit ratio and memory used; Redis has no locks, so there is no blocking chain. For Oracle, seeing other sessions needs the SELECT_CATALOG_ROLE role, and ending one needs the ALTER SYSTEM privilege.

### Signing in

With REQUIRE_AUTH=1 the server asks people to sign in. The first account is the owner; viewers can read and cannot change anything.

Directory sign-in (LDAP or Active Directory): also set LDAP_URL and LDAP_BASE_DN, then tick Use directory account. LDAP_ADMIN_GROUP and LDAP_WRITER_GROUP name the groups that decide roles.

Single sign-on (OpenID Connect): set OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET and OIDC_REDIRECT_URI (ending in /api/auth/oidc/callback), then press Sign in with single sign-on.

### Using it from another PC

Run npm run lan, or choose option 9 in start.bat. It serves the app on this PC's network address, port 5175, with sign-in required. Create the owner account first, in a browser on this PC. Databases stay read-only.

The connection is plain http unless you ask for HTTPS: run npm run lan -- --https, or answer y when start.bat option 9 asks. The app then makes its own certificate and keeps it, with its private key, in the data/tls folder.

No browser knows that certificate, so every computer that opens the app, this one included, first shows a warning such as "Your connection is not private". Compare the SHA-256 fingerprint the browser shows for the certificate with the one printed where the app was started, then choose Advanced and continue. Type https:// at the start of the address. The browser treats it as a different address from the http one, so you sign in again and what the browser itself remembered does not carry over. When this PC's network address changes, or after about two years, a new certificate is made and the warning comes back.

With a certificate the computers already trust, set TLS_CERT and TLS_KEY to its files instead; then there is no warning.

## 14. The PLC / InfluxDB Model

Everything above applies to any database. This section covers the PLC register model — the workbench's industrial-automation side, used for mapping a Programmable Logic Controller's memory to InfluxDB time-series data. Switch to it with the PLC model (InfluxDB) pill in the Table Editor and Query Builder. If you only work with SQL databases, you can skip this section entirely — nothing else in the tool depends on it.

### How it maps to a normal database

| PLC model | Equivalent | Notes |
| --- | --- | --- |
| Measurement | Table / collection | A named group of related fields |
| Field | Column | One value, e.g. PLC_PC_HeartBeat |
| Register (REG) | — | The PLC memory address the value is read from, e.g. D3100. No SQL equivalent |
| TAG | Index | Marks a field as indexed for fast filtering in InfluxDB |
| Width (1W / 2W) | — | How many 16-bit registers the value occupies |

### Understanding Data Types (PLC DTYPE)

Think of data types as different containers for your data. Just like you wouldn't store milk in a shoebox, each type of data needs the right container:

| Type | What It Stores | Example | Width |
| --- | --- | --- | --- |
| u16 | Positive whole numbers (0 to 65,535) | heartbeat_counter | 1W |
| i16 | Signed whole numbers (-32,768 to 32,767) | temperature_delta | 1W |
| u32 | Large positive numbers (0 to 4 billion) | total_cycle_count | 2W |
| i32 | Large signed numbers | machine_uptime_seconds | 2W |
| f32 | Decimal numbers with fractions | pressure_kpa | 2W |
| bit0-bit15 | Binary on/off switches (16 per register) | door_switch_1 | 1W |
| lobyte/hibyte | Two values packed into one register | error_major/error_minor | 1W |

### Register overlaps

Two fields claiming the same memory register is the one error unique to this model. Overlapping rows are highlighted in red in the editor — check the REGcolumn and move one of them.

> Normal Bit fields (bit0–bit15) are meant to share one register — sixteen on/off switches packed into sixteen bits. Only non-bit overlaps are a problem.

### Line Protocol & InfluxDB

InfluxDB is a database built for time-stamped data — sensor readings arriving every second. It ingests Line Protocol, which looks like:

```
measurement,tag=value field=0.0 timestamp
```

Export it from the PLC lane's Commands tab ("Line Protocol"), which also offers the same model as PostgreSQL DDL, JSON, CSV and an HTML data dictionary.

