// Foundations + Querying — the zero-knowledge half of the curriculum.
//
// These assume NOTHING. Every term is defined where it first appears, because
// the promise of this course is that somebody who has never seen a database can
// finish it and be genuinely useful.
//
// Every solutionSql here is run against data/learn.db by test/lessonsSql.test.mjs,
// so a lesson whose SQL rots fails the build rather than the student.
//
// Schema: categories(id,name) · customers(id,name,email,city,country,signup_date)
//         products(id,name,category_id,price,stock) · orders(id,customer_id,order_date,status,total)
//         order_items(id,order_id,product_id,quantity,unit_price)

export const foundationLessons = [
  // ── Track: Foundations ────────────────────────────────────────────────────
  {
    id: 'what-is-a-database',
    track: 'Foundations',
    title: 'What a database actually is',
    concept:
      'A database is a program that stores facts and answers questions about them. That is the whole idea. '
      + 'It is not a document you open and scroll through — you never look at the raw file. Instead you send it a '
      + 'question written in a language called SQL, and it sends back a table of answers. '
      + 'The facts live in tables: grids with named columns going across and one row per thing. '
      + 'This practice database holds a small shop — customers, products, orders. Ask it how many products exist.',
    task: 'Return the number of rows in the products table, as a single column called total.',
    starter: 'SELECT ',
    solutionSql: 'SELECT COUNT(*) AS total FROM products;',
    hints: [
      'COUNT(*) counts rows.',
      'You need SELECT ... FROM products.',
      'SELECT COUNT(*) AS total FROM products;',
    ],
    orderMatters: false,
    whyItMatters: 'Every investigation starts by finding out how much data you are dealing with.',
  },
  {
    id: 'why-not-a-spreadsheet',
    track: 'Foundations',
    title: 'Why not just use a spreadsheet',
    concept:
      'In a spreadsheet you would put the customer name on every order row. With 60 orders from 20 customers, '
      + 'each name is written many times. Three things then go wrong: somebody types "Nina Chen" as "Nina chen" and '
      + 'the two no longer match; changing a name means finding every copy; and the file gets slow long before the '
      + 'data gets big. A database stores each customer ONCE and has orders point at them by id. '
      + 'Run this to see one customer stored once, with a count of how many orders point at them.',
    task: 'Show each customer name with how many orders they have, as name and orders, busiest first, top 5.',
    solutionSql:
      'SELECT c.name, COUNT(*) AS orders\n'
      + 'FROM customers c JOIN orders o ON o.customer_id = c.id\n'
      + 'GROUP BY c.name ORDER BY orders DESC, c.name LIMIT 5;',
    hints: [
      'Orders point at customers through orders.customer_id.',
      'Join the two tables, then GROUP BY the customer name.',
      'SELECT c.name, COUNT(*) AS orders FROM customers c JOIN orders o ON o.customer_id = c.id GROUP BY c.name ORDER BY orders DESC LIMIT 5;',
    ],
    orderMatters: true,
    whyItMatters: 'Storing a fact once is the single idea that everything else in database design serves.',
  },
  {
    id: 'anatomy-of-a-query',
    track: 'Foundations',
    title: 'Taking a query apart',
    concept:
      'Every query answers three questions. FROM says which table to look in. WHERE says which rows to keep. '
      + 'SELECT says which columns to show. So "SELECT name, price FROM products WHERE price < 100" reads as: '
      + 'go to products, keep rows under 100, show me the name and price. '
      + 'The semicolon at the end just marks where the statement stops. Try writing one yourself.',
    task: 'Show the name and price of products that cost less than 100.',
    starter: 'SELECT name, price\nFROM products\nWHERE ',
    solutionSql: 'SELECT name, price FROM products WHERE price < 100;',
    hints: [
      'The condition goes after WHERE.',
      'Use the less-than sign on the price column.',
      'WHERE price < 100',
    ],
    orderMatters: false,
    whyItMatters: 'FROM / WHERE / SELECT is the skeleton of literally every query you will ever write.',
  },
  {
    id: 'clause-order-vs-execution-order',
    track: 'Foundations',
    title: 'The order you write is not the order it runs',
    concept:
      'You write SELECT first, but the database runs it almost last. The real order is: FROM (get the rows), '
      + 'WHERE (filter them), GROUP BY (bundle them), SELECT (work out the output columns), ORDER BY (sort). '
      + 'This explains a rule that otherwise looks arbitrary: a name you invent in SELECT can be used in ORDER BY, '
      + 'because ORDER BY runs after SELECT — but NOT in WHERE, which ran before the name existed.',
    task: 'Show name and a computed column value_score = price * stock, sorted by value_score highest first, top 5.',
    solutionSql: 'SELECT name, price * stock AS value_score FROM products ORDER BY value_score DESC LIMIT 5;',
    hints: [
      'Compute the column in the SELECT list and name it with AS.',
      'ORDER BY can use that new name, because it runs after SELECT.',
      'SELECT name, price * stock AS value_score FROM products ORDER BY value_score DESC LIMIT 5;',
    ],
    orderMatters: true,
    whyItMatters: 'Half of all "invalid column name" errors are this rule biting.',
  },
  {
    id: 'column-aliases',
    track: 'Foundations',
    title: 'Renaming output with AS',
    concept:
      'The column headings in your result come from whatever you selected, which is often unreadable — '
      + '"COUNT(*)" or "price * stock" is not a heading you would put in a report. AS renames a column in the output '
      + 'only; nothing in the stored data changes. If the new name has a space in it, wrap it in double quotes.',
    task: 'Show the products table name column as "Product" and price as "Price (USD)", for the 3 dearest products.',
    solutionSql: 'SELECT name AS "Product", price AS "Price (USD)" FROM products ORDER BY price DESC LIMIT 3;',
    hints: [
      'Use AS after each column.',
      'A name containing a space or bracket needs double quotes around it.',
      'SELECT name AS "Product", price AS "Price (USD)" FROM products ORDER BY price DESC LIMIT 3;',
    ],
    orderMatters: true,
    whyItMatters: 'Anything you export, chart or hand to somebody else needs readable headings.',
  },
  {
    id: 'computed-columns',
    track: 'Foundations',
    title: 'Doing arithmetic in a query',
    concept:
      'A SELECT list is not limited to stored columns — you can calculate. The order_items table records a quantity '
      + 'and a unit_price for each line of an order, but not the line total, because storing a number you can always '
      + 'recompute is a way to get it wrong later. Multiply them when you need it.',
    task: 'For order_items, show order_id, quantity, unit_price and a computed line_total, for the 5 largest line totals.',
    solutionSql:
      'SELECT order_id, quantity, unit_price, quantity * unit_price AS line_total\n'
      + 'FROM order_items ORDER BY line_total DESC LIMIT 5;',
    hints: [
      'Multiply the two columns in the SELECT list.',
      'Give the result a name with AS so you can sort by it.',
      'SELECT order_id, quantity, unit_price, quantity * unit_price AS line_total FROM order_items ORDER BY line_total DESC LIMIT 5;',
    ],
    orderMatters: true,
    whyItMatters: 'Derived values belong in the query, not in a column somebody has to remember to update.',
  },
  {
    id: 'data-types-tour',
    track: 'Foundations',
    title: 'Text, whole numbers and decimals',
    concept:
      'Every value has a type, and the type decides how it behaves. This database uses three: TEXT for words '
      + 'and for dates written as 2024-03-15; INTEGER for whole numbers like stock; REAL for decimals like price. '
      + 'Types matter because sorting text puts "10" before "9" while sorting numbers does not. '
      + 'SQLite can tell you the type of any value with typeof().',
    task: 'Show the name, price, stock and the typeof() of price and of stock, for 5 products.',
    solutionSql:
      'SELECT name, price, typeof(price) AS price_type, stock, typeof(stock) AS stock_type\n'
      + 'FROM products LIMIT 5;',
    hints: [
      'typeof(column) returns the type as text.',
      'You need it twice, once for each column, each with its own alias.',
      'SELECT name, price, typeof(price) AS price_type, stock, typeof(stock) AS stock_type FROM products LIMIT 5;',
    ],
    orderMatters: false,
    whyItMatters: 'A number accidentally stored as text is one of the most common real-world data bugs.',
  },
  {
    id: 'null-what-it-means',
    track: 'Foundations',
    title: 'NULL means unknown',
    concept:
      'NULL is not zero and not an empty string — it means "we do not know". A missing phone number is NULL; '
      + 'a zero balance is 0. The difference matters because unknown values refuse to answer questions: '
      + 'anything compared with NULL comes back unknown, not true. You can create one on purpose with NULLIF(a, b), '
      + 'which returns NULL when the two arguments are equal, and otherwise returns the first.',
    task: 'Show status and NULLIF(status, \'cancelled\') AS live_status for one row of each order status.',
    solutionSql: 'SELECT DISTINCT status, NULLIF(status, \'cancelled\') AS live_status FROM orders ORDER BY status;',
    hints: [
      'DISTINCT gives you one row per status.',
      'NULLIF(status, \'cancelled\') blanks out only the cancelled ones.',
      'SELECT DISTINCT status, NULLIF(status, \'cancelled\') AS live_status FROM orders ORDER BY status;',
    ],
    orderMatters: true,
    whyItMatters: 'Confusing NULL with zero silently corrupts averages and totals in real reports.',
  },
  {
    id: 'null-comparisons',
    track: 'Foundations',
    title: 'Why = NULL never matches',
    concept:
      'Since NULL means unknown, "price = NULL" asks "is this price equal to a value we do not know?" — and the '
      + 'honest answer is "unknown", which is not true, so the row is not returned. That is why "= NULL" always '
      + 'returns nothing, even for rows that really are NULL. The test is IS NULL and IS NOT NULL, which ask about '
      + 'the state rather than the value.',
    task: 'Using NULLIF(status, \'cancelled\') AS live, return the number of orders where live IS NULL, as cancelled_count.',
    solutionSql: 'SELECT COUNT(*) AS cancelled_count FROM orders WHERE NULLIF(status, \'cancelled\') IS NULL;',
    hints: [
      'Wrap the NULLIF in a WHERE clause.',
      'Test it with IS NULL, not = NULL.',
      'SELECT COUNT(*) AS cancelled_count FROM orders WHERE NULLIF(status, \'cancelled\') IS NULL;',
    ],
    orderMatters: false,
    whyItMatters: 'A filter written with = NULL silently returns nothing, and looks like "no data" rather than a bug.',
  },
  {
    id: 'reading-error-messages',
    track: 'Foundations',
    title: 'Reading an error message',
    concept:
      'Errors are instructions, not scoldings. Three cover almost everything. "no such column: X" — you misspelled '
      + 'it, or it lives in a table you did not include. "ambiguous column name: id" — two joined tables both have '
      + 'that column, so say which one you mean (c.id). "near \\"...\\": syntax error" — a typo just BEFORE the quoted '
      + 'text, usually a missing comma or bracket. Fix this deliberately broken idea: we want each city and its '
      + 'customer count, but only cities with more than one customer.',
    task: 'Show city and a count as customers for cities that have more than one customer, busiest first.',
    solutionSql:
      'SELECT city, COUNT(*) AS customers FROM customers GROUP BY city HAVING COUNT(*) > 1 ORDER BY customers DESC, city;',
    hints: [
      'Filtering on a count needs HAVING, not WHERE — WHERE runs before the counting.',
      'GROUP BY city first, then HAVING COUNT(*) > 1.',
      'SELECT city, COUNT(*) AS customers FROM customers GROUP BY city HAVING COUNT(*) > 1 ORDER BY customers DESC;',
    ],
    orderMatters: true,
    whyItMatters: 'Reading the error instead of guessing is the difference between a minute and an hour.',
  },

  // ── Track: Querying ───────────────────────────────────────────────────────
  {
    id: 'comparison-operators',
    track: 'Querying',
    title: 'The six comparisons',
    concept:
      'Filters are built from six operators: = equals, <> not equals (!= also works), < less than, > greater than, '
      + '<= at most, >= at least. They work on numbers the way you expect. On text they compare alphabetically, '
      + 'so \'B\' > \'A\' is true. Careful: on text, \'10\' < \'9\' is TRUE, because it compares character by character '
      + 'and \'1\' comes before \'9\'.',
    task: 'Show name and stock for products with stock of at most 10, lowest stock first.',
    solutionSql: 'SELECT name, stock FROM products WHERE stock <= 10 ORDER BY stock, name;',
    hints: [
      '"At most" is <=.',
      'Filter on the stock column.',
      'SELECT name, stock FROM products WHERE stock <= 10 ORDER BY stock;',
    ],
    orderMatters: true,
    whyItMatters: 'A "low stock" alert is exactly this query, running on a schedule.',
  },
  {
    id: 'and-or-not',
    track: 'Querying',
    title: 'Combining conditions, and the bracket trap',
    concept:
      'AND keeps rows meeting both conditions; OR keeps rows meeting either. The trap: AND binds tighter than OR, '
      + 'so "a AND b OR c" means "(a AND b) OR c", which quietly returns far more rows than people expect. '
      + 'When you mix them, always add brackets to say what you mean. NOT flips a condition.',
    task: 'Show name, price and stock for products that cost more than 50 AND have either stock below 10 or above 100.',
    solutionSql:
      'SELECT name, price, stock FROM products\n'
      + 'WHERE price > 50 AND (stock < 10 OR stock > 100)\n'
      + 'ORDER BY price DESC;',
    hints: [
      'Two conditions joined by AND, where the second is itself an OR.',
      'The OR must be wrapped in brackets or AND will win.',
      'WHERE price > 50 AND (stock < 10 OR stock > 100)',
    ],
    orderMatters: true,
    whyItMatters: 'A missing bracket here is a classic bug that returns plausible-looking wrong data.',
  },
  {
    id: 'between-ranges',
    track: 'Querying',
    title: 'Ranges with BETWEEN',
    concept:
      'BETWEEN a AND b is shorthand for ">= a AND <= b". Both ends are INCLUDED — that catches people out. '
      + 'It works on numbers, and on dates stored as YYYY-MM-DD text, because that format sorts correctly as text: '
      + 'the year comes first, then the month, then the day.',
    task: 'Show id, order_date and total for orders placed in March 2024, oldest first.',
    solutionSql:
      "SELECT id, order_date, total FROM orders\n"
      + "WHERE order_date BETWEEN '2024-03-01' AND '2024-03-31'\n"
      + 'ORDER BY order_date;',
    hints: [
      'March starts on the 1st and ends on the 31st.',
      'Dates here are text in YYYY-MM-DD form, so quote them.',
      "WHERE order_date BETWEEN '2024-03-01' AND '2024-03-31'",
    ],
    orderMatters: true,
    whyItMatters: 'Every monthly report is a date range, and the inclusive end is where the off-by-one hides.',
  },
  {
    id: 'in-list-membership',
    track: 'Querying',
    title: 'Matching a set with IN',
    concept:
      'When you want several specific values, IN is shorter and clearer than a chain of ORs: '
      + '"status IN (\'pending\', \'shipped\')" beats "status = \'pending\' OR status = \'shipped\'". '
      + 'The list can hold numbers or text, and can even be a whole subquery — you will meet that later.',
    task: 'Count orders whose status is pending or shipped, as open_orders.',
    solutionSql: "SELECT COUNT(*) AS open_orders FROM orders WHERE status IN ('pending', 'shipped');",
    hints: [
      'Put both statuses in one IN list.',
      'Text values need single quotes.',
      "SELECT COUNT(*) AS open_orders FROM orders WHERE status IN ('pending','shipped');",
    ],
    orderMatters: false,
    whyItMatters: 'Status filters are the most common filter in any operational system.',
  },
  {
    id: 'not-in-and-the-null-trap',
    track: 'Querying',
    title: 'NOT IN, and the NULL that empties it',
    concept:
      'NOT IN looks like the obvious opposite of IN, and usually is. But it has a famous trap: if the list contains '
      + 'even one NULL, the whole condition becomes unknown for every row and you get ZERO rows back — not an error, '
      + 'just silence. The reason is the NULL rule: "is x not equal to something unknown?" cannot be answered. '
      + 'When the list comes from a subquery that might contain NULLs, use NOT EXISTS instead.',
    task: 'Count orders whose status is NOT pending and NOT cancelled, as settled.',
    solutionSql: "SELECT COUNT(*) AS settled FROM orders WHERE status NOT IN ('pending', 'cancelled');",
    hints: [
      'NOT IN takes the same list form as IN.',
      'Both statuses go in one list.',
      "SELECT COUNT(*) AS settled FROM orders WHERE status NOT IN ('pending','cancelled');",
    ],
    orderMatters: false,
    whyItMatters: 'A NOT IN over a nullable subquery returning nothing is a genuinely hard bug to spot.',
  },
  {
    id: 'like-wildcards-deep',
    track: 'Querying',
    title: 'Pattern matching beyond %',
    concept:
      'LIKE compares text against a pattern. % stands for any run of characters, including none. _ stands for '
      + 'exactly one character, so \'A_\' matches a two-character word starting with A. In SQLite, LIKE ignores case '
      + 'for plain English letters, so \'a%\' and \'A%\' behave the same. To search for a literal % you need an escape '
      + "character: LIKE '%10\\%%' ESCAPE '\\'.",
    task: 'Show name and email for customers whose email ends in .com, alphabetically by name.',
    solutionSql: "SELECT name, email FROM customers WHERE email LIKE '%.com' ORDER BY name;",
    hints: [
      'The pattern anchors at the end, so the wildcard goes first.',
      "The pattern is '%.com'.",
      "SELECT name, email FROM customers WHERE email LIKE '%.com' ORDER BY name;",
    ],
    orderMatters: true,
    whyItMatters: 'Searching a text field is the single most common thing users ask an application to do.',
  },
  {
    id: 'sorting-by-multiple-keys',
    track: 'Querying',
    title: 'Sorting by more than one thing',
    concept:
      'ORDER BY takes a list. The second column only decides the order of rows that tie on the first, the third '
      + 'breaks ties on the second, and so on. Each column gets its own direction: ASC for smallest first (the '
      + 'default) or DESC for largest first. Adding a final unique column makes the order stable — otherwise rows '
      + 'that tie can come back in a different order each run.',
    task: 'Show country, city and name for all customers, ordered by country, then city, then name.',
    solutionSql: 'SELECT country, city, name FROM customers ORDER BY country, city, name;',
    hints: [
      'Give ORDER BY all three columns, separated by commas.',
      'The order of the columns is the order of precedence.',
      'ORDER BY country, city, name',
    ],
    orderMatters: true,
    whyItMatters: 'Unstable sort order makes paged results silently repeat or skip rows.',
  },
  {
    id: 'limit-offset-paging',
    track: 'Querying',
    title: 'Paging with LIMIT and OFFSET',
    concept:
      'LIMIT caps how many rows come back; OFFSET skips that many first. Page 1 is LIMIT 10 OFFSET 0, page 2 is '
      + 'LIMIT 10 OFFSET 10, and so on. The critical part everyone forgets: paging WITHOUT an ORDER BY is meaningless, '
      + 'because the database is free to return rows in any order, so the same row can appear on two pages while '
      + 'another never appears at all.',
    task: 'Show the SECOND page of 5 products ordered by price descending — that is rows 6 to 10. Return name and price.',
    solutionSql: 'SELECT name, price FROM products ORDER BY price DESC LIMIT 5 OFFSET 5;',
    hints: [
      'Page size 5, so skip the first 5.',
      'LIMIT 5 OFFSET 5, after the ORDER BY.',
      'SELECT name, price FROM products ORDER BY price DESC LIMIT 5 OFFSET 5;',
    ],
    orderMatters: true,
    whyItMatters: 'Every "next page" button in every application is this query.',
  },
  {
    id: 'custom-sort-order-with-case',
    track: 'Querying',
    title: 'Sorting by business priority, not the alphabet',
    concept:
      'Alphabetical order is rarely what a human wants. Order statuses read naturally as pending, shipped, '
      + 'delivered, cancelled — but alphabetically that is cancelled, delivered, pending, shipped. CASE lets you '
      + 'attach a sort number to each value and order by that number instead. The CASE never has to appear in the '
      + 'output; ORDER BY can use an expression directly.',
    task: 'Show id, status and total for the 8 most recent orders, sorted pending, shipped, delivered, cancelled.',
    solutionSql:
      'SELECT id, status, total FROM orders\n'
      + 'ORDER BY CASE status WHEN \'pending\' THEN 1 WHEN \'shipped\' THEN 2 '
      + "WHEN 'delivered' THEN 3 ELSE 4 END, order_date DESC LIMIT 8;",
    hints: [
      'CASE status WHEN ... THEN ... END produces a number per row.',
      'Put that whole CASE expression inside ORDER BY.',
      "ORDER BY CASE status WHEN 'pending' THEN 1 WHEN 'shipped' THEN 2 WHEN 'delivered' THEN 3 ELSE 4 END",
    ],
    orderMatters: true,
    whyItMatters: 'Workflow states almost never sort alphabetically into the order people think in.',
  },
  {
    id: 'text-extraction',
    track: 'Querying',
    title: 'Pulling a piece out of a string',
    concept:
      'instr(text, needle) returns the position where needle first appears, or 0 if it does not. substr(text, start, '
      + 'length) cuts a piece out, counting from 1. Together they extract fields from text: to get the domain from an '
      + 'email, find the @ and take everything after it. length(text) gives the total, so "everything after" is '
      + 'length minus the position.',
    task: 'Show each distinct email domain (the part after @) as domain, with how many customers use it, as customers.',
    solutionSql:
      "SELECT substr(email, instr(email, '@') + 1) AS domain, COUNT(*) AS customers\n"
      + 'FROM customers GROUP BY domain ORDER BY customers DESC, domain;',
    hints: [
      "instr(email, '@') gives the position of the @.",
      'substr from one character after that, with no length, means "to the end".',
      "substr(email, instr(email, '@') + 1) AS domain",
    ],
    orderMatters: true,
    whyItMatters: 'Splitting text nobody designed for splitting is most of real-world data cleaning.',
  },
  {
    id: 'numbers-and-casting',
    track: 'Querying',
    title: 'Rounding, and the integer division trap',
    concept:
      'ROUND(x, n) rounds to n decimal places — essential for money, where 19.989999 must print as 19.99. '
      + 'The trap is division: in SQL, an integer divided by an integer gives an INTEGER, so 7/2 is 3, not 3.5. '
      + 'The fix is to make one side a decimal, either by multiplying by 1.0 or with CAST(x AS REAL).',
    task: 'Show the average order total rounded to 2 decimal places as avg_total, and 7/2 as int_div and 7*1.0/2 as real_div.',
    solutionSql: 'SELECT ROUND(AVG(total), 2) AS avg_total, 7/2 AS int_div, 7*1.0/2 AS real_div FROM orders;',
    hints: [
      'ROUND takes the value and the number of places.',
      'Compare 7/2 against 7*1.0/2 in the same SELECT.',
      'SELECT ROUND(AVG(total), 2) AS avg_total, 7/2 AS int_div, 7*1.0/2 AS real_div FROM orders;',
    ],
    orderMatters: false,
    whyItMatters: 'Integer division silently produces wrong percentages in more reports than anyone admits.',
  },
  {
    id: 'date-parts-and-buckets',
    track: 'Querying',
    title: 'Slicing dates into parts',
    concept:
      'strftime(format, date) pulls pieces out of a date: %Y is the four-digit year, %m the month, %d the day, '
      + "%W the week number and %w the weekday (0 is Sunday). Grouping by strftime('%Y-%m', order_date) gives you a "
      + 'month-by-month report. Because the parts come back as text, sort them as text — which works, since a '
      + 'zero-padded month sorts correctly.',
    task: 'Show each month as month and the number of orders as orders, for 2024, oldest month first.',
    solutionSql:
      "SELECT strftime('%Y-%m', order_date) AS month, COUNT(*) AS orders\n"
      + 'FROM orders GROUP BY month ORDER BY month;',
    hints: [
      "strftime('%Y-%m', order_date) gives '2024-03'.",
      'Group by that expression and count.',
      "SELECT strftime('%Y-%m', order_date) AS month, COUNT(*) AS orders FROM orders GROUP BY month ORDER BY month;",
    ],
    orderMatters: true,
    whyItMatters: 'Monthly trend is the single most requested chart in any business.',
  },
  {
    id: 'date-arithmetic',
    track: 'Querying',
    title: 'Measuring the gap between two dates',
    concept:
      'julianday(date) converts a date to a number of days, so subtracting two of them gives the days between. '
      + "date(d, '+7 days') moves a date, and accepts modifiers like '-1 month' or 'start of month'. "
      + 'This is how you answer questions like "how long between signing up and ordering" — the kind of number '
      + 'that tells you whether onboarding is working.',
    task: 'For each customer with orders, show name and the whole number of days between signup_date and their first order, as days_to_first_order. Show the 5 fastest.',
    solutionSql:
      'SELECT c.name, CAST(julianday(MIN(o.order_date)) - julianday(c.signup_date) AS INTEGER) AS days_to_first_order\n'
      + 'FROM customers c JOIN orders o ON o.customer_id = c.id\n'
      + 'GROUP BY c.id, c.name ORDER BY days_to_first_order, c.name LIMIT 5;',
    hints: [
      'MIN(order_date) per customer is their first order.',
      'julianday of each date, subtracted, gives days.',
      'CAST(julianday(MIN(o.order_date)) - julianday(c.signup_date) AS INTEGER)',
    ],
    orderMatters: true,
    whyItMatters: 'Time-to-first-action is how teams measure whether onboarding actually works.',
  },
];
