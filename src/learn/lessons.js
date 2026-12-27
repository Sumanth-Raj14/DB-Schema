// Progressive SQL curriculum as data, organized into difficulty tracks.
// Every solutionSql is valid SQLite and returns >=1 row against data/learn.db
// (the COUNT/aggregate lessons return exactly one row).
//
// Tracks: 'Beginner' (14), 'Intermediate' (8), 'Advanced' (6), 'Hands-on' (7).
//
// Hands-on lessons are WRITABLE: they run in a disposable in-memory copy that is
// re-seeded identically each run, so INSERT/UPDATE/DELETE/DDL are safe and thrown
// away. Their extra fields:
//   sandbox: true          - marks the lesson as write/effect-graded
//   solutionSql            - the WRITE statement(s), not a SELECT
//   verifySql              - a SELECT that reflects the write's effect; the grader
//                            runs it after the user's writes and after the
//                            solution's writes and compares the two result sets.
//
// Schema of data/learn.db:
//   categories(id, name)
//   customers(id, name, email, city, country, signup_date)
//   products(id, name, category_id -> categories.id, price, stock)
//   orders(id, customer_id -> customers.id, order_date, status, total)
//   order_items(id, order_id -> orders.id, product_id -> products.id, quantity, unit_price)

export const lessons = [
  {
    id: 'select-all',
    track: 'Beginner',
    title: 'Select every row',
    concept:
      'A database keeps data in tables, which are grids of rows and columns. The SELECT statement reads rows back out. The star (*) is shorthand for "every column", so this is how you dump a whole table to see what is in it.',
    task: 'Return every column of every row in the products table.',
    starter: '',
    solutionSql: 'SELECT * FROM products;',
    hints: ['You need the SELECT keyword.', 'Use * to mean "all columns", then FROM products.'],
    orderMatters: false,
  },
  {
    id: 'select-columns',
    track: 'Beginner',
    title: 'Pick specific columns',
    concept:
      'Usually you only care about a few columns, not all of them. List the column names you want after SELECT, separated by commas. This keeps results narrow and readable.',
    task: 'Return only the name and price columns from products.',
    starter: 'SELECT  FROM products;',
    solutionSql: 'SELECT name, price FROM products;',
    hints: ['Put the two column names after SELECT.', 'Separate name and price with a comma.'],
    orderMatters: false,
  },
  {
    id: 'where-filter',
    track: 'Beginner',
    title: 'Filter rows with WHERE',
    concept:
      'The WHERE clause keeps only the rows that match a condition. Everything else is dropped from the result. You can compare a column to a value with operators like =, >, <, >=, and <=.',
    task: 'Return all products whose price is greater than 100.',
    starter: 'SELECT * FROM products WHERE ;',
    solutionSql: 'SELECT * FROM products WHERE price > 100;',
    hints: ['Add a WHERE clause after the table name.', 'Compare the price column with > 100.'],
    orderMatters: false,
  },
  {
    id: 'order-by',
    track: 'Beginner',
    title: 'Sort with ORDER BY',
    concept:
      'ORDER BY sorts the result rows by a column. Add DESC for descending (largest first) or ASC for ascending (smallest first); ascending is the default. Sorting does not remove any rows, it just arranges them.',
    task: 'Return all products sorted by price from highest to lowest.',
    starter: 'SELECT * FROM products ORDER BY ;',
    solutionSql: 'SELECT * FROM products ORDER BY price DESC;',
    hints: ['Sort by the price column.', 'Add DESC after the column to go highest-first.'],
    orderMatters: true,
  },
  {
    id: 'limit-top-n',
    track: 'Beginner',
    title: 'Take the top N with LIMIT',
    concept:
      'LIMIT caps how many rows come back. Combined with ORDER BY it gives you "top N" style answers: sort first, then keep the first few. To get the cheapest items, sort by price ascending and limit the count.',
    task: 'Return the 5 cheapest products, showing their name and price.',
    starter: 'SELECT name, price FROM products ORDER BY price ASC LIMIT ;',
    solutionSql: 'SELECT name, price FROM products ORDER BY price ASC LIMIT 5;',
    hints: [
      'Sort by price ascending so the cheapest come first.',
      'Add LIMIT 5 at the very end to keep only five rows.',
    ],
    orderMatters: true,
  },
  {
    id: 'distinct',
    track: 'Beginner',
    title: 'Remove duplicates with DISTINCT',
    concept:
      'Many rows can share the same value in a column. DISTINCT collapses those repeats so each value appears once. It is the quick way to answer "what are the different X we have?".',
    task: 'Return the list of distinct countries that customers come from.',
    starter: 'SELECT  country FROM customers;',
    solutionSql: 'SELECT DISTINCT country FROM customers;',
    hints: ['Put DISTINCT right after SELECT.', 'Select DISTINCT country from customers.'],
    orderMatters: false,
  },
  {
    id: 'like-pattern',
    track: 'Beginner',
    title: 'Match text with LIKE',
    concept:
      'LIKE compares text against a pattern instead of an exact value. The percent sign (%) is a wildcard that matches any run of characters. So \'%Pro%\' matches any name that contains "Pro" anywhere inside it.',
    task: "Return all products whose name contains the text 'Pro'.",
    starter: "SELECT * FROM products WHERE name LIKE ;",
    solutionSql: "SELECT * FROM products WHERE name LIKE '%Pro%';",
    hints: ['Use WHERE name LIKE with a pattern.', "Wrap Pro in percent signs: '%Pro%'."],
    orderMatters: false,
  },
  {
    id: 'count',
    track: 'Beginner',
    title: 'Count rows with COUNT',
    concept:
      'Aggregate functions boil many rows down to a single number. COUNT(*) counts how many rows are in the result. This query returns just one row holding that total.',
    task: 'Return the total number of orders.',
    starter: 'SELECT  FROM orders;',
    solutionSql: 'SELECT COUNT(*) AS order_count FROM orders;',
    hints: ['Use the COUNT(*) function.', 'Optionally name the result with AS order_count.'],
    orderMatters: false,
  },
  {
    id: 'sum-avg',
    track: 'Beginner',
    title: 'Total and average with SUM and AVG',
    concept:
      'SUM adds up all the values in a numeric column, and AVG returns their average. You can compute several aggregates in one SELECT by listing them together. Like COUNT, they return a single summary row.',
    task: 'Return the total revenue (sum of order totals) and the average order total.',
    starter: 'SELECT  FROM orders;',
    solutionSql: 'SELECT SUM(total) AS total_revenue, AVG(total) AS avg_order FROM orders;',
    hints: [
      'Apply SUM and AVG to the total column.',
      'List both in one SELECT: SUM(total), AVG(total).',
    ],
    orderMatters: false,
  },
  {
    id: 'group-by',
    track: 'Beginner',
    title: 'Group rows with GROUP BY',
    concept:
      'GROUP BY splits rows into buckets that share a value, then runs an aggregate for each bucket. Here each order status becomes one bucket. You get one result row per status, with its own SUM.',
    task: 'Return the total revenue for each order status.',
    starter: 'SELECT status,  FROM orders GROUP BY ;',
    solutionSql: 'SELECT status, SUM(total) AS revenue FROM orders GROUP BY status;',
    hints: [
      'Select status alongside SUM(total).',
      'Add GROUP BY status so each status gets its own total.',
    ],
    orderMatters: false,
  },
  {
    id: 'having',
    track: 'Beginner',
    title: 'Filter groups with HAVING',
    concept:
      'WHERE filters individual rows before grouping; HAVING filters the groups after aggregation. Use HAVING when your condition depends on an aggregate like COUNT or SUM. Here we keep only statuses that appear in enough orders.',
    task: 'Return each status that has more than 12 orders, along with its order count.',
    starter: 'SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status HAVING ;',
    solutionSql:
      'SELECT status, COUNT(*) AS order_count FROM orders GROUP BY status HAVING COUNT(*) > 12;',
    hints: [
      'Group by status and count the rows in each group.',
      'Filter the groups with HAVING COUNT(*) > 12.',
    ],
    orderMatters: false,
  },
  {
    id: 'inner-join',
    track: 'Beginner',
    title: 'Combine tables with INNER JOIN',
    concept:
      'Related data lives in separate tables linked by id columns. An INNER JOIN stitches two tables together where their keys match, so you can show columns from both. Here each order carries a customer_id that points at the customers table.',
    task: 'Return the customer name and order total for every order.',
    starter:
      'SELECT c.name, o.total FROM orders o INNER JOIN customers c ON ;',
    solutionSql:
      'SELECT c.name, o.total FROM orders o INNER JOIN customers c ON o.customer_id = c.id;',
    hints: [
      'Join orders to customers.',
      'Match them on o.customer_id = c.id.',
    ],
    orderMatters: false,
  },
  {
    id: 'multi-join',
    track: 'Beginner',
    title: 'Join three tables',
    concept:
      'A join is not limited to two tables; you can chain several. Each ON clause connects the next table by a matching key. Line items sit in order_items, which links to both products (what was bought) and orders (the order it belongs to).',
    task: 'Return the product name and quantity for every line item in order 1.',
    starter:
      'SELECT p.name, oi.quantity\nFROM order_items oi\nINNER JOIN products p ON \nINNER JOIN orders o ON \nWHERE o.id = 1;',
    solutionSql:
      'SELECT p.name, oi.quantity FROM order_items oi INNER JOIN products p ON oi.product_id = p.id INNER JOIN orders o ON oi.order_id = o.id WHERE o.id = 1;',
    hints: [
      'Start from order_items and join products on oi.product_id = p.id.',
      'Also join orders on oi.order_id = o.id.',
      'Filter to one order with WHERE o.id = 1.',
    ],
    orderMatters: false,
  },
  {
    id: 'subquery',
    track: 'Beginner',
    title: 'Compare against a subquery',
    concept:
      'A subquery is a query nested inside another, wrapped in parentheses. The inner query runs first and its result feeds the outer query. Here the inner SELECT computes the average price, and the outer query keeps products priced above it.',
    task: 'Return the name and price of every product priced above the average product price.',
    starter: 'SELECT name, price FROM products WHERE price > ( );',
    solutionSql:
      'SELECT name, price FROM products WHERE price > (SELECT AVG(price) FROM products);',
    hints: [
      'Compute the average with SELECT AVG(price) FROM products.',
      'Put that whole query in parentheses after WHERE price >.',
    ],
    orderMatters: false,
  },

  // ---------------------------------------------------------------------------
  // Intermediate track
  // ---------------------------------------------------------------------------
  {
    id: 'left-join',
    track: 'Intermediate',
    title: 'Keep unmatched rows with LEFT JOIN',
    concept:
      'An INNER JOIN drops rows that have no match. A LEFT JOIN keeps every row from the left table and fills the right-side columns with NULL when there is no match. Here we list each customer next to any order they placed with the status "cancelled"; customers with no cancelled order still appear, but their order columns come back NULL.',
    task: 'Return every customer name alongside the total and status of their cancelled orders, using a LEFT JOIN so customers with no cancelled order still appear (with NULLs).',
    starter:
      "SELECT c.name, o.total, o.status\nFROM customers c\nLEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'cancelled';",
    solutionSql:
      "SELECT c.name, o.total, o.status FROM customers c LEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'cancelled';",
    hints: [
      'Start from customers and LEFT JOIN orders so no customer is lost.',
      "Put the status test in the ON clause: ON o.customer_id = c.id AND o.status = 'cancelled'.",
      'Rows for customers without a cancelled order will show NULL for o.total and o.status.',
    ],
    orderMatters: false,
  },
  {
    id: 'coalesce-nulls',
    track: 'Intermediate',
    title: 'Replace NULLs with COALESCE',
    concept:
      'NULL means "no value", and it spreads: a SUM over no rows is NULL, not 0. COALESCE returns the first non-NULL argument, so COALESCE(x, 0) turns a missing value into 0. Building on the LEFT JOIN, we total each customer\'s cancelled orders and show 0 for the customers who never cancelled.',
    task: 'For every customer, return the summed total of their cancelled orders, showing 0 (not NULL) when they have none.',
    starter:
      "SELECT c.name, COALESCE(SUM(o.total), 0) AS cancelled_total\nFROM customers c\nLEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'cancelled'\nGROUP BY c.id\nORDER BY cancelled_total DESC;",
    solutionSql:
      "SELECT c.name, COALESCE(SUM(o.total), 0) AS cancelled_total FROM customers c LEFT JOIN orders o ON o.customer_id = c.id AND o.status = 'cancelled' GROUP BY c.id ORDER BY cancelled_total DESC;",
    hints: [
      'LEFT JOIN customers to their cancelled orders, then GROUP BY the customer.',
      'Wrap the SUM so NULL becomes 0: COALESCE(SUM(o.total), 0).',
      'IFNULL(SUM(o.total), 0) would work the same way in SQLite.',
    ],
    orderMatters: false,
  },
  {
    id: 'case-buckets',
    track: 'Intermediate',
    title: 'Label rows with CASE',
    concept:
      'A CASE expression is an inline if/else that produces a value per row. Each WHEN gives a condition and the result to use when it is true; ELSE is the fallback. Here we turn a numeric price into a readable band so each product is tagged cheap, mid, or expensive.',
    task: "Return each product's name and price, plus a price_band column that is 'cheap' when price is under 150, 'mid' when under 300, and 'expensive' otherwise.",
    starter:
      "SELECT name, price,\n  CASE\n    WHEN price < 150 THEN 'cheap'\n    WHEN price < 300 THEN 'mid'\n    ELSE 'expensive'\n  END AS price_band\nFROM products;",
    solutionSql:
      "SELECT name, price, CASE WHEN price < 150 THEN 'cheap' WHEN price < 300 THEN 'mid' ELSE 'expensive' END AS price_band FROM products;",
    hints: [
      'Start the expression with CASE and finish it with END.',
      'Order the WHEN branches from the smallest threshold upward; the first true one wins.',
      'Give the result a name with AS price_band.',
    ],
    orderMatters: false,
  },
  {
    id: 'string-functions',
    track: 'Intermediate',
    title: 'Transform text with string functions',
    concept:
      'SQL can reshape text, not just filter it. UPPER() uppercases a string, LENGTH() returns how many characters it has, and substr(text, start, count) slices out part of it (positions start at 1). These let you clean or derive new text columns on the fly.',
    task: 'For every customer return their name in uppercase, the length of their name, and the first 5 characters of their email.',
    starter:
      'SELECT UPPER(name) AS name_upper, LENGTH(name) AS name_len, substr(email, 1, 5) AS email_start\nFROM customers;',
    solutionSql:
      'SELECT UPPER(name) AS name_upper, LENGTH(name) AS name_len, substr(email, 1, 5) AS email_start FROM customers;',
    hints: [
      'Wrap the name column in UPPER() and in LENGTH().',
      'substr(email, 1, 5) takes 5 characters starting at position 1.',
      'Name each computed column with AS.',
    ],
    orderMatters: false,
  },
  {
    id: 'date-functions',
    track: 'Intermediate',
    title: 'Group by month with strftime',
    concept:
      "Dates are stored here as text like '2024-03-05'. strftime(format, date) reformats them: '%Y-%m' keeps just the year and month. Pairing that with GROUP BY buckets rows into calendar months, a common way to build a monthly trend.",
    task: "Return the number of orders placed in each year-month, as a 'month' column (like '2024-01') and an 'orders' count, sorted by month.",
    starter:
      "SELECT strftime('%Y-%m', order_date) AS month, COUNT(*) AS orders\nFROM orders\nGROUP BY month\nORDER BY month;",
    solutionSql:
      "SELECT strftime('%Y-%m', order_date) AS month, COUNT(*) AS orders FROM orders GROUP BY month ORDER BY month;",
    hints: [
      "Format the date with strftime('%Y-%m', order_date).",
      'GROUP BY that formatted month and COUNT(*) the rows.',
      'ORDER BY month so the timeline reads oldest to newest.',
    ],
    orderMatters: true,
  },
  {
    id: 'union-all',
    track: 'Intermediate',
    title: 'Stack results with UNION ALL',
    concept:
      'UNION glues the rows of two SELECTs into one result; the two must have the same number of columns. UNION removes duplicate rows, while UNION ALL keeps every row and is faster. Adding a constant label column lets you tell which query each row came from.',
    task: "Return one combined list of names: every customer name tagged 'customer' and every product name tagged 'product', using UNION ALL.",
    starter:
      "SELECT name, 'customer' AS kind FROM customers\nUNION ALL\nSELECT name, 'product' AS kind FROM products;",
    solutionSql:
      "SELECT name, 'customer' AS kind FROM customers UNION ALL SELECT name, 'product' AS kind FROM products;",
    hints: [
      'Write two SELECTs, each returning a name and a constant label.',
      'Join them with UNION ALL between the two queries.',
      'Both SELECTs must return the same number of columns in the same order.',
    ],
    orderMatters: false,
  },
  {
    id: 'revenue-per-customer',
    track: 'Intermediate',
    title: 'Aggregate across a JOIN',
    concept:
      'Aggregates and joins combine naturally: join the tables first, then GROUP BY to summarize. Here each order belongs to a customer, so joining customers to orders and summing the totals per customer gives revenue by customer. Sorting by that sum surfaces your best customers.',
    task: 'Return each customer name and their total revenue (sum of their order totals), highest revenue first.',
    starter:
      'SELECT c.name, SUM(o.total) AS revenue\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nGROUP BY c.id\nORDER BY revenue DESC;',
    solutionSql:
      'SELECT c.name, SUM(o.total) AS revenue FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id ORDER BY revenue DESC;',
    hints: [
      'Join customers to orders on o.customer_id = c.id.',
      'GROUP BY the customer and SUM(o.total) for each.',
      'ORDER BY revenue DESC to put the biggest spenders on top.',
    ],
    orderMatters: true,
  },
  {
    id: 'correlated-subquery',
    track: 'Intermediate',
    title: 'Count with a correlated subquery',
    concept:
      'A correlated subquery runs once per outer row and refers back to that row. Here the inner query counts orders for the specific customer in the current outer row, so each customer gets their own order count without a GROUP BY. It is a handy alternative when you want one summary value per row.',
    task: 'Return every customer name and their order count, where the count comes from a subquery that references the outer customer.',
    starter:
      'SELECT c.name,\n  (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS order_count\nFROM customers c;',
    solutionSql:
      'SELECT c.name, (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS order_count FROM customers c;',
    hints: [
      'Put a SELECT COUNT(*) FROM orders inside the outer SELECT list.',
      'Link it to the outer row with WHERE o.customer_id = c.id.',
      'Name the result AS order_count.',
    ],
    orderMatters: false,
  },

  // ---------------------------------------------------------------------------
  // Advanced track
  // ---------------------------------------------------------------------------
  {
    id: 'cte-basic',
    track: 'Advanced',
    title: 'Name a step with a CTE (WITH)',
    concept:
      'A CTE (Common Table Expression), written with WITH, is a named temporary result you can select from as if it were a table. It lets you compute something once, give it a clear name, and then use it in the main query. Here we first average product prices per category, then keep only the pricier categories.',
    task: 'Using a WITH clause that averages product price per category, return the category name and average price for categories whose average exceeds 250, most expensive first.',
    starter:
      'WITH cat_avg AS (\n  SELECT category_id, AVG(price) AS avg_price\n  FROM products\n  GROUP BY category_id\n)\nSELECT c.name AS category, ROUND(ca.avg_price, 2) AS avg_price\nFROM cat_avg ca\nJOIN categories c ON c.id = ca.category_id\nWHERE ca.avg_price > 250\nORDER BY avg_price DESC;',
    solutionSql:
      'WITH cat_avg AS (SELECT category_id, AVG(price) AS avg_price FROM products GROUP BY category_id) SELECT c.name AS category, ROUND(ca.avg_price, 2) AS avg_price FROM cat_avg ca JOIN categories c ON c.id = ca.category_id WHERE ca.avg_price > 250 ORDER BY avg_price DESC;',
    hints: [
      'Define the CTE first: WITH cat_avg AS ( ... ).',
      'Inside it, GROUP BY category_id and compute AVG(price).',
      'In the main query, join cat_avg to categories and filter with WHERE avg_price > 250.',
    ],
    orderMatters: true,
  },
  {
    id: 'row-number-top-per-group',
    track: 'Advanced',
    title: 'Pick the top row per group with ROW_NUMBER',
    concept:
      'A window function computes a value across rows related to the current one, without collapsing them the way GROUP BY does. ROW_NUMBER() OVER (PARTITION BY ... ORDER BY ...) numbers rows 1, 2, 3 within each partition. Keeping only number 1 per partition is the classic "top item in each group" pattern; it needs an outer query because you cannot filter a window result in WHERE directly.',
    task: 'Return the single most expensive product in each category: the category name, product name, and price.',
    starter:
      'SELECT category, name, price\nFROM (\n  SELECT c.name AS category, p.name, p.price,\n    ROW_NUMBER() OVER (PARTITION BY p.category_id ORDER BY p.price DESC) AS rn\n  FROM products p\n  JOIN categories c ON c.id = p.category_id\n)\nWHERE rn = 1\nORDER BY category;',
    solutionSql:
      'SELECT category, name, price FROM (SELECT c.name AS category, p.name, p.price, ROW_NUMBER() OVER (PARTITION BY p.category_id ORDER BY p.price DESC) AS rn FROM products p JOIN categories c ON c.id = p.category_id) WHERE rn = 1 ORDER BY category;',
    hints: [
      'In an inner query, number products with ROW_NUMBER() OVER (PARTITION BY p.category_id ORDER BY p.price DESC).',
      'Wrap it in an outer query so you can filter on the row number.',
      "Keep only WHERE rn = 1 to get each category's priciest product.",
    ],
    orderMatters: true,
  },
  {
    id: 'rank-customers',
    track: 'Advanced',
    title: 'Rank rows with RANK',
    concept:
      'RANK() OVER (ORDER BY ...) assigns a position to each row based on the ordering, and ties share a rank (the next rank then skips ahead). DENSE_RANK() is the same but does not skip after ties. Here we rank customers by how much they have spent, so position 1 is the biggest spender.',
    task: 'Return each customer name, their total spend, and their spend_rank using RANK() ordered by spend descending; highest spender ranked 1.',
    starter:
      'SELECT c.name, SUM(o.total) AS spend,\n  RANK() OVER (ORDER BY SUM(o.total) DESC) AS spend_rank\nFROM customers c\nJOIN orders o ON o.customer_id = c.id\nGROUP BY c.id\nORDER BY spend_rank;',
    solutionSql:
      'SELECT c.name, SUM(o.total) AS spend, RANK() OVER (ORDER BY SUM(o.total) DESC) AS spend_rank FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.id ORDER BY spend_rank;',
    hints: [
      'Join and GROUP BY customer to get SUM(o.total) as spend.',
      'Add RANK() OVER (ORDER BY SUM(o.total) DESC) as a column.',
      'ORDER BY spend_rank so the ranking reads top-down; swap in DENSE_RANK() to see the difference on ties.',
    ],
    orderMatters: true,
  },
  {
    id: 'running-total',
    track: 'Advanced',
    title: 'Build a running total with SUM OVER',
    concept:
      'Adding ORDER BY inside an OVER clause turns an aggregate into a cumulative one: SUM(total) OVER (ORDER BY order_date) adds up every row from the first up to the current one. That gives a running total, the standard way to show cumulative revenue over time. We include id in the ordering to break ties on the same date deterministically.',
    task: "Return each order's date and total plus a running_total that accumulates order totals in date order (then by id).",
    starter:
      'SELECT order_date, total,\n  SUM(total) OVER (ORDER BY order_date, id) AS running_total\nFROM orders\nORDER BY order_date, id;',
    solutionSql:
      'SELECT order_date, total, SUM(total) OVER (ORDER BY order_date, id) AS running_total FROM orders ORDER BY order_date, id;',
    hints: [
      'Use SUM(total) OVER (ORDER BY order_date, id) for the cumulative sum.',
      'The ORDER BY inside OVER is what makes it accumulate row by row.',
      'Match the outer ORDER BY order_date, id so the printed order lines up with the running total.',
    ],
    orderMatters: true,
  },
  {
    id: 'avg-partition',
    track: 'Advanced',
    title: 'Compare to a group average with AVG OVER',
    concept:
      'PARTITION BY splits rows into groups for a window function, but unlike GROUP BY it keeps every row. AVG(price) OVER (PARTITION BY category_id) attaches each category\'s average price to every product in that category, so you can compare a product against its own group without a self-join or subquery.',
    task: 'Return each product with its category name, price, and the average price of its category (as category_avg) shown on every row.',
    starter:
      'SELECT c.name AS category, p.name AS product, p.price,\n  ROUND(AVG(p.price) OVER (PARTITION BY p.category_id), 2) AS category_avg\nFROM products p\nJOIN categories c ON c.id = p.category_id\nORDER BY category, p.price DESC;',
    solutionSql:
      'SELECT c.name AS category, p.name AS product, p.price, ROUND(AVG(p.price) OVER (PARTITION BY p.category_id), 2) AS category_avg FROM products p JOIN categories c ON c.id = p.category_id ORDER BY category, p.price DESC;',
    hints: [
      'Use AVG(p.price) OVER (PARTITION BY p.category_id) to average within each category.',
      'Every product row keeps its own values plus its category average.',
      'Join to categories for the readable category name and order the output for easy comparison.',
    ],
    orderMatters: false,
  },
  {
    id: 'multi-cte',
    track: 'Advanced',
    title: 'Chain multiple CTEs',
    concept:
      'You can define several CTEs in one WITH clause, separated by commas, and later ones can build on earlier ones. This lets you break a hard question into readable steps. Here the first CTE totals revenue per customer, the second averages those totals, and the main query keeps only customers who beat that overall average.',
    task: 'Using two CTEs, return the customers whose total revenue is above the average customer revenue, showing name and revenue, highest first.',
    starter:
      'WITH cust_rev AS (\n  SELECT customer_id, SUM(total) AS revenue\n  FROM orders\n  GROUP BY customer_id\n),\navg_rev AS (\n  SELECT AVG(revenue) AS overall_avg FROM cust_rev\n)\nSELECT c.name, ROUND(cr.revenue, 2) AS revenue\nFROM cust_rev cr\nJOIN customers c ON c.id = cr.customer_id, avg_rev\nWHERE cr.revenue > avg_rev.overall_avg\nORDER BY revenue DESC;',
    solutionSql:
      'WITH cust_rev AS (SELECT customer_id, SUM(total) AS revenue FROM orders GROUP BY customer_id), avg_rev AS (SELECT AVG(revenue) AS overall_avg FROM cust_rev) SELECT c.name, ROUND(cr.revenue, 2) AS revenue FROM cust_rev cr JOIN customers c ON c.id = cr.customer_id, avg_rev WHERE cr.revenue > avg_rev.overall_avg ORDER BY revenue DESC;',
    hints: [
      'Define cust_rev (revenue per customer), then avg_rev (average of those revenues) after a comma.',
      'The second CTE selects from the first one.',
      'In the main query, cross join avg_rev and filter WHERE cr.revenue > avg_rev.overall_avg.',
    ],
    orderMatters: true,
  },

  // ---------------------------------------------------------------------------
  // Hands-on track (WRITABLE sandbox; graded by effect via verifySql)
  // ---------------------------------------------------------------------------
  {
    id: 'insert-category',
    track: 'Hands-on',
    sandbox: true,
    title: 'Add a row with INSERT',
    concept:
      'So far you have only read data; INSERT adds a brand-new row to a table. You name the columns, then give a matching list of VALUES. Unlike SELECT, this changes the data on disk. Here the categories table has ids 1 through 6, so the next one is 7.',
    task: "Insert a new category with id 7 and name 'Garden' into the categories table.",
    starter: 'INSERT INTO categories (id, name) VALUES ( );',
    solutionSql: "INSERT INTO categories (id, name) VALUES (7, 'Garden');",
    verifySql: 'SELECT id, name FROM categories ORDER BY id;',
    hints: [
      'Use INSERT INTO categories (id, name) VALUES (...).',
      "Provide the two values in order: 7 and 'Garden'.",
      "Text values go in single quotes: 'Garden'.",
    ],
    orderMatters: false,
  },
  {
    id: 'update-low-stock',
    track: 'Hands-on',
    sandbox: true,
    title: 'Change rows with UPDATE',
    concept:
      'UPDATE changes values in rows that already exist. SET assigns new values to columns, and a WHERE clause limits which rows are touched. Leave WHERE off and you change every row, so it is almost always required. Here we zero out the stock of anything running low.',
    task: 'Set stock to 0 for every product whose stock is currently below 10.',
    starter: 'UPDATE products SET  WHERE ;',
    solutionSql: 'UPDATE products SET stock = 0 WHERE stock < 10;',
    verifySql: 'SELECT COUNT(*) AS c FROM products WHERE stock = 0;',
    hints: [
      'Use UPDATE products SET stock = 0.',
      'Add WHERE stock < 10 so only low-stock rows change.',
      'Without the WHERE clause every product would be set to 0.',
    ],
    orderMatters: false,
  },
  {
    id: 'delete-bulk-line-items',
    track: 'Hands-on',
    sandbox: true,
    title: 'Remove rows with DELETE',
    concept:
      'DELETE removes whole rows from a table. The WHERE clause chooses which rows go; without it, DELETE empties the entire table. This is permanent, so the WHERE clause is your safety net. Here we clear out the largest line items (quantity 5) from order_items.',
    task: 'Delete every order_item whose quantity is 5.',
    starter: 'DELETE FROM order_items WHERE ;',
    solutionSql: 'DELETE FROM order_items WHERE quantity = 5;',
    verifySql: 'SELECT quantity, COUNT(*) AS n FROM order_items GROUP BY quantity ORDER BY quantity;',
    hints: [
      'Use DELETE FROM order_items.',
      'Filter with WHERE quantity = 5.',
      'After it runs, no rows with quantity 5 should remain.',
    ],
    orderMatters: false,
  },
  {
    id: 'create-table-suppliers',
    track: 'Hands-on',
    sandbox: true,
    title: 'Make a new table with CREATE TABLE',
    concept:
      'CREATE TABLE defines a brand-new, empty table by listing its columns and their types. PRIMARY KEY marks the column that uniquely identifies each row, and NOT NULL forbids empty values. This is DDL (Data Definition Language): it changes the shape of the database, not its rows.',
    task: 'Create a table named suppliers with an id column (INTEGER PRIMARY KEY) and a name column (TEXT NOT NULL).',
    starter: 'CREATE TABLE suppliers ( );',
    solutionSql: 'CREATE TABLE suppliers (id INTEGER PRIMARY KEY, name TEXT NOT NULL);',
    verifySql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'suppliers';",
    hints: [
      'Start with CREATE TABLE suppliers ( ... ).',
      'Declare id INTEGER PRIMARY KEY.',
      'Declare name TEXT NOT NULL, separated by a comma.',
    ],
    orderMatters: false,
  },
  {
    id: 'alter-add-column',
    track: 'Hands-on',
    sandbox: true,
    title: 'Add a column with ALTER TABLE',
    concept:
      'ALTER TABLE changes an existing table. ADD COLUMN tacks a new column onto every row; the existing rows get NULL for it until you fill them in. Like CREATE TABLE, this is DDL that reshapes the table. Here we make room to store a per-product discount.',
    task: 'Add a new column named discount of type REAL to the products table.',
    starter: 'ALTER TABLE products ADD COLUMN  ;',
    solutionSql: 'ALTER TABLE products ADD COLUMN discount REAL;',
    verifySql: "SELECT name FROM pragma_table_info('products') WHERE name = 'discount';",
    hints: [
      'Use ALTER TABLE products ADD COLUMN.',
      'Name the column discount and give it the type REAL.',
    ],
    orderMatters: false,
  },
  {
    id: 'create-index',
    track: 'Hands-on',
    sandbox: true,
    title: 'Speed up lookups with CREATE INDEX',
    concept:
      'An index is a lookup structure the database keeps beside a table so it can find matching rows fast instead of scanning every one. CREATE INDEX builds one over a column; queries that filter or join on that column can then use it. It does not change the data, only how quickly it is found. Here we index the column that links products to their category.',
    task: 'Create an index named idx_products_category on the category_id column of the products table.',
    starter: 'CREATE INDEX idx_products_category ON products( );',
    solutionSql: 'CREATE INDEX idx_products_category ON products(category_id);',
    verifySql: "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_products_category';",
    hints: [
      'Use CREATE INDEX idx_products_category.',
      'Point it at the table and column: ON products(category_id).',
    ],
    orderMatters: false,
  },
  {
    id: 'transaction-ship-pending',
    track: 'Hands-on',
    sandbox: true,
    title: 'Group writes in a TRANSACTION',
    concept:
      'A transaction bundles several writes so they all take effect together or not at all. BEGIN starts it, COMMIT saves every change made since, and ROLLBACK would throw them away. This keeps the data consistent even if something fails midway. Here we promote all pending orders to shipped inside one transaction.',
    task: "Within a transaction (BEGIN ... COMMIT), update every order with status 'pending' to status 'shipped'.",
    starter: "BEGIN;\nUPDATE orders SET status = 'shipped' WHERE ;\nCOMMIT;",
    solutionSql: "BEGIN; UPDATE orders SET status = 'shipped' WHERE status = 'pending'; COMMIT;",
    verifySql: "SELECT COUNT(*) AS c FROM orders WHERE status = 'pending';",
    hints: [
      'Wrap the work between BEGIN; and COMMIT;.',
      "In the middle, UPDATE orders SET status = 'shipped' WHERE status = 'pending'.",
      'After COMMIT there should be no pending orders left.',
    ],
    orderMatters: false,
  },
];
