// Aggregation · Relationships · Design · Operations — the professional half.
//
// Where the Foundations tracks teach the language, these teach the judgement:
// which join answers which question, what normalization is actually for, why a
// transaction is not optional, and how to tell whether a query will be slow
// before it is slow.
//
// Every solutionSql is executed against data/learn.db by test/lessonsSql.test.mjs.

export const advancedLessons = [
  // ── Track: Aggregation ────────────────────────────────────────────────────
  {
    id: 'count-variants',
    track: 'Aggregation',
    title: 'The three different COUNTs',
    concept:
      'COUNT(*) counts rows. COUNT(column) counts rows where that column is not NULL. '
      + 'COUNT(DISTINCT column) counts how many different values appear. They answer three different questions, '
      + 'and picking the wrong one is a quiet way to publish a wrong number: "how many orders" is COUNT(*), '
      + '"how many customers ordered" is COUNT(DISTINCT customer_id).',
    task: 'From orders, return rows (COUNT(*)), customers (distinct customer_id) and statuses (distinct status).',
    solutionSql:
      'SELECT COUNT(*) AS rows, COUNT(DISTINCT customer_id) AS customers, COUNT(DISTINCT status) AS statuses FROM orders;',
    hints: [
      'Three counts in one SELECT, over the orders table.',
      'Two of them need DISTINCT.',
      'SELECT COUNT(*) AS rows, COUNT(DISTINCT customer_id) AS customers, COUNT(DISTINCT status) AS statuses FROM orders;',
    ],
    orderMatters: false,
    whyItMatters: '"Users" and "sessions" differ by exactly this distinction, and executives notice.',
  },
  {
    id: 'argmax-getting-the-row',
    track: 'Aggregation',
    title: 'Getting the row that owns the maximum',
    concept:
      'MAX(total) tells you the largest order value. It does NOT tell you whose order that was — and adding the '
      + 'customer column to the same SELECT is wrong in most databases, because the row it picks is undefined. '
      + 'The reliable way is to sort and take one row, or to compare against a subquery that computes the maximum.',
    task: 'Show the id, customer_id and total of the single largest order.',
    solutionSql: 'SELECT id, customer_id, total FROM orders ORDER BY total DESC LIMIT 1;',
    hints: [
      'You want one row, the biggest.',
      'Sort descending and take the first.',
      'SELECT id, customer_id, total FROM orders ORDER BY total DESC LIMIT 1;',
    ],
    orderMatters: true,
    whyItMatters: '"Which one was the biggest" is a different question from "how big was the biggest".',
  },
  {
    id: 'group-by-multiple-columns',
    track: 'Aggregation',
    title: 'Grouping by two things at once',
    concept:
      'GROUP BY takes a list, and you get one row per unique COMBINATION. Grouping orders by country and status '
      + 'produces a grid: one row for US-pending, one for US-shipped, and so on. The rule that makes GROUP BY click: '
      + 'every column in your SELECT must either be in the GROUP BY, or be wrapped in an aggregate like COUNT or SUM. '
      + 'Anything else has no single value for the group.',
    task: 'Show country, status and a count as orders, for every combination, ordered by country then status.',
    solutionSql:
      'SELECT c.country, o.status, COUNT(*) AS orders\n'
      + 'FROM orders o JOIN customers c ON c.id = o.customer_id\n'
      + 'GROUP BY c.country, o.status ORDER BY c.country, o.status;',
    hints: [
      'Country lives on customers, status on orders — you need the join.',
      'Put both columns in the GROUP BY.',
      'GROUP BY c.country, o.status',
    ],
    orderMatters: true,
    whyItMatters: 'A two-dimensional breakdown is the shape of nearly every management report.',
  },
  {
    id: 'conditional-aggregation',
    track: 'Aggregation',
    title: 'Counting only some rows inside a group',
    concept:
      'Sometimes you want several counts from the same rows: total orders AND cancelled orders, side by side. '
      + 'Running two queries and joining them is the long way. Instead put a CASE inside the aggregate: '
      + 'SUM(CASE WHEN status = \'cancelled\' THEN 1 ELSE 0 END) counts only cancelled ones, while COUNT(*) beside it '
      + 'still counts everything. This is called conditional aggregation, and it turns rows into columns.',
    task: 'Per country show country, orders (all), cancelled, and delivered. Order by orders descending.',
    solutionSql:
      'SELECT c.country, COUNT(*) AS orders,\n'
      + "  SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,\n"
      + "  SUM(CASE WHEN o.status = 'delivered' THEN 1 ELSE 0 END) AS delivered\n"
      + 'FROM orders o JOIN customers c ON c.id = o.customer_id\n'
      + 'GROUP BY c.country ORDER BY orders DESC, c.country;',
    hints: [
      'Keep COUNT(*) for the total.',
      'Add SUM(CASE WHEN ... THEN 1 ELSE 0 END) for each status you want counted.',
      "SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled",
    ],
    orderMatters: true,
    whyItMatters: 'This is how you build a pivot table without leaving SQL.',
  },
  {
    id: 'ratios-and-percentages',
    track: 'Aggregation',
    title: 'Turning counts into percentages',
    concept:
      'A count alone rarely settles an argument — 18 cancelled orders is meaningless without knowing the total. '
      + 'A percentage needs three things: the part, the whole, and a defence against integer division. '
      + 'Multiply by 100.0 (note the decimal point) so the division happens in decimals, then ROUND for readability.',
    task: 'Per country show country, orders, and cancel_pct — cancelled as a percentage of orders, rounded to 1 place.',
    solutionSql:
      'SELECT c.country, COUNT(*) AS orders,\n'
      + "  ROUND(100.0 * SUM(CASE WHEN o.status = 'cancelled' THEN 1 ELSE 0 END) / COUNT(*), 1) AS cancel_pct\n"
      + 'FROM orders o JOIN customers c ON c.id = o.customer_id\n'
      + 'GROUP BY c.country ORDER BY cancel_pct DESC, c.country;',
    hints: [
      'Part over whole, times 100.',
      'Use 100.0, not 100, or integer division rounds it to zero.',
      "ROUND(100.0 * SUM(CASE WHEN o.status='cancelled' THEN 1 ELSE 0 END) / COUNT(*), 1)",
    ],
    orderMatters: true,
    whyItMatters: 'Rates compare fairly across groups of different sizes; raw counts do not.',
  },
  {
    id: 'window-vs-group-by',
    track: 'Aggregation',
    title: 'Keeping the rows AND the total',
    concept:
      'GROUP BY collapses many rows into one, which is exactly the problem when you want each order AND the total '
      + 'for its customer on the same line. A window function computes across a set of rows without collapsing them: '
      + 'SUM(total) OVER (PARTITION BY customer_id) means "the sum for this row\'s customer, on every one of that '
      + "customer's rows\". The OVER clause is what separates it from a normal aggregate.",
    task: 'For orders of customer_id 1, show id, total, and customer_total — the sum of that customer\'s order totals on every row.',
    solutionSql:
      'SELECT id, total, SUM(total) OVER (PARTITION BY customer_id) AS customer_total\n'
      + 'FROM orders WHERE customer_id = 1 ORDER BY id;',
    hints: [
      'The aggregate needs an OVER clause to become a window function.',
      'PARTITION BY customer_id defines the set it sums over.',
      'SUM(total) OVER (PARTITION BY customer_id) AS customer_total',
    ],
    orderMatters: true,
    whyItMatters: '"This row, and how it compares to its group" is the shape of most analytics.',
  },
  {
    id: 'percent-of-total-window',
    track: 'Aggregation',
    title: 'Each row as a share of the whole',
    concept:
      'An empty OVER () means "over every row in the result", which gives you a grand total on every line — and '
      + 'therefore each row as a percentage of it, in a single query with no subquery and no second pass. '
      + 'This is the standard way to build a contribution report.',
    task: 'Show name, price and pct_of_catalogue — each product price as a percentage of the sum of all prices, 2 decimal places, dearest first, top 5.',
    solutionSql:
      'SELECT name, price, ROUND(100.0 * price / SUM(price) OVER (), 2) AS pct_of_catalogue\n'
      + 'FROM products ORDER BY price DESC LIMIT 5;',
    hints: [
      'SUM(price) OVER () is the total across all rows.',
      'Divide each price by it and multiply by 100.0.',
      'ROUND(100.0 * price / SUM(price) OVER (), 2)',
    ],
    orderMatters: true,
    whyItMatters: 'Share-of-total is how you find the few items that account for most of the value.',
  },
  {
    id: 'cte-readability',
    track: 'Aggregation',
    title: 'Naming a step with WITH',
    concept:
      'A nested subquery three levels deep is technically correct and humanly unreadable. WITH (a Common Table '
      + 'Expression, or CTE) lets you name an intermediate result and then use it like a table. The query becomes a '
      + 'series of named steps read top to bottom, which is how people actually think. You can chain several, each '
      + 'referring to the ones before it.',
    task: 'Using a CTE, compute each customer\'s order count, then show name and orders for customers with 4 or more, busiest first.',
    solutionSql:
      'WITH per_customer AS (\n'
      + '  SELECT customer_id, COUNT(*) AS orders FROM orders GROUP BY customer_id\n'
      + ')\n'
      + 'SELECT c.name, p.orders FROM per_customer p JOIN customers c ON c.id = p.customer_id\n'
      + 'WHERE p.orders >= 4 ORDER BY p.orders DESC, c.name;',
    hints: [
      'WITH name AS ( ... ) comes before the SELECT that uses it.',
      'Count orders per customer_id inside the CTE, then join to customers outside it.',
      'WITH per_customer AS (SELECT customer_id, COUNT(*) AS orders FROM orders GROUP BY customer_id) SELECT ...',
    ],
    orderMatters: true,
    whyItMatters: 'The query you can still read in six months is the one worth writing.',
    alsoIn: 'DBeaver, DataGrip and pgAdmin all format and fold CTEs as separate blocks, which is why professionals lean on them.',
  },

  // ── Track: Relationships ──────────────────────────────────────────────────
  {
    id: 'keys-explained',
    track: 'Relationships',
    title: 'Primary keys and foreign keys',
    concept:
      'A primary key is the column that identifies a row uniquely — customers.id. A foreign key is a column that '
      + 'holds another table\'s primary key, creating a link — orders.customer_id says which customer an order '
      + 'belongs to. That pair is the entire mechanism behind relational databases: facts stored once, connected by '
      + 'id. Joining is just following the link.',
    task: 'Show order id, order_date and the customer name for the 5 most recent orders.',
    solutionSql:
      'SELECT o.id, o.order_date, c.name\n'
      + 'FROM orders o JOIN customers c ON c.id = o.customer_id\n'
      + 'ORDER BY o.order_date DESC, o.id DESC LIMIT 5;',
    hints: [
      'The link is orders.customer_id = customers.id.',
      'JOIN customers ON that equality.',
      'FROM orders o JOIN customers c ON c.id = o.customer_id',
    ],
    orderMatters: true,
    whyItMatters: 'Following keys is the single most common thing you will do in SQL.',
  },
  {
    id: 'inner-vs-left-join',
    track: 'Relationships',
    title: 'INNER keeps matches, LEFT keeps everything',
    concept:
      'An INNER JOIN returns only rows that matched on both sides — a customer with no orders disappears entirely. '
      + 'A LEFT JOIN keeps every row from the left table and fills the right side with NULLs when nothing matched. '
      + 'That difference is why a customer count can shrink when somebody adds a join: rows were silently dropped. '
      + 'If you want "everyone, with their data where it exists", you want LEFT.',
    task: 'Show every category name and how many products it has, as products, including categories with none. Order by products descending then name.',
    solutionSql:
      'SELECT c.name, COUNT(p.id) AS products\n'
      + 'FROM categories c LEFT JOIN products p ON p.category_id = c.id\n'
      + 'GROUP BY c.id, c.name ORDER BY products DESC, c.name;',
    hints: [
      'Start FROM categories so they are all kept.',
      'COUNT(p.id), not COUNT(*) — COUNT(*) would count the NULL row as 1.',
      'FROM categories c LEFT JOIN products p ON p.category_id = c.id GROUP BY c.id',
    ],
    orderMatters: true,
    whyItMatters: 'Counting with COUNT(*) after a LEFT JOIN reports 1 instead of 0, a bug that looks like data.',
  },
  {
    id: 'anti-join-not-exists',
    track: 'Relationships',
    title: 'Finding what is missing',
    concept:
      'The hardest questions are about absence: which customers never ordered, which products never sold. '
      + 'NOT EXISTS is the safe way to ask. It takes a subquery that refers back to the outer row, and keeps rows '
      + 'where that subquery finds nothing. Unlike NOT IN, it behaves correctly when NULLs are involved, which is '
      + 'why experienced people reach for it by default.',
    task: 'Show name for customers who have never had a delivered order, alphabetically.',
    solutionSql:
      'SELECT c.name FROM customers c\n'
      + 'WHERE NOT EXISTS (\n'
      + "  SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.status = 'delivered'\n"
      + ')\n'
      + 'ORDER BY c.name;',
    hints: [
      'NOT EXISTS ( SELECT 1 FROM ... WHERE ... ) goes in the WHERE clause.',
      'The subquery must refer to the outer row: o.customer_id = c.id.',
      "WHERE NOT EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.status = 'delivered')",
    ],
    orderMatters: true,
    whyItMatters: 'Churn, gaps and missing records are all absence questions.',
  },
  {
    id: 'self-join',
    track: 'Relationships',
    title: 'Joining a table to itself',
    concept:
      'A table can be joined to itself when rows relate to other rows in the same table — comparing pairs, finding '
      + 'duplicates, walking a hierarchy. The only trick is that you must alias each copy, because otherwise the '
      + 'database cannot tell which side of the join a column refers to. Adding "a.id < b.id" to the condition '
      + 'stops each pair appearing twice, once in each order.',
    task: 'Find pairs of products in the same category, showing category_id, a.name AS product_a, b.name AS product_b, for category 1 only, ordered by both names.',
    solutionSql:
      'SELECT a.category_id, a.name AS product_a, b.name AS product_b\n'
      + 'FROM products a JOIN products b ON b.category_id = a.category_id AND a.id < b.id\n'
      + 'WHERE a.category_id = 1\n'
      + 'ORDER BY product_a, product_b;',
    hints: [
      'Join products to products with two different aliases.',
      'Match on category_id, and use a.id < b.id so each pair appears once.',
      'FROM products a JOIN products b ON b.category_id = a.category_id AND a.id < b.id',
    ],
    orderMatters: true,
    whyItMatters: 'Duplicate detection and org charts are both self joins.',
  },
  {
    id: 'three-table-join',
    track: 'Relationships',
    title: 'Joining across three tables',
    concept:
      'Real questions cross several tables. To connect a customer to the products they bought you must travel: '
      + 'customers → orders → order_items → products. Each JOIN adds one hop, and each needs its own ON. '
      + 'Build it one join at a time and check the row count as you go — a sudden explosion in rows means a join '
      + 'condition is missing and you have accidentally paired everything with everything.',
    task: 'Show customer name, product name and quantity for order_items belonging to order id 1, ordered by product name.',
    solutionSql:
      'SELECT cu.name AS customer, p.name AS product, oi.quantity\n'
      + 'FROM order_items oi\n'
      + 'JOIN orders o ON o.id = oi.order_id\n'
      + 'JOIN customers cu ON cu.id = o.customer_id\n'
      + 'JOIN products p ON p.id = oi.product_id\n'
      + 'WHERE o.id = 1 ORDER BY p.name;',
    hints: [
      'Three hops: order_items to orders, orders to customers, order_items to products.',
      'Every JOIN needs its own ON condition.',
      'FROM order_items oi JOIN orders o ON o.id = oi.order_id JOIN customers cu ON cu.id = o.customer_id JOIN products p ON p.id = oi.product_id',
    ],
    orderMatters: true,
    whyItMatters: 'Any question spanning "who bought what" needs this shape.',
  },
  {
    id: 'set-operations',
    track: 'Relationships',
    title: 'UNION, INTERSECT and EXCEPT',
    concept:
      'Set operations stack result sets vertically instead of joining them side by side. UNION combines and removes '
      + 'duplicates; UNION ALL combines and keeps them (and is faster, because it skips the deduplication). '
      + 'INTERSECT keeps rows appearing in both. EXCEPT keeps rows in the first that are not in the second. '
      + 'All of them require both sides to have the same number of columns, in the same order.',
    task: 'List the cities that appear in customers, EXCEPT those where a cancelled order was placed. Return city, alphabetically.',
    solutionSql:
      'SELECT city FROM customers\n'
      + 'EXCEPT\n'
      + "SELECT c.city FROM customers c JOIN orders o ON o.customer_id = c.id WHERE o.status = 'cancelled'\n"
      + 'ORDER BY city;',
    hints: [
      'Two SELECTs, both returning just a city column.',
      'EXCEPT between them removes the second set from the first.',
      'SELECT city FROM customers EXCEPT SELECT c.city FROM customers c JOIN orders o ON o.customer_id=c.id WHERE o.status=\'cancelled\'',
    ],
    orderMatters: true,
    whyItMatters: 'Reconciling two lists — expected against actual — is an EXCEPT.',
  },

  // ── Track: Design ─────────────────────────────────────────────────────────
  {
    id: 'normalization-first-normal-form',
    track: 'Design',
    title: 'First normal form: one value per box',
    concept:
      'First normal form says each cell holds ONE value, not a list. A "tags" column containing "red,large,sale" '
      + 'breaks it: you cannot index it, cannot join on it, and searching for "red" also matches "redwood". '
      + 'The fix is a separate row per value. This database is already in 1NF — order_items exists precisely so an '
      + 'order can have many products without cramming them into one column.',
    task: 'Show how 1NF pays off: for order 1, show one row per product with product_id and quantity, ordered by product_id.',
    solutionSql: 'SELECT product_id, quantity FROM order_items WHERE order_id = 1 ORDER BY product_id;',
    hints: [
      'order_items already has one row per product per order.',
      'Filter to order_id 1.',
      'SELECT product_id, quantity FROM order_items WHERE order_id = 1 ORDER BY product_id;',
    ],
    orderMatters: true,
    whyItMatters: 'A comma-separated column is the most expensive shortcut in database design.',
  },
  {
    id: 'normalization-third-normal-form',
    track: 'Design',
    title: 'Third normal form: facts belong to their own key',
    concept:
      'Third normal form says every column must depend on the key, the whole key, and nothing but the key. '
      + 'If products stored a category_name instead of a category_id, then renaming a category would mean updating '
      + 'every product — and if you missed one, the database would hold two contradictory answers. Storing the id '
      + 'and keeping the name in categories means the name exists in exactly one place.',
    task: 'Show product name and its category name, proving the join replaces a duplicated column. Return name and category, alphabetically by category then name, top 8.',
    solutionSql:
      'SELECT p.name, c.name AS category\n'
      + 'FROM products p JOIN categories c ON c.id = p.category_id\n'
      + 'ORDER BY category, p.name LIMIT 8;',
    hints: [
      'The category name lives in categories, reached through category_id.',
      'Alias the second name column so both are readable.',
      'SELECT p.name, c.name AS category FROM products p JOIN categories c ON c.id = p.category_id',
    ],
    orderMatters: true,
    whyItMatters: 'Contradictory duplicates are the single most common cause of "the report is wrong".',
  },
  {
    id: 'denormalization-on-purpose',
    track: 'Design',
    title: 'When duplicating data is correct',
    concept:
      'order_items stores unit_price even though products already has a price — which looks like the mistake the '
      + 'last lesson warned about. It is not. A product price changes over time, but an order must forever record '
      + 'what was actually charged. Copying the price at the moment of sale is deliberate: the two columns answer '
      + 'different questions. "Never duplicate" is a rule of thumb, not a law; the real rule is that each column '
      + 'must have exactly one meaning.',
    task: 'Compare the two: show product name, the current price, and the unit_price recorded on order 1, ordered by product name.',
    solutionSql:
      'SELECT p.name, p.price AS current_price, oi.unit_price AS charged_price\n'
      + 'FROM order_items oi JOIN products p ON p.id = oi.product_id\n'
      + 'WHERE oi.order_id = 1 ORDER BY p.name;',
    hints: [
      'Join order_items to products and select both price columns.',
      'Alias them so the difference is visible.',
      'SELECT p.name, p.price AS current_price, oi.unit_price AS charged_price FROM order_items oi JOIN products p ON p.id = oi.product_id WHERE oi.order_id = 1',
    ],
    orderMatters: true,
    whyItMatters: 'An invoice that changes when a price list changes is a legal problem, not just a bug.',
  },
  {
    id: 'constraints-that-protect',
    track: 'Design',
    title: 'Constraints: rules the database enforces',
    concept:
      'Application code can be bypassed; a constraint cannot. NOT NULL demands a value. UNIQUE forbids duplicates. '
      + 'CHECK enforces a rule such as price >= 0. DEFAULT fills a value in when none is given. FOREIGN KEY refuses '
      + 'to point at a row that does not exist. Every one of these turns a class of bug into an error at the moment '
      + 'of the mistake, rather than a wrong number discovered months later.',
    task: 'Create a table orders_audit(id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, note TEXT NOT NULL DEFAULT \'\', amount REAL CHECK(amount >= 0)), then insert one valid row with id 1, order_id 1, note \'ok\', amount 5.0.',
    sandbox: true,
    solutionSql:
      "CREATE TABLE orders_audit (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', amount REAL CHECK(amount >= 0));\n"
      + "INSERT INTO orders_audit (id, order_id, note, amount) VALUES (1, 1, 'ok', 5.0);",
    verifySql: 'SELECT id, order_id, note, amount FROM orders_audit ORDER BY id;',
    hints: [
      'CREATE TABLE first, then INSERT — two statements.',
      'The CHECK goes in brackets right after the column type.',
      "CREATE TABLE orders_audit (id INTEGER PRIMARY KEY, order_id INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', amount REAL CHECK(amount >= 0));",
    ],
    orderMatters: false,
    whyItMatters: 'A constraint is the cheapest test you will ever write, and it never stops running.',
  },
  {
    id: 'indexes-and-their-cost',
    track: 'Design',
    title: 'Indexes: faster reads, slower writes',
    concept:
      'An index is a sorted lookup structure, like the index at the back of a book: instead of reading every page, '
      + 'the database jumps straight to the rows. That can turn a scan of a million rows into a handful of lookups. '
      + 'The cost is real though — every INSERT, UPDATE and DELETE must also update every index, and each index '
      + 'takes disk space. So you index the columns you filter and join on, not every column.',
    task: 'Create an index called ix_orders_status on orders(status), then count orders with status pending as pending_orders.',
    sandbox: true,
    solutionSql:
      'CREATE INDEX ix_orders_status ON orders(status);\n'
      + "SELECT COUNT(*) AS pending_orders FROM orders WHERE status = 'pending';",
    // Grading an index lesson by row count would pass even if no index was made:
    // creating one changes the schema, not the data. So verify the schema.
    verifySql: "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'ix_orders_status';",
    hints: [
      'CREATE INDEX name ON table(column);',
      'Then run the count that would use it.',
      "CREATE INDEX ix_orders_status ON orders(status); SELECT COUNT(*) AS pending_orders FROM orders WHERE status='pending';",
    ],
    orderMatters: false,
    whyItMatters: 'The first fix for a slow query is almost always a missing index on the filter column.',
    alsoIn: 'DBeaver, DataGrip and Valentina all list a table\'s indexes in its properties — this workbench shows them in the Properties rail.',
  },

  // ── Track: Operations ─────────────────────────────────────────────────────
  {
    id: 'transactions-all-or-nothing',
    track: 'Operations',
    title: 'Transactions: all of it, or none of it',
    concept:
      'Moving money means subtracting from one account and adding to another. If the power fails between those two '
      + 'statements, the money has vanished. A transaction makes several statements into one indivisible unit: '
      + 'BEGIN starts it, COMMIT makes everything permanent at once, ROLLBACK throws all of it away. '
      + 'Nothing you do inside is visible to anyone else until you commit.',
    task: 'In one transaction, insert category 7 named \'Garden\' and category 8 named \'Office\', then commit.',
    sandbox: true,
    solutionSql:
      'BEGIN;\n'
      + "INSERT INTO categories (id, name) VALUES (7, 'Garden');\n"
      + "INSERT INTO categories (id, name) VALUES (8, 'Office');\n"
      + 'COMMIT;',
    verifySql: 'SELECT id, name FROM categories ORDER BY id;',
    hints: [
      'BEGIN; then the statements; then COMMIT;',
      'Two INSERTs between them.',
      "BEGIN; INSERT INTO categories (id,name) VALUES (7,'Garden'); INSERT INTO categories (id,name) VALUES (8,'Office'); COMMIT;",
    ],
    orderMatters: false,
    whyItMatters: 'Any operation touching two tables needs a transaction, or it can leave the data half-changed.',
    alsoIn: 'This workbench has manual-commit mode in the data grid (the Txn button), the same idea DataGrip calls Manual Commit.',
  },
  {
    id: 'rollback-undo',
    track: 'Operations',
    title: 'ROLLBACK is the undo button',
    concept:
      'ROLLBACK abandons everything done since BEGIN, as though it never happened. This is not just for errors - '
      + 'it is the safe way to try a dangerous UPDATE: run it inside a transaction, SELECT to see what it did, and '
      + 'then either COMMIT or ROLLBACK. Professionals do this before every bulk update on production data, because '
      + 'the moment you discover the WHERE clause was wrong is usually the moment after you ran it.',
    task: 'Begin a transaction, set every pending order to cancelled, then ROLLBACK so nothing actually changes. The pending count must be unchanged afterwards.',
    sandbox: true,
    solutionSql:
      'BEGIN;\n'
      + "UPDATE orders SET status = 'cancelled' WHERE status = 'pending';\n"
      + 'ROLLBACK;',
    verifySql: "SELECT COUNT(*) AS pending FROM orders WHERE status = 'pending';",
    hints: [
      'BEGIN, then the UPDATE, then ROLLBACK instead of COMMIT.',
      'The verify query should still find every pending order.',
      "BEGIN; UPDATE orders SET status='cancelled' WHERE status='pending'; ROLLBACK;",
    ],
    orderMatters: false,
    whyItMatters: 'Testing a destructive statement inside a transaction is the habit that prevents disasters.',
  },
  {
    id: 'explain-query-plan',
    track: 'Operations',
    title: 'Asking how a query will run',
    concept:
      'Before a query is slow in production, you can ask the database what it intends to do. '
      + 'EXPLAIN QUERY PLAN shows the strategy: "SCAN table" means it will read every row, "SEARCH table USING INDEX" '
      + 'means it will jump straight to them. A SCAN on a big table under a WHERE clause is the classic sign of a '
      + 'missing index. Reading plans is what separates guessing from tuning.',
    task: 'Show the query plan for selecting orders where status = \'pending\'.',
    solutionSql: "EXPLAIN QUERY PLAN SELECT * FROM orders WHERE status = 'pending';",
    hints: [
      'Put EXPLAIN QUERY PLAN in front of the whole SELECT.',
      'The result describes the strategy, not the data.',
      "EXPLAIN QUERY PLAN SELECT * FROM orders WHERE status = 'pending';",
    ],
    orderMatters: false,
    whyItMatters: 'Reading the plan tells you whether an index is being used before your users tell you it is not.',
    alsoIn: 'The SQL Editor here has an Explain button; DBeaver, DataGrip and pgAdmin all render the same plan as a tree.',
  },
  {
    id: 'sql-injection-and-parameters',
    track: 'Operations',
    title: 'Why you never paste values into SQL',
    concept:
      'If you build a query by gluing user input into a string, a user who types  \' OR 1=1 --  changes what the '
      + 'query MEANS, and can read or destroy data they should never touch. That is SQL injection, and it is still '
      + 'among the most exploited vulnerabilities in the world. The fix is total and simple: send the SQL and the '
      + 'values separately, using placeholders (? or $1). The database then treats a value as a value, always — '
      + 'never as code. This workbench parameterises every value it sends on your behalf.',
    task: 'Demonstrate a literal comparison the safe way: count orders whose status equals the exact text \'pending\', as n.',
    solutionSql: "SELECT COUNT(*) AS n FROM orders WHERE status = 'pending';",
    hints: [
      'A simple equality filter on status.',
      'In a real application the value would be a ? placeholder, not typed in.',
      "SELECT COUNT(*) AS n FROM orders WHERE status = 'pending';",
    ],
    orderMatters: false,
    whyItMatters: 'This one habit prevents the most damaging class of database vulnerability there is.',
  },
];
