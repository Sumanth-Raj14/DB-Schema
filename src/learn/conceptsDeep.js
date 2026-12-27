// Deep concept explainers - the "understand it, do not just do it" half of Learn.
//
// Richer than the original five: each carries a one-line summary a beginner can
// hold, sections that build from nothing, an `example` where a worked case beats
// prose, the specific `misconception` people arrive with, and `inTools` so the
// idea transfers to DBeaver, DataGrip, pgAdmin, DbSchema and Valentina.
//
// body is PLAIN TEXT (newlines separate paragraphs), rendered as text, never HTML.
// Generated once from authored content, then reviewed and edited by hand.

export const deepConcepts = [
  {
    id: "how-indexes-work",
    title: "How Indexes Actually Work",
    icon: "ListTree",
    summary:
      "An index is a second, sorted copy of one or more columns that the database keeps on disk, so it can jump straight to the rows you asked for instead of reading the whole table.",
    sections: [
      {
        heading: "The problem: without an index, the database reads everything",
        body:
          "A table is stored on disk as a large pile of rows in no guaranteed order — roughly the order they were inserted. When you ask for the rows matching a condition, the database has no way to know where they are, so it opens the table at the beginning and inspects every single row to see which ones match. This is called a full table scan (PostgreSQL calls it a sequential scan, or \"Seq Scan\"). On a table of 500 rows that takes microseconds and nobody notices. On a table of 50 million rows it means reading gigabytes off disk to return three rows, and that is the moment somebody says the database is slow.",
        example:
          "SELECT * FROM orders WHERE customer_id = 8123;\n-- no index: the engine inspects all 50,000,000 rows\n-- to find the 4 that match.",
      },
      {
        heading: "What an index physically is",
        body:
          "An index is a separate structure the database builds and stores on disk, alongside the table but not inside it. It holds a copy of the column values you indexed, kept permanently in sorted order, and next to each value a pointer to where the full row lives in the table (PostgreSQL calls that pointer a ctid, Oracle a rowid — the physical address of the row). Almost every index in every mainstream database is a B-tree: a shallow, wide, balanced tree of fixed-size pages, where each page holds many sorted keys and each key points down to a child page, and the bottom level (the leaves) holds all the values in sorted order, chained left-to-right. \"Balanced\" means every leaf sits at the same depth, so no lookup is unluckier than any other. The key thing to hold onto is that this is real, duplicated, physical data — an index on a big column can easily be a third the size of the table itself.",
        example:
          "Index on orders(customer_id), simplified:\n\n            [ 5000 | 9000 ]          <- root page\n           /       |       \\\n   [..2100..]  [..8123..]  [..9400..]  <- leaf pages, sorted\n                    |\n                    +--> row at (block 47, slot 3)",
      },
      {
        heading: "Why lookups get fast: depth, not speed",
        body:
          "Because the values are sorted, the database never has to scan — it can navigate. It reads the root page, compares your value against the handful of keys there, and follows exactly one pointer down; it repeats this until it reaches a leaf, then follows the row pointer into the table. Each B-tree page is big enough to hold hundreds of keys, so a tree with a fan-out of, say, 500 covers 125 million rows in only three levels. That means finding one row among 125 million costs about four page reads instead of millions, and — this is the part people miss — that number barely grows as the table grows. Sorted order also makes ranges and ORDER BY cheap: once you have found the first matching leaf entry, you just walk right along the sorted leaf chain until the values stop matching.",
        example:
          "fan-out 500:\n  1 level  ->        500 rows\n  2 levels ->    250,000 rows\n  3 levels -> 125,000,000 rows\n\n-- these all use one index on (order_date):\nWHERE order_date = '2026-01-05'\nWHERE order_date BETWEEN '2026-01-01' AND '2026-01-31'\nORDER BY order_date LIMIT 20",
      },
      {
        heading: "Why writes get slower: someone has to keep it sorted",
        body:
          "An index is only useful because it is sorted, and sorted order does not maintain itself. Every INSERT must find the correct leaf page and slot the new key into its sorted position; if that page is full, the database splits it in two and updates the parent — extra work, extra disk writes. Every DELETE must remove the entry, and every UPDATE to an indexed column is effectively a delete plus an insert inside the index. Critically, this happens once per index: a table with six indexes turns one INSERT into seven structural updates, and all of them must survive a crash, so all of them hit the write-ahead log. The asymmetry to remember is that an index's cost is paid on every write forever, while its benefit is collected only by queries that actually use it — which is why an unused index is not neutral, it is pure loss.",
        example:
          "-- one INSERT, six indexes on the table:\nINSERT INTO orders (...) VALUES (...);\n-- = 1 row written to the table\n-- + 6 index entries inserted in sorted position\n-- + any page splits those cause",
      },
      {
        heading: "Composite indexes: one index, several columns, and order matters enormously",
        body:
          "A composite (or multi-column) index indexes two or more columns together, and it is sorted by the first column, with ties broken by the second, then the third — exactly like a phone book sorted by last name, then first name. That analogy carries the whole rule: a phone book lets you find everyone named Nakamura instantly, and Nakamura, Yuki instantly, but it is useless for finding everyone whose first name is Yuki, because those entries are scattered across the entire book. This is the leftmost prefix rule — an index on (a, b, c) serves queries filtering on a, on a and b, or on all three, but not on b alone or c alone. The practical guideline that follows: put columns used with equality (=) before columns used with a range (>, <, BETWEEN), because once you hit a range the index can no longer use the columns after it for seeking. And note the corollary — a separate index on (a) is redundant once (a, b) exists, since (a, b) already answers everything (a) could.",
        example:
          "CREATE INDEX ix_orders_cust_date ON orders (customer_id, order_date);\n\n-- uses the index well:\nWHERE customer_id = 8123\nWHERE customer_id = 8123 AND order_date >= '2026-01-01'\n\n-- cannot use it (order_date is not the leading column):\nWHERE order_date >= '2026-01-01'",
      },
      {
        heading: "Covering indexes: when the table never has to be opened",
        body:
          "Normally an index lookup is two steps — find the entry in the index, then follow the pointer into the table to fetch the rest of the row. That second step is the expensive half, because those row fetches land in random places on disk, and a query returning 10,000 matches does 10,000 of them. But if every column the query needs is already inside the index, the database can answer entirely from the index and skip the table completely; PostgreSQL calls this an index-only scan, SQL Server calls such an index a covering index. Some engines let you attach extra payload columns that are stored in the leaf but not used for sorting — the INCLUDE clause in PostgreSQL and SQL Server — which is how you cover a query without bloating the sort key. It is one of the largest wins available for hot read queries, and it costs you a wider index and slightly slower writes.",
        example:
          "CREATE INDEX ix_cover ON orders (customer_id) INCLUDE (order_date, total);\n\n-- answered entirely from the index, table never touched:\nSELECT order_date, total FROM orders WHERE customer_id = 8123;\n\n-- SELECT * would still need the table.",
      },
      {
        heading: "When the index is quietly not used",
        body:
          "The database does not obey your indexes; a component called the query planner (or optimizer) estimates the cost of each strategy and picks the cheapest, so an index can exist and simply be ignored. Wrapping the column in a function defeats it — the index stores email, not lower(email) — and so do a leading wildcard like LIKE '%son' (nothing to sort by), and an implicit type conversion such as comparing a text column to a number. Sometimes ignoring it is correct: if your condition matches 40% of the table, millions of random row fetches cost more than one clean sequential read, so a scan genuinely wins, and on a tiny table a scan always wins. The other common cause is stale statistics — the planner's sampled summary of what your data looks like — which makes it mis-estimate how many rows will match; running ANALYZE (or UPDATE STATISTICS) fixes that. The professional habit is never to guess: run EXPLAIN ANALYZE, read whether the plan says Index Scan or Seq Scan and how the estimated row count compares to the actual, and fix the query or the index rather than forcing a hint.",
        example:
          "-- index on customers(email) NOT used:\nWHERE lower(email) = 'a@b.com'\n\n-- fix it with an expression index:\nCREATE INDEX ix_email_lower ON customers (lower(email));\n\n-- always check, never assume:\nEXPLAIN ANALYZE SELECT ... ;",
      },
    ],
    misconception:
      "Beginners think an index is a switch that makes a table \"fast\" — so the more columns you index, the faster the database gets. Neither half is true. An index is a real physical structure that occupies disk, gets loaded into memory, and must be rewritten on every INSERT, UPDATE, and DELETE that touches its columns, so every index you add makes writes permanently slower. And an index only helps queries whose shape matches the order the index is sorted in; an index on (city, age) does nothing for a query filtering only on age. Ten indexes on a table usually means several are pure cost with no benefit — the goal is a small number of indexes that match the queries you actually run.",
    inTools:
      "In DBeaver, double-click a table and open the Indexes tab; you can also right-click a query and choose Explain Execution Plan to see whether an index was used. In DataGrip, expand a table node in the Database Explorer to find its indexes folder, and use Explain Plan (or Explain Analyze) on a statement to see Index Scan vs Seq Scan. In pgAdmin, the browser tree goes Databases > Schemas > Tables > your table > Indexes, and the Query Tool has an Explain tab that draws the plan as a diagram with node costs on hover. DbSchema shows indexes in the table editor's Indexes tab and can render them on the ER diagram. Valentina Studio lists them per table in the Schema Editor's Indexes section. Everywhere, the two things to look at are the index's column list *in order* and whether the query plan says it was used.",
  },
  {
    id: "sql-join-types",
    title: "Picking the Right Join",
    icon: "Combine",
    summary:
      "A join glues two tables together row by row, and the join type is simply your answer to one question: what should happen to the rows that find no partner?",
    sections: [
      {
        heading: "Two tables, one question",
        body:
          "A table is a grid: each column is a named field like `name` or `total`, and each row is one record — one customer, one order. Real databases split information across many tables so nothing is stored twice, which means the answer to most useful questions lives in two or more of them. A join is the instruction that stitches them back together: it produces a brand-new temporary table where a row from the left table sits beside a row from the right table. You supply a rule for which rows belong beside which. Everything that follows — INNER, LEFT, RIGHT, FULL, CROSS — is just a different policy for the rows that end up with no partner.",
        example:
          "customers            orders\nid | name            id | customer_id | total\n1  | Ada             10 | 1           | 50\n2  | Grace           11 | 1           | 20\n3  | Linus           12 | 99          | 75\n\nAda has two orders. Grace and Linus have none.\nOrder 12 points at customer 99, who does not exist.",
      },
      {
        heading: "The ON condition decides who pairs with whom",
        body:
          "The pairing rule goes in the `ON` clause, and it is almost always \"this column here equals that column there\". Those two columns are usually a primary key — a column whose value uniquely identifies a row, like `customers.id` — and a foreign key, a column in another table that stores that identifier to point back at it, like `orders.customer_id`. Mentally, the database considers every possible pairing of a left row with a right row and keeps the pairs where the ON condition is true; in reality the query optimizer uses indexes and clever algorithms to get the same answer far faster. Nothing forces you to join on keys — you may join on dates, ranges, or anything else that evaluates to true or false — but keys are the common case because that is what they were created for. Get the ON condition wrong and no join type will save you.",
        example:
          "SELECT c.name, o.total\nFROM customers AS c\nJOIN orders AS o ON c.id = o.customer_id;\n\n-- AS c and AS o are aliases: short nicknames for the tables,\n-- so you can write c.name instead of customers.name.",
      },
      {
        heading: "INNER JOIN: matched pairs only",
        body:
          "An INNER JOIN returns exactly the pairs that satisfied the ON condition and absolutely nothing else. When nothing matches, the row does not come back empty — it vanishes from the result entirely, from *either* side. In the sample data, Grace and Linus disappear because they have no orders, and order 12 disappears because customer 99 does not exist. This silent deletion is the single biggest source of the bug \"my report is missing people\" and \"my totals are lower than the finance team's\". Note also that writing plain `JOIN` means INNER JOIN in every major database — the strictest option is the default, so you have to opt out of it deliberately.",
        example:
          "-- Returns 2 rows, not 4:\n-- Ada | 50\n-- Ada | 20\n-- Grace, Linus, and order 12 are gone without warning.",
      },
      {
        heading: "Outer joins keep the lonely rows: LEFT, RIGHT, FULL",
        body:
          "An outer join keeps unmatched rows and pads the missing side with NULL — a special marker meaning \"there is no value here\", which is not zero and not an empty string, and which makes any comparison against it come out neither true nor false. `LEFT JOIN` keeps every row of the left table (the one named first, in FROM) and fills the right-hand columns with NULL where no partner was found; that is how you get \"all customers, with their orders if they have any\". `RIGHT JOIN` is the exact mirror image, keeping every row of the right table — it is rare in practice because people simply swap the two table names and write LEFT, which reads more naturally. `FULL OUTER JOIN` keeps unmatched rows from both sides at once, so you would see Grace, Linus *and* the orphaned order 12; it is the tool for reconciling two lists that should agree but do not. Watch out: MySQL and MariaDB have no FULL OUTER JOIN, so there you emulate it with a LEFT JOIN `UNION` a RIGHT JOIN.",
        example:
          "SELECT c.name, o.total\nFROM customers c\nLEFT JOIN orders o ON c.id = o.customer_id;\n\nAda   | 50\nAda   | 20\nGrace | NULL   <- kept, padded with NULL\nLinus | NULL\n\n-- Careful: COUNT(o.id) counts 0 for Grace (ignores NULL),\n-- but COUNT(*) counts 1 — the padded row still exists.",
      },
      {
        heading: "CROSS JOIN and the row-count explosion",
        body:
          "A `CROSS JOIN` has no ON condition at all: it pairs every left row with every right row, producing exactly rows(A) × rows(B) — mathematicians call this the Cartesian product. Deliberately, it is genuinely useful for generating grids: every store crossed with every day of the year, every product crossed with every size. Accidentally, it is a catastrophe — forget the ON clause, list tables separated by commas without a WHERE, or join on a column that is the same value everywhere, and 50,000 orders against 20,000 customers becomes one billion rows that will hang your client and pin the server. The subtler cousin is fan-out: joining a one-to-many relationship legitimately duplicates the left row once per match, so if a customer has three addresses and four orders, an unwary two-hop join returns twelve rows and `SUM(total)` silently triples. Always sanity-check the row count of the join against the row count of the table you started with; if it grew and you expected it not to, you have found duplicates, not more data.",
        example:
          "-- Deliberate:\nSELECT s.name, d.day FROM stores s CROSS JOIN calendar d;\n\n-- Accidental (the comma form, no WHERE) — same explosion:\nSELECT * FROM customers, orders;\n\n-- The 10-second check before you trust any join:\nSELECT COUNT(*) FROM customers;              -- 20,000\nSELECT COUNT(*) FROM customers c\n  LEFT JOIN orders o ON c.id = o.customer_id; -- 61,432 = fan-out",
      },
      {
        heading: "SELF JOIN and the anti-join: shapes, not keywords",
        body:
          "These last two are not new keywords — they are recognisable *uses* of the joins you already have, which is exactly why they confuse people reading documentation. A self join is a table joined to itself, given two different aliases so the database can tell the copies apart; it answers questions that compare a row to another row in the same table, such as matching each employee to their manager, or finding duplicate records. An anti-join is the inverse of an inner join: it returns rows that have *no* match, which is how you find customers who never ordered, or products never sold. You write it either as a LEFT JOIN with `WHERE right_table.key IS NULL` — keep everyone, then keep only the ones that came back padded with NULL — or, usually more clearly, as `NOT EXISTS`. Prefer `NOT EXISTS` over `NOT IN`, because if the subquery returns even a single NULL, `NOT IN` returns no rows at all and gives you a confidently empty, completely wrong answer.",
        example:
          "-- Self join: employee alongside their manager\nSELECT e.name AS employee, m.name AS manager\nFROM employees e\nLEFT JOIN employees m ON e.manager_id = m.id;\n\n-- Anti-join: customers who never ordered\nSELECT c.name FROM customers c\nWHERE NOT EXISTS (\n  SELECT 1 FROM orders o WHERE o.customer_id = c.id\n);",
      },
      {
        heading: "Choosing in one pass",
        body:
          "Ask the questions in order and the join type falls out. First: do I need rows that have no partner? If no, use INNER. If yes, ask which side must survive intact — that side goes first and you use LEFT (or last, with RIGHT, if you insist), and both sides means FULL OUTER. If what you actually want is *only* the unmatched rows, that is an anti-join: NOT EXISTS. If both tables are the same table, add a second alias and you have a self join; and if you truly want every combination with no condition, say CROSS JOIN out loud in the SQL so the next reader knows it was intentional. Then verify: compare the result's row count against the driving table's row count, and if you used LEFT JOIN, make sure no filter on the right-hand table sneaked into WHERE and undid it.",
        example:
          "Need unmatched rows?      no  -> INNER JOIN\n                          yes -> which side must survive?\n                                 left  -> LEFT JOIN\n                                 right -> RIGHT JOIN (or flip + LEFT)\n                                 both  -> FULL OUTER JOIN\nOnly the unmatched?           -> NOT EXISTS  (anti-join)\nSame table twice?             -> self join, two aliases\nEvery combination on purpose? -> CROSS JOIN",
      },
    ],
    misconception:
      "Beginners believe that once they write LEFT JOIN, the rows on the left are safe. Then they add a filter on the right-hand table in the WHERE clause — `WHERE o.status = 'paid'` — and the unmatched rows silently disappear again. The reason: the join runs first and fills the right-hand columns with NULL for unmatched rows, then WHERE tests those NULLs, and a NULL comparison is never true, so those rows are thrown away. That LEFT JOIN just quietly became an INNER JOIN. Conditions that describe *which partner to pair with* belong in ON; conditions that describe *which final rows to keep* belong in WHERE — and for an outer join those are genuinely different places. A second, related error: thinking the join type controls how many rows come back. It only controls the fate of unmatched rows. Duplicates come from the data, not from the keyword.",
    inTools:
      "Every tool exposes joins in two places: hand-written SQL, and a visual builder. DBeaver: type a join in the SQL Editor and Ctrl+Space completes the ON clause from the foreign key; in the Data Editor a foreign-key column shows a small arrow that navigates to the parent row (a one-row join), and the ER Diagram tab draws the relationships you would join on. DataGrip: the same FK-aware completion after JOIN, plus Ctrl+B on a foreign-key column to jump to the referenced table, and a database diagram (Ctrl+Alt+Shift+U) showing which columns link. pgAdmin: the ERD Tool lets you drag a link between two tables and pick the join type from the relationship's properties, then \"Generate SQL\" writes the query; day to day you write joins in the Query Tool. DbSchema: the visual Query Builder lets you drop tables onto a canvas and choose INNER / LEFT / RIGHT per relation from a dropdown, generating the SQL live. Valentina Studio: the Diagram editor shows relations, and its query editor gives FK-based completion. Wherever you see the words \"cardinality\", \"1:N\", or a crow's-foot line in a diagram, that line is telling you the join condition to use and warning you where fan-out duplicates will come from.",
  },
  {
    id: "transactions-and-acid",
    title: "Transactions and ACID from Zero",
    icon: "ShieldCheck",
    summary:
      "A transaction is a way of telling the database \"treat these several changes as one single change — either all of them happen, or none of them do, and nobody else sees a half-finished version in between.\"",
    sections: [
      {
        heading: "The problem: two half-done changes",
        body:
          "A statement is one command you send the database, like a single UPDATE. Real work almost never fits in one statement: moving $100 between two bank accounts means subtracting from one row and adding to another, which is two statements. If the machine loses power between them, the money has vanished — one row changed, the other did not. A transaction is a bracket you put around a group of statements so the database treats them as one indivisible unit of work; you open it with BEGIN, and you close it either with COMMIT (make it real and permanent) or ROLLBACK (throw it all away as if it never happened). Most database tools run in autocommit mode by default, which means every single statement is silently wrapped in its own transaction and committed instantly — that is why beginners can use a database for years without ever typing BEGIN.",
        example:
          "BEGIN;\n  UPDATE accounts SET balance = balance - 100 WHERE id = 1;\n  UPDATE accounts SET balance = balance + 100 WHERE id = 2;\nCOMMIT;   -- both happen, or (on ROLLBACK / crash) neither does",
      },
      {
        heading: "A and D: atomicity and durability",
        body:
          "Atomicity is the all-or-nothing promise: the database guarantees that other people and future queries will never see a state where the first UPDATE landed and the second did not. If your connection drops, your program crashes, or the server loses power mid-transaction, the database undoes the partial work on its own during restart recovery. Durability is the opposite-facing promise: once COMMIT returns successfully, that data survives a power cut, even though the change may still only exist in memory in the table files. Databases keep both promises with a write-ahead log (WAL) — before touching the actual table data, the engine appends a description of the change to a sequential log file and forces that log to disk at COMMIT. On restart the engine replays the log to finish committed transactions and rewinds anything that never committed, which is exactly atomicity and durability falling out of one mechanism.",
        example:
          "-- Nothing is durable until COMMIT returns.\nBEGIN;\n  INSERT INTO orders(id, total) VALUES (77, 250);\n-- power cut here => order 77 never existed\nCOMMIT;   -- returns only after the log hit disk",
      },
      {
        heading: "C: the letter that promises less than it sounds like",
        body:
          "Consistency does not mean \"the database keeps your data sensible.\" It means the database will refuse to commit a transaction that leaves the data violating a rule you explicitly declared — a NOT NULL (this column may never be empty), a UNIQUE or PRIMARY KEY (no two rows may share this value), a FOREIGN KEY (this value must exist in another table), or a CHECK (an arbitrary condition on a row). If a rule breaks mid-transaction, the statement errors and, when you roll back, the whole unit disappears. The database knows absolutely nothing about rules you kept only in your application code or in your head, such as \"an order total must equal the sum of its lines.\" So consistency is really a partnership: the engine enforces every constraint you wrote down, and silently permits every business rule you did not.",
        example:
          "ALTER TABLE accounts ADD CONSTRAINT positive_balance\n  CHECK (balance >= 0);\n\nBEGIN;\n  UPDATE accounts SET balance = balance - 100 WHERE id = 1; -- had 40\n-- ERROR: new row violates check constraint \"positive_balance\"\nROLLBACK;",
      },
      {
        heading: "I: isolation, and the three anomalies it is named after",
        body:
          "Isolation is about what happens when two transactions run at the same time and touch the same rows; perfect isolation means each one behaves as if it were alone on the server. Weaker isolation lets specific, named failures leak through, and the whole vocabulary exists to describe exactly which ones. A dirty read is reading a row another transaction has changed but not yet committed — data that may be rolled back a moment later and therefore never truly existed. A non-repeatable read is running the same SELECT twice inside your transaction and getting a different value for the same row, because someone else committed an UPDATE in between. A phantom read is running the same SELECT twice and getting a different set of rows — the rows you already read are unchanged, but someone committed an INSERT (or DELETE) that matches your WHERE clause, so a new row appears out of nowhere.",
        example:
          "-- Non-repeatable read (session A) vs. a committed update (session B)\nA: BEGIN;\nA: SELECT balance FROM accounts WHERE id = 1;   -->  500\nB: UPDATE accounts SET balance = 900 WHERE id = 1;  COMMIT;\nA: SELECT balance FROM accounts WHERE id = 1;   -->  900  (!)\nA: COMMIT;",
      },
      {
        heading: "Isolation levels: a menu of what you agree to tolerate",
        body:
          "An isolation level is a dial you set per transaction (or per connection) that says which of those anomalies you are willing to live with in exchange for speed. READ UNCOMMITTED allows all three, including dirty reads, and is essentially never worth using. READ COMMITTED forbids dirty reads only — you always read committed data, but a re-read can still change; this is the default in PostgreSQL, Oracle and SQL Server. REPEATABLE READ additionally freezes the rows you have already read so a second SELECT of the same row returns the same value; it is the default in MySQL/InnoDB, and PostgreSQL's implementation happens to block phantoms too. SERIALIZABLE forbids all three and guarantees the final result is identical to some order of running the transactions one after another — the strongest and the slowest, and under it the database may abort your transaction with a serialization error that your code is expected to catch and retry.",
        example:
          "-- Level        Dirty read  Non-repeatable  Phantom\n-- READ UNCOMMITTED   yes        yes           yes\n-- READ COMMITTED     no         yes           yes\n-- REPEATABLE READ    no         no            yes*\n-- SERIALIZABLE       no         no            no\n-- (*PostgreSQL and MySQL/InnoDB block phantoms here too)\n\nBEGIN ISOLATION LEVEL SERIALIZABLE;   -- PostgreSQL syntax",
      },
      {
        heading: "How it is actually enforced: locks and snapshots",
        body:
          "A lock is a claim a transaction puts on a row (or a whole table) and holds until it commits or rolls back. A shared lock lets several readers hold it at once but blocks writers; an exclusive lock, taken automatically by any UPDATE or DELETE, allows nobody else in — so a second transaction touching that row simply waits, which you observe as a query that hangs. Because pure locking makes readers block writers, PostgreSQL, Oracle and MySQL/InnoDB instead use MVCC (multi-version concurrency control): every write leaves the old version of the row in place, and each transaction reads from a consistent snapshot taken at its start, so readers never block writers and never wait. MVCC gives you the read anomalies for free but does not protect a read-then-write sequence in your own code, which is why you ask for a lock explicitly with SELECT ... FOR UPDATE when you intend to modify what you just read.",
        example:
          "-- Unsafe: two sessions can both read 500 and both write 400 (lost update)\nSELECT balance FROM accounts WHERE id = 1;   -- app computes 500 - 100\nUPDATE accounts SET balance = 400 WHERE id = 1;\n\n-- Safe: lock the row for the rest of the transaction\nBEGIN;\n  SELECT balance FROM accounts WHERE id = 1 FOR UPDATE;\n  UPDATE accounts SET balance = balance - 100 WHERE id = 1;\nCOMMIT;",
      },
      {
        heading: "Deadlocks: the ordinary failure you must write code for",
        body:
          "A deadlock happens when transaction A holds a lock that B is waiting for while B holds a lock that A is waiting for — a cycle in which neither can ever proceed. The database does not hang forever: a background deadlock detector notices the cycle, picks one transaction as the victim, kills it with an error (PostgreSQL SQLSTATE 40P01, MySQL error 1213), and lets the other finish. So a deadlock is not corruption and not a bug in the engine — it is a normal, expected outcome of concurrency, and the correct response is for your application to catch that error and simply run the whole transaction again. You make them rare by always touching rows in the same order across your codebase (for example, always lock the lower account id first), by keeping transactions short so locks are held briefly, and by never leaving a transaction open while waiting for a human or a network call.",
        example:
          "A: BEGIN; UPDATE accounts SET ... WHERE id = 1;   -- A locks row 1\nB: BEGIN; UPDATE accounts SET ... WHERE id = 2;   -- B locks row 2\nA:        UPDATE accounts SET ... WHERE id = 2;   -- A waits on B\nB:        UPDATE accounts SET ... WHERE id = 1;   -- cycle!\n-- ERROR: deadlock detected  => one side is rolled back; retry it",
      },
    ],
    misconception:
      "Beginners assume that because the database is \"ACID\", concurrent work is automatically safe — so a SELECT followed by an UPDATE in application code must be protected. It is not. Every mainstream engine ships at READ COMMITTED (PostgreSQL, Oracle, SQL Server) or REPEATABLE READ (MySQL/InnoDB), never SERIALIZABLE, and READ COMMITTED openly permits non-repeatable reads, phantoms, and lost updates: two users can both read a balance of 500, both subtract 100, and both write 400, so one subtraction silently disappears with no error anywhere. Safety at the default level is something you ask for explicitly — do the arithmetic inside one atomic statement (SET balance = balance - 100), or take a lock with SELECT ... FOR UPDATE, or run at SERIALIZABLE and retry on serialization failures. A second, quieter version of the same mistake: the C in ACID does not mean the data is \"correct\", only that constraints you actually declared are not violated.",
    inTools:
      "Every SQL tool exposes the same three things: an autocommit switch, Commit/Rollback buttons, and an isolation-level setting. DBeaver puts a Commit / Rollback pair and an Auto/Manual commit dropdown directly on the SQL editor toolbar (in Manual mode a \"Transaction log\" viewer lists your uncommitted statements), and the level lives in Edit Connection > Initialization > \"Default transaction isolation\". DataGrip has a Tx dropdown in the console toolbar for Auto/Manual plus the same isolation choice under Data Source Properties > Options > \"Transaction isolation\"; its Database Tools also surface active sessions and locks. pgAdmin's Query Tool keeps \"Auto commit\" and \"Auto rollback\" toggles in the editor's gear/settings menu, and the Dashboard tab has a Sessions panel where a blocking PID and its wait event tell you exactly which transaction is holding the lock (the same data as pg_stat_activity and pg_locks). DbSchema runs generated DDL/DML scripts inside a transaction and shows commit/rollback controls in its SQL editor, and Valentina Studio's SQL Editor offers explicit Begin/Commit/Rollback buttons with the isolation level set per connection. Whenever a query in any of these tools appears to hang forever, the near-certain cause is an open transaction elsewhere holding a lock — including one you left open in another tab of the same tool.",
  },
  {
    id: "normalization-1nf-2nf-3nf",
    title: "Normalization: 1NF, 2NF, 3NF — and When to Break Them",
    icon: "Split",
    summary:
      "Normalization is the habit of storing every fact in exactly one place, so that changing it means changing one row instead of hunting for copies you might miss.",
    sections: [
      {
        heading: "Start with one table that looks perfectly reasonable",
        body:
          "A **table** is a grid: each **row** is one record, each **column** is one named piece of information, and a **cell** is where a row and column meet. Imagine a shop that tracks its orders in a single table called `orders_raw`, with one row per order. It holds the order date, who bought it, where they live, and what they bought. Nothing about it is obviously broken — you can read it, you can query it, and for the first fifty orders it works fine. The problems in it are invisible until someone tries to *change* something.",
        example:
          "orders_raw\n\norder_id | order_date | cust_email  | cust_name | cust_city | city_country | products              | qty\n---------+------------+-------------+-----------+-----------+--------------+-----------------------+-----\n1001     | 2026-03-01 | ana@x.com   | Ana Ruiz  | Lisbon    | Portugal     | \"Widget, Bolt\"        | 2,10\n1002     | 2026-03-02 | ana@x.com   | Ana Ruiz  | Lisbon    | Portugal     | \"Widget\"              | 1\n1003     | 2026-03-02 | bo@y.com    | Bo Chen   | Lisbon    | Portugal     | \"Bolt, Widget, Clamp\" | 4,1,1",
      },
      {
        heading: "The real cost: three ways the table lies to you",
        body:
          "Ana's name and city appear on every order she has ever placed, so the single fact \"Ana lives in Lisbon\" is physically stored many times. When Ana moves to Porto you must update every one of her rows, and if your `UPDATE` misses even one — a typo in the `WHERE` clause, a row added while you worked — the database now claims she lives in two cities at once; this is an **update anomaly**. You also cannot record a brand-new customer who has not ordered yet, because there is no row to put her in without inventing a fake order; this is an **insert anomaly**. And if you delete order 1003 because it was cancelled, you silently destroy the only record that Bo Chen exists at all; this is a **delete anomaly**. Normalization is the systematic cure for these three, and nothing else — it is a correctness technique, not a storage trick.",
        example:
          "-- Ana moves to Porto. Every copy must change, or the data contradicts itself.\nUPDATE orders_raw SET cust_city = 'Porto' WHERE cust_name = 'Ana Ruiz';\n-- Misses any row spelled 'Ana  Ruiz' or 'ana ruiz'. Now she lives in two cities.",
      },
      {
        heading: "First Normal Form: one value per cell",
        body:
          "A table is in **First Normal Form (1NF)** when every cell holds exactly one indivisible value — no comma-separated lists, no `products` and `products2` columns, no repeating groups. The `products` and `qty` cells above break this badly: they hold three products and three quantities packed into text, so the database cannot filter, join, sum, or type-check any of it, and `WHERE products = 'Widget'` misses every order that also bought a Bolt. The fix is to give each item its own row, moving the repeated group *down* into rows instead of *across* inside a cell. That turns 3 order rows into 6 line rows, and the thing that uniquely identifies a row is now the pair `(order_id, product_sku)` — two columns together. This is the only normal form that changes the *shape* of the data rather than which table it lives in.",
        example:
          "order_lines  -- 1NF: one product per row\n\norder_id | product_sku | product_name | unit_price | qty | order_date | cust_email\n---------+-------------+--------------+------------+-----+------------+-----------\n1001     | WDG-1       | Widget       | 9.50       | 2   | 2026-03-01 | ana@x.com\n1001     | BLT-2       | Bolt         | 0.40       | 10  | 2026-03-01 | ana@x.com\n1002     | WDG-1       | Widget       | 9.50       | 1   | 2026-03-02 | ana@x.com",
      },
      {
        heading: "The vocabulary you need next: keys and dependencies",
        body:
          "A **primary key** is the column, or set of columns, whose value is unique for every row and therefore names that row unambiguously — `order_id` for an order, `(order_id, product_sku)` for an order line. A key made of two or more columns is a **composite key**. A **functional dependency**, written `A → B`, means \"if you tell me A, I can tell you B, and there is only one possible answer\": `product_sku → product_name`, because a given SKU has exactly one name. Every remaining normal form is one rule about which dependencies are allowed to live in a table, and the rule is always the same sentence in different clothing — **every non-key column must be a fact about the whole key, and nothing but the key.** Once you can spot dependencies, 2NF and 3NF stop being rules to memorize and become things you simply see.",
        example:
          "In order_lines the dependencies are:\n  (order_id, product_sku) -> qty          <- needs BOTH parts. Correct.\n  product_sku             -> product_name <- needs only HALF the key. Problem (2NF).\n  order_id                -> order_date   <- needs only HALF the key. Problem (2NF).\n  cust_email              -> cust_city    <- not part of the key at all. Problem (3NF).",
      },
      {
        heading: "Second Normal Form: nothing may depend on part of the key",
        body:
          "A table is in **Second Normal Form** when it is in 1NF *and* every non-key column depends on the entire primary key, not on just a piece of it — a violation of this is called a **partial dependency**, and it can only occur when the key is composite. In `order_lines`, `qty` genuinely needs both halves of `(order_id, product_sku)`, so it belongs. But `product_name` and `unit_price` are determined by `product_sku` alone, and `order_date` and `cust_email` are determined by `order_id` alone, so both groups are riding in a table where they do not belong. The fix is mechanical: each partial dependency becomes its own table keyed by the column it actually depends on, and the original table keeps only the columns that need the full key plus the keys pointing outward. Those outward-pointing columns become **foreign keys** — a column whose values are required to exist in another table's primary key, which is how the database enforces that the pieces still fit together.",
        example:
          "-- three tables now, each keyed by what its columns actually depend on\nCREATE TABLE products (\n  product_sku  TEXT PRIMARY KEY,\n  product_name TEXT NOT NULL,\n  price        NUMERIC NOT NULL);\n\nCREATE TABLE orders (\n  order_id   INTEGER PRIMARY KEY,\n  order_date DATE NOT NULL,\n  cust_email TEXT NOT NULL,\n  cust_name  TEXT, cust_city TEXT, city_country TEXT);  -- still wrong, see 3NF\n\nCREATE TABLE order_lines (\n  order_id    INTEGER REFERENCES orders(order_id),\n  product_sku TEXT    REFERENCES products(product_sku),\n  qty         INTEGER NOT NULL,\n  unit_price  NUMERIC NOT NULL,       -- price PAID, a different fact from products.price\n  PRIMARY KEY (order_id, product_sku));",
      },
      {
        heading: "Third Normal Form: no fact about another non-key fact",
        body:
          "A table is in **Third Normal Form** when it is in 2NF *and* no non-key column is determined by another non-key column — that indirect chain is a **transitive dependency**, `key → A → B`. Look at `orders`: its key is `order_id`, but `cust_name` and `cust_city` are really facts about `cust_email`, which is itself just an ordinary column; the order does not have a city, the *customer* does. So `orders` still repeats Ana's name and city on every order and still has every anomaly we started with, even though it passed 1NF and 2NF. Extract the chain into a `customers` table keyed by the customer, leave a foreign key behind, and the anomalies vanish: Ana's move is now a one-row `UPDATE`, a new customer can exist before her first order, and deleting an order cannot erase a person. `city_country` is the same pattern one level deeper — country is a fact about city, not about the customer — so a strict 3NF design lifts it into a `cities` table too.",
        example:
          "CREATE TABLE cities (\n  city    TEXT PRIMARY KEY,\n  country TEXT NOT NULL);\n\nCREATE TABLE customers (\n  cust_email TEXT PRIMARY KEY,\n  cust_name  TEXT NOT NULL,\n  city       TEXT REFERENCES cities(city));\n\nCREATE TABLE orders (\n  order_id   INTEGER PRIMARY KEY,\n  order_date DATE NOT NULL,\n  cust_email TEXT NOT NULL REFERENCES customers(cust_email));\n\n-- Ana moves. One row. Nothing can drift.\nUPDATE customers SET city = 'Porto' WHERE cust_email = 'ana@x.com';",
      },
      {
        heading: "When denormalizing is the right call",
        body:
          "**Denormalization** means deliberately storing a fact in more than one place to make reads faster, accepting that you now own the job of keeping the copies in sync. It is the right call when four things are true at once: reads vastly outnumber writes, you have *measured* that the joins are the actual bottleneck, the duplicated value changes rarely or never, and you have a concrete mechanism — a trigger, a materialized view, a scheduled rebuild — that refreshes the copy. The classic legitimate cases are analytics warehouses, where a **star schema** flattens dimensions on purpose because the data is rebuilt nightly and never edited in place; counter caches like `posts.comment_count`, maintained by a trigger so a feed page does not run a `COUNT(*)` per post; and a **materialized view**, a stored, refreshable result of a query, which is denormalization the database itself agrees to maintain for you. What is *not* denormalization is worth repeating: `order_lines.unit_price` is a historical fact, not a copy of `products.price`, and normalizing it away would rewrite history every time you changed a price. Normalize first, denormalize second, with a number in hand — the reverse order is how you get a schema that is both slow and wrong.",
        example:
          "-- Legitimate denormalization: the copy is maintained, not hand-typed.\nCREATE MATERIALIZED VIEW daily_sales AS\nSELECT o.order_date, c.city, SUM(l.qty * l.unit_price) AS revenue\nFROM order_lines l\nJOIN orders o    ON o.order_id = l.order_id\nJOIN customers c ON c.cust_email = o.cust_email\nGROUP BY o.order_date, c.city;\n\nREFRESH MATERIALIZED VIEW daily_sales;  -- the sync mechanism, in writing",
      },
    ],
    misconception:
      "Beginners think normalization is about saving disk space by not repeating text, and that \"more tables = more normalized = better.\" Both are wrong. Disk is cheap; the reason to avoid repeating a fact is that repeated copies drift apart, and a database with two different spellings of one customer's email has no way to tell you which one is true. And normalization is not about table count — it is about where each fact *depends*. Splitting a table that has no partial or transitive dependency in it gains you nothing and costs you a join. The reverse trap is just as common: storing the unit price on an order line *looks* like duplicating the product's price, but it is not duplication at all. The product's `price` is \"what we charge today\"; the order line's `unit_price` is \"what this customer actually paid on 3 March.\" Those are two different facts that happen to be equal for a while, and a normalized design stores both.",
    inTools:
      "None of these tools has a \"normalize\" button — normalization is a decision you make and then express through keys and foreign keys, which is exactly what the tools do show. In **DBeaver**, open a table and use the **Properties → Columns / Constraints / Foreign Keys** tabs to see the primary key and the links that hold a decomposed design together; the **ER Diagram** tab on a schema node draws the result, and a table with no foreign keys arriving or leaving is usually the un-normalized one. In **DataGrip**, `F6` (Modify Table) is where you add or change a primary key and foreign keys, and **Diagrams → Show Visualization** (`Ctrl+Alt+Shift+U`) renders the dependency picture; DataGrip also warns about foreign key columns with no index, a common cost of splitting tables. In **pgAdmin**, right-click a table → **Properties** exposes **Columns**, **Constraints**, **Primary Key** and **Foreign Key** tabs, and right-click a database → **ERD For Database** produces the diagram. **DbSchema** is the most design-oriented of the group: it reverse-engineers a schema into layouts and lets you declare *virtual foreign keys* — relationships you know exist even when the database has no constraint for them, which is how you document a normalized design sitting on top of a schema that never enforced it. **Valentina Studio** keeps the same ideas in its table editor's **Fields / Indexes / Foreign Keys** tabs plus a diagram editor. Across all five, the workflow is identical: create the new table, add its primary key, copy the distinct rows across, add the foreign key, then drop the old columns.",
  },
  {
    id: "how-a-query-runs",
    title: "How a Query Actually Runs",
    icon: "Route",
    summary:
      "When you run a query, the database first understands your text, then invents a step-by-step strategy for getting the answer, then executes that strategy — and almost every \"slow query\" is really a bad strategy that read far more rows than it needed to.",
    sections: [
      {
        heading: "SQL tells the database what you want, not how to get it",
        body:
          "SQL is a declarative language, which means you describe the result you want and the database decides how to produce it. Nothing in your query is an instruction about order of operations — writing the `orders` table first does not mean `orders` is read first, and the `WHERE` clause on line four is not applied fourth. The component that makes these decisions is called the query optimizer (also called the planner): a piece of the database whose entire job is to invent a strategy for your query. That strategy is called the execution plan, or just \"the plan.\" So the text on your screen is a specification, and the plan is the actual program the database wrote to satisfy it.",
        example:
          "-- These two queries are written differently but a planner\n-- can legally produce the identical plan for both:\n\nSELECT c.name\nFROM customers c JOIN orders o ON o.customer_id = c.id\nWHERE o.total > 500;\n\nSELECT c.name\nFROM orders o JOIN customers c ON c.id = o.customer_id\nWHERE o.total > 500;\n\n-- Which table gets read first is the planner's choice, not yours.",
      },
      {
        heading: "The three stages: parse, plan, execute",
        body:
          "First comes parsing: the database reads your text and turns it into a tree structure, catching syntax errors like a missing comma — at this stage it does not know or care whether your tables exist. Next comes binding and planning: the database looks up every name you used in its catalog (the internal tables describing your schema), confirms the columns exist and the types make sense, then generates several candidate strategies and estimates the cost of each one. Cost is a made-up unit representing predicted work — mostly disk pages read and rows processed — not milliseconds, so a cost of 4200 means \"this is 42x more work than a cost of 100,\" nothing more. The cheapest candidate wins and is handed to the executor, which actually runs it and streams rows back to you. Some engines (SQL Server, Oracle, MySQL with prepared statements) cache the chosen plan and reuse it for later runs of the same query shape, which is why a query can be fast for weeks and then suddenly turn slow without anyone changing a line of code.",
        example:
          "-- Ask for the plan without running the query:\nEXPLAIN SELECT * FROM orders WHERE customer_id = 42;\n\n-- Ask for the plan AND actually run it, reporting real timings:\nEXPLAIN ANALYZE SELECT * FROM orders WHERE customer_id = 42;\n\n-- MySQL:      EXPLAIN ANALYZE SELECT ...\n-- SQL Server: SET STATISTICS PROFILE ON, or \"Include Actual Execution Plan\"\n-- Oracle:     EXPLAIN PLAN FOR ... ; then SELECT * FROM TABLE(DBMS_XPLAN.DISPLAY);",
      },
      {
        heading: "Scan versus seek: the choice the planner keeps making",
        body:
          "A table's rows live in a pile of disk pages with no useful order; reading the whole pile start to finish is a sequential scan (SQL Server calls it a table scan or clustered index scan). An index is a separate, sorted structure — think of the index at the back of a book — that maps a column value to the location of the matching rows, so the database can jump straight to `customer_id = 42` instead of reading everything; that jump is a seek (Postgres calls it an index scan, Oracle an index range scan). The catch is that most indexes only store the indexed column plus a pointer, so after the seek the database must go fetch each full row from the table — a second random jump per row, called a bookmark lookup, key lookup, or heap fetch. That per-row cost is why the planner switches to a plain scan once your query needs more than a small slice of the table, often somewhere around 5–20% of rows. If the index happens to contain every column your query mentions, the lookup step disappears entirely and you get a covering index (Postgres: index-only scan), which is the fastest shape available.",
        example:
          "-- 5,000,000 orders, 40,000 distinct customers.\n\nWHERE customer_id = 42        -- ~125 rows -> seek wins easily\nWHERE total > 0               -- ~5,000,000 rows -> scan wins; an index here\n                              --   would mean 5M random jumps instead of one\n                              --   straight read. The planner will refuse it.",
      },
      {
        heading: "Reading a plan tree",
        body:
          "A plan is a tree of operators, printed with the outermost step at the top and its inputs indented beneath it — so you read it inside-out and bottom-up, exactly the opposite of normal reading order. Each node consumes rows from its children and hands its own rows upward: the leaves touch tables and indexes, and the root produces your result set. Every node is annotated with an estimated row count and cost, and when you use `EXPLAIN ANALYZE` (or \"actual execution plan\") it also carries the real measurements: actual rows, actual time, and `loops`, the number of times that node was executed. Two traps make plans confusing at first: the reported time on a parent node is cumulative, meaning it already includes all of its children's time, and the per-node time on a repeated node is usually the average of one loop — so a node showing 0.8 ms with `loops=90000` is really 72 seconds of work. Find the node where the cumulative time jumps sharply relative to its children, and that is where the real work is happening.",
        example:
          "Nested Loop  (cost=0.4..820000 rows=1  actual time=0.1..71980 ms rows=90000 loops=1)\n  ->  Seq Scan on orders o     (actual time=0.02..410 ms rows=90000 loops=1)\n  ->  Index Scan on customers  (actual time=0.79..0.79 ms rows=1 loops=90000)\n                                                              ^^^^^^^^^^^^\n-- 0.79 ms looks harmless until you multiply it by 90,000 loops = ~71 seconds.",
      },
      {
        heading: "Estimates versus reality",
        body:
          "To cost its candidate plans, the planner does not look at your data — it looks at statistics, a small precomputed summary of each table (row count, how many distinct values a column has, a histogram of value distribution) refreshed periodically by a job or by commands like `ANALYZE` and `UPDATE STATISTICS`. If those statistics are stale or the planner's assumptions are wrong, it will confidently estimate 1 row where 480,000 exist, and every downstream decision inherits that error. The classic consequence is join algorithm choice: a nested loop join (for each row on the left, go look up matches on the right) is excellent for a handful of rows and catastrophic for hundreds of thousands, whereas a hash join (build a lookup table of one side in memory, then stream the other side past it) is the reverse. So comparing estimated rows against actual rows at every node is the single highest-value habit in plan reading. A gap of 2x is noise; a gap of 1000x tells you the planner was solving a different problem than the one your data poses.",
        example:
          "->  Index Scan on events  (cost=... rows=1)  (actual rows=480000 loops=1)\n                                 ^^^^^^                ^^^^^^^^^^^^\n-- Estimated 1, found 480,000. The planner picked a nested loop because it\n-- expected one row. First move: refresh statistics, then re-read the plan.\nANALYZE events;   -- Postgres\n-- SQL Server: UPDATE STATISTICS events;   MySQL: ANALYZE TABLE events;",
      },
      {
        heading: "What actually makes a query slow",
        body:
          "Almost all slowness reduces to one of five causes, and they are worth memorizing because they cover the overwhelming majority of real cases. One: the plan touches far more rows than it returns, because no usable index exists or because the filter is written in a way an index cannot use — a predicate wrapped in a function, a leading wildcard, or a hidden type conversion is called non-sargable and silently disables the index. Two: per-row repeated work, either a nested loop over a large input inside the database or an application looping and issuing one query per result row, known as the N+1 problem. Three: a sort, hash, or grouping step too large for its memory budget, which spills to disk and turns a fast in-memory operation into slow file I/O. Four: moving more data than needed — `SELECT *` pulling wide text columns you never display, or no `LIMIT` on an exploratory query. Five, and easy to miss: the query is not computing slowly at all, it is waiting — blocked on a lock held by another transaction, or queued behind saturated disk or CPU, in which case the plan is innocent and no amount of indexing will help.",
        example:
          "-- Non-sargable: the function hides the column from the index\nWHERE YEAR(created_at) = 2024\n\n-- Sargable rewrite: a plain range the index can seek on\nWHERE created_at >= '2024-01-01' AND created_at < '2025-01-01'\n\n-- Same rows, same answer. Often the difference between 4 s and 4 ms.",
      },
      {
        heading: "The order in which to investigate",
        body:
          "Investigate in a fixed order, because the discipline is what prevents you from guessing. First, measure and reproduce: confirm the query is genuinely slow and slow consistently — if it is fast alone and slow only under load, you are looking at locking or resource contention, not the plan. Second, capture the plan with actual row counts on the real parameter values, since a query that is fast for `customer_id = 42` can be slow for a customer with a million orders. Third, find the single most expensive node by working from the leaves upward, and check its estimated-versus-actual row gap, which separates a statistics problem from a query-shape problem. Fourth, ask the one diagnostic question — \"why is this node reading so many rows?\" — and only then change something, one change at a time, re-measuring after each. The temptation is to skip straight to adding an index; resist it, because an index added without a plan to justify it slows every write, may not be chosen by the planner at all, and hides the real cause.",
        example:
          "1. Reproduce and time it. Slow always, or only under load?  (load -> locks/IO)\n2. Get the plan WITH actual rows, on real parameter values.\n3. Read leaves upward. Find where cumulative time jumps.  (watch `loops`)\n4. At that node: estimated rows vs actual rows.\n     huge gap  -> refresh statistics, then re-plan\n     no gap    -> the plan is honest; the query shape or index is the problem\n5. Ask: why so many rows? Non-sargable filter? Missing index? Bad join order?\n6. One change. Re-measure. Repeat.\n\n-- Never start at step 6.",
      },
    ],
    misconception:
      "Beginners believe a \"full table scan\" is always the bug and that adding an index always fixes it. Both halves are wrong. Reading an entire table is the *correct* choice when the query needs a large share of its rows — sequential reading is fast and predictable, while jumping through an index to fetch 400,000 scattered rows one at a time can be many times slower. The signal that something is wrong is not the word \"scan\"; it is the ratio between rows the plan touched and rows the query returned. A scan that reads 5,000,000 rows to return 5,000,000 rows is doing exactly the right amount of work. A plan that reads 5,000,000 rows to return 12 is the one to investigate — and it might be a *scan* or a badly chosen *index* that got you there.",
    inTools:
      "DBeaver: open a SQL editor, put the cursor in the statement and press Ctrl+Shift+E (or right-click > Execute > Explain Execution Plan); the plan appears as an expandable tree in the \"Execution plan\" tab at the bottom of the editor, with cost and row columns, and a \"Statistics\" tab beside it for timings. DataGrip: right-click the statement > Explain Plan, or Explain Plan (Raw) for the database's own text output, or Explain Analyze to run it and get real row counts; the result opens as a plan tree in the Services/results pane, and the diagram toggle renders the same tree as a graph. pgAdmin: in the Query Tool, the Explain button (a play icon with a magnifier, F7) produces a \"Graphical\" plan tab of pictorial nodes you hover for cost and row details, plus \"Analysis\" and \"Statistics\" tabs; the dropdown next to it holds the Analyze, Buffers, and Timing toggles that add actual measurements. DbSchema and Valentina Studio both expose it from their SQL editor as an \"Explain\" / \"Query Plan\" action beside Execute, showing the engine's plan output in a results tab. Whatever the button is called, all of them are running the same underlying `EXPLAIN` family of commands, so the reading skills transfer unchanged — and the option worth finding in every one of them is the \"analyze\"/\"actual\" toggle, because an estimate-only plan cannot show you the estimated-versus-actual gap.",
  },
  {
    id: "data-types-and-their-traps",
    title: "Data Types and Their Traps",
    icon: "Binary",
    summary:
      "Every column in a database has a declared type, and that type quietly decides not just how much space a value takes but whether your math is right, whether two words count as equal, and what happens when a value is simply missing.",
    sections: [
      {
        heading: "What a data type actually is",
        body:
          "When you create a table, you have to tell the database what kind of thing each column holds — a whole number, some text, a date. That declaration is called a data type, and it makes three promises at once: how the value is stored in bytes on disk, which values are legal to put there, and how the value behaves when it is compared, sorted, added, or joined. Beginners notice only the first promise, because it is the one measured in megabytes. Almost every expensive database bug in this article comes from the second and third. A useful mental model: a type is a contract about meaning, and the storage size is just its receipt.",
        example:
          "CREATE TABLE payment (\n  id       BIGINT,          -- whole numbers, 8 bytes\n  amount   NUMERIC(12,2),   -- exact decimal, 2 places after the point\n  memo     VARCHAR(200),    -- text, at most 200 characters\n  paid_at  TIMESTAMPTZ,     -- an absolute instant in time\n  is_test  BOOLEAN          -- true / false / unknown\n);",
      },
      {
        heading: "Numbers: why money must never be a float",
        body:
          "Databases offer three families of number. Integers (INT, BIGINT) hold whole numbers exactly. Exact decimals (DECIMAL, also spelled NUMERIC) hold numbers with a fixed number of digits — NUMERIC(12,2) means twelve digits total, of which two sit after the decimal point, so the largest value is 9,999,999,999.99 — and they store those digits exactly, as digits. Floating point types (FLOAT, REAL, DOUBLE PRECISION) store an approximation in binary, which is fast and fine for physics but cannot represent 0.1 exactly, any more than you can write one third exactly in decimal. The error is tiny per row and compounds across a million rows, so a float ledger drifts and stops balancing. The rule professionals follow without discussion: money is DECIMAL/NUMERIC with an explicit scale, or an integer count of minor units (store cents in a BIGINT), never a float.",
        example:
          "SELECT 0.1::float8 + 0.2::float8;    -- 0.30000000000000004\nSELECT 0.1::numeric + 0.2::numeric;  -- 0.3\n\n-- Two ways to be right about money:\namount_dec   NUMERIC(12,2)  -- 1234.56\namount_cents BIGINT         -- 123456",
      },
      {
        heading: "Text: what a length limit really limits",
        body:
          "CHAR(n) is fixed-width text that pads shorter values with trailing spaces; VARCHAR(n) is variable text with a ceiling of n; TEXT (or CLOB) is text with no practical ceiling. In PostgreSQL the three are the same storage machinery and VARCHAR(n) is purely a constraint — a small n buys you no speed, only a rule — whereas in MySQL the width interacts with real index and row-size limits, which is where the folklore of VARCHAR(255) comes from. The dangerous difference is what a database does when you exceed the limit: PostgreSQL and MySQL in strict mode raise an error, but MySQL in non-strict mode silently truncates, so data quietly loses its tail. A second trap is what the number counts — characters or bytes — because one emoji or accented letter can occupy four bytes, and a byte-measured limit will reject a name that looks well within range. Pick the limit you actually mean (an email address maxes out at 320 characters, not 255) and let it be a real business rule rather than a guess.",
        example:
          "-- column defined as VARCHAR(5)\nINSERT INTO t(code) VALUES ('abcdefgh');\n-- PostgreSQL: ERROR: value too long for type character varying(5)\n-- MySQL, non-strict mode: stored as 'abcde', no error, three characters gone",
      },
      {
        heading: "Character sets and collation: the hidden rules behind = and ORDER BY",
        body:
          "A character set (or encoding) decides which characters can exist in a column and how they map to bytes — utf8mb4 in MySQL and UTF8 in PostgreSQL cover every character in Unicode, while MySQL's confusingly named legacy \"utf8\" covers only three-byte characters and mangles emoji and some CJK text. A collation is the separate rule set for comparing and sorting those characters: it decides whether 'Ana' equals 'ana', whether accents matter, and whether 'ä' sorts beside 'a' or after 'z'. This is not cosmetic — indexes are physically built in collation order, so a column's collation determines which queries can use its index, and changing it requires a rebuild. In MySQL, joining two columns with different collations throws \"Illegal mix of collations\" or quietly disables the index; in PostgreSQL, an operating-system library upgrade that changes sort rules can leave existing text indexes subtly wrong until reindexed. Choose utf8mb4 (or UTF8) plus one deliberate collation for the whole database, and only override it per column when you truly need case-sensitivity to differ.",
        example:
          "-- MySQL\nSELECT 'José' = 'jose' COLLATE utf8mb4_0900_ai_ci;  -- 1  (accent- and case-insensitive)\nSELECT 'José' = 'jose' COLLATE utf8mb4_bin;         -- 0  (raw bytes)\n\n-- PostgreSQL: case-insensitive comparison via a non-deterministic ICU collation\nCREATE COLLATION ci (provider = icu, locale = 'und-u-ks-level2', deterministic = false);",
      },
      {
        heading: "Dates and time zones: instants versus wall clocks",
        body:
          "DATE stores a calendar day with no time; TIME stores a clock reading with no day. The important split is between TIMESTAMP WITHOUT TIME ZONE, which is a wall-clock reading with no anchor — \"3pm\", but 3pm where? — and TIMESTAMP WITH TIME ZONE (TIMESTAMPTZ), which is an absolute instant. TIMESTAMPTZ is badly named: it does not store a zone at all, it converts your input to UTC on the way in and renders it in the session's time zone on the way out, which is exactly what you want for \"when did this happen\". MySQL splits the same way with different names — DATETIME is the wall clock, TIMESTAMP is UTC-converted but confined to 1970–2038. Daylight saving makes wall clocks lie: some local times never happen and others happen twice, so store events as instants (TIMESTAMPTZ or UTC), store civil facts like birthdays and contract dates as DATE, and when you need the local meaning of a future appointment, store the instant alongside an IANA zone name such as 'America/New_York'.",
        example:
          "SET TIME ZONE 'America/New_York';\n-- 2026-03-08 02:30 local never existed; the clock jumped 02:00 -> 03:00\nSELECT '2026-03-08 02:30:00'::timestamptz;  -- 2026-03-08 03:30:00-04\n\nSELECT '2026-03-08 02:30:00'::timestamp;   -- 2026-03-08 02:30:00 (no zone, no complaint)",
      },
      {
        heading: "Booleans: the type half the engines do not have",
        body:
          "A boolean is a value that is true or false, and PostgreSQL has a real one — BOOLEAN, which accepts TRUE, FALSE, 't', 'yes', 1 and stores one honest bit of meaning. MySQL does not: BOOLEAN and BOOL are just aliases for TINYINT(1), a small integer, so nothing stops you inserting 7, and 7 is truthy in an IF() yet not equal to TRUE (which is literally the number 1). SQL Server has BIT (0, 1, or NULL, and not a first-class logical value you can hand straight to WHERE), Oracle only gained a real table BOOLEAN in 23ai — older schemas use NUMBER(1) or CHAR(1) with 'Y'/'N' — and SQLite stores 0/1 with no type enforcement whatsoever. The practical defence on any loose engine is a constraint rather than trust: declare it NOT NULL with a DEFAULT and add CHECK (flag IN (0,1)). And remember that a nullable boolean is not two states but three, because NULL means \"we do not know\".",
        example:
          "-- MySQL: BOOL is TINYINT(1)\nINSERT INTO flag(active) VALUES (7);\nSELECT active, active = TRUE, IF(active,'yes','no') FROM flag;\n-- 7 | 0 | yes     <- truthy in IF(), yet not equal to TRUE",
      },
      {
        heading: "NULL: an absence, not a value",
        body:
          "NULL is not zero, not an empty string, and not \"false\" — it means the value is unknown or does not apply, and SQL therefore runs on three-valued logic where every comparison returns TRUE, FALSE, or UNKNOWN. A WHERE clause keeps only rows that evaluate to TRUE, so `WHERE bonus = NULL` returns nothing at all, ever; the correct test is `IS NULL`. The same rule bites hardest inside NOT IN: if the subquery returns even one NULL, every comparison becomes UNKNOWN and the whole query returns zero rows, which looks like \"no matches\" rather than a bug. Aggregates quietly skip NULLs, so AVG over ten rows with three NULLs divides by seven, and COUNT(*) counts rows while COUNT(col) counts non-NULL values. Most engines let a UNIQUE constraint hold many NULLs because two unknowns are not provably equal (SQL Server is the odd one out, allowing only one), so use NOT NULL wherever the business genuinely requires a value, and COALESCE(col, fallback) wherever you need an absence to behave like something concrete.",
        example:
          "SELECT * FROM emp WHERE bonus = NULL;    -- 0 rows, always\nSELECT * FROM emp WHERE bonus IS NULL;   -- the real test\n\n-- returns 0 rows if ANY mgr_id is NULL:\nSELECT * FROM emp WHERE id NOT IN (SELECT mgr_id FROM emp);\n-- safe rewrite:\nSELECT * FROM emp e WHERE NOT EXISTS (SELECT 1 FROM emp m WHERE m.mgr_id = e.id);",
      },
    ],
    misconception:
      "Beginners think a data type is only about storage size — that picking DECIMAL over FLOAT, or VARCHAR(50) over TEXT, is a tidiness question that at worst wastes a few bytes. It is not. The type changes the answers your queries return: FLOAT and DECIMAL give different totals for the same invoices, two different collations disagree about whether 'José' = 'jose', a TIMESTAMP without a time zone can silently shift by hours, and a single NULL in a subquery can make a correct-looking NOT IN filter return zero rows forever. Types are behaviour, not packaging — and the wrong one produces wrong data, not just fat data.",
    inTools:
      "In DBeaver, types live in the table editor's Columns tab — the Data Type dropdown plus separate Length/Precision and Scale boxes (NUMERIC(12,2) is precision 12, scale 2), with Not Null and Default as checkboxes on the same row; NULLs appear in the result grid as a grey italic [NULL] that you can restyle under Preferences > Editors > Data Editor, which is how you tell an empty string from a true absence. DataGrip shows the same thing in the Modify Table dialog (Ctrl/Cmd+F6) with a live DDL preview at the bottom, renders missing values as <null> in the data editor, and flags a foreign key whose column types or collations do not match. pgAdmin exposes it in the table Properties > Columns dialog, where each column has Data type, Length/Precision, Scale, Not NULL and a Collation dropdown, plus a Constraints tab for the CHECK constraints that keep loose boolean columns honest. DbSchema is where cross-engine type mapping becomes visible: it keeps a logical model and shows how one column becomes NUMERIC in PostgreSQL, DECIMAL in MySQL and BOOLEAN versus TINYINT(1) when you switch the target database. Valentina Studio's Field Editor lists Type, Length, Scale, Not NULL and Default side by side, and its Diagram view surfaces type mismatches across relationships. Across all of them, encoding and collation are set at three levels — database, table, column — usually on the database Properties/General page and again per text column, and that inheritance is exactly where a mismatched join collation comes from.",
  },
];
