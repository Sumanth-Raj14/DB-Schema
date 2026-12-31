// Multiple-choice quizzes, one per difficulty track. `track` ties a quiz to the
// matching lesson track so LearnPanel can render it under that track's header
// and gate its "passed" tick.
//
// Shape (consumed by quizScore.js + QuizView.jsx):
//   { track, title, pass, questions: [{ id, q, options, answer, explain }] }
//   - id      stable per-question key; scoreQuiz maps answers by it, so it MUST
//             be unique within a quiz (otherwise options share one radio group).
//   - answer  0-based index of the correct option.
//   - pass    percent needed to pass (defaults to 70 in quizScore).
//   - explain shown after submit to justify the answer (optional).
//
// Every track has one: Achievements asks for all of them before it grants the
// certificate.

export const quizzes = [
  {
    track: 'Beginner',
    title: 'Beginner Quiz',
    pass: 70,
    questions: [
      {
        id: 'beg-select',
        q: 'Which statement reads rows back out of a table?',
        options: ['GET', 'SELECT', 'READ', 'FETCH'],
        answer: 1,
        explain: 'SELECT is the SQL statement that queries rows from a table.',
      },
      {
        id: 'beg-star',
        q: 'What does SELECT * FROM products return?',
        options: [
          'Only the first column of products',
          'Every column of every row in products',
          'A single random row',
          'Only distinct rows',
        ],
        answer: 1,
        explain: 'The star (*) means "all columns", so you get every column of every row.',
      },
      {
        id: 'beg-where',
        q: 'Which clause keeps only the rows that match a condition?',
        options: ['ORDER BY', 'GROUP BY', 'WHERE', 'LIMIT'],
        answer: 2,
        explain: 'WHERE filters rows; anything that fails the condition is dropped.',
      },
      {
        id: 'beg-order',
        q: 'How do you sort results from highest price to lowest?',
        options: [
          'ORDER BY price ASC',
          'ORDER BY price DESC',
          'SORT price DOWN',
          'WHERE price DESC',
        ],
        answer: 1,
        explain: 'ORDER BY sorts; DESC makes it descending (highest first). ASC is the default.',
      },
      {
        id: 'beg-null',
        q: 'Which condition matches products with no category set?',
        options: [
          'WHERE category_id = NULL',
          'WHERE category_id == NULL',
          'WHERE category_id IS NULL',
          'WHERE category_id EMPTY',
        ],
        answer: 2,
        explain: 'NULL is never equal to anything, so you test it with IS NULL, not =.',
      },
      {
        id: 'beg-limit',
        q: 'What does LIMIT 10 do?',
        options: [
          'Skips the first 10 rows',
          'Returns at most 10 rows',
          'Requires exactly 10 rows',
          'Sorts by the 10th column',
        ],
        answer: 1,
        explain: 'LIMIT caps how many rows come back — at most 10 here.',
      },
    ],
  },
  {
    track: 'Intermediate',
    title: 'Intermediate Quiz',
    pass: 70,
    questions: [
      {
        id: 'int-count',
        q: 'Which function counts how many rows are in a result?',
        options: ['SUM()', 'COUNT()', 'TOTAL()', 'ROWS()'],
        answer: 1,
        explain: 'COUNT() returns the number of rows; SUM() adds up a numeric column.',
      },
      {
        id: 'int-groupby',
        q: 'GROUP BY country is used to…',
        options: [
          'Filter out rows for a single country',
          'Sort rows alphabetically by country',
          'Collapse rows into one group per country for aggregation',
          'Rename the country column',
        ],
        answer: 2,
        explain: 'GROUP BY collapses rows into one group per distinct value so you can aggregate each group.',
      },
      {
        id: 'int-having',
        q: 'What is the difference between WHERE and HAVING?',
        options: [
          'They are identical',
          'WHERE filters rows before grouping; HAVING filters groups after',
          'HAVING runs first, then WHERE',
          'WHERE only works with JOINs',
        ],
        answer: 1,
        explain: 'WHERE filters individual rows before grouping; HAVING filters the grouped results.',
      },
      {
        id: 'int-inner',
        q: 'An INNER JOIN returns…',
        options: [
          'All rows from the left table only',
          'Only rows that have a match in both tables',
          'All rows from both tables, matched or not',
          'Rows with no match in either table',
        ],
        answer: 1,
        explain: 'INNER JOIN keeps only rows that have a matching row on both sides.',
      },
      {
        id: 'int-left',
        q: 'A LEFT JOIN keeps…',
        options: [
          'Only matched rows',
          'Every row from the left table, with NULLs where the right has no match',
          'Every row from the right table only',
          'The smaller of the two tables',
        ],
        answer: 1,
        explain: 'LEFT JOIN keeps all left-table rows; unmatched right-side columns come back NULL.',
      },
    ],
  },
  {
    track: 'Advanced',
    title: 'Advanced Quiz',
    pass: 70,
    questions: [
      {
        id: 'adv-subquery',
        q: 'A subquery is…',
        options: [
          'A query stored as a table',
          'A query nested inside another query',
          'A query that only counts rows',
          'A comment inside SQL',
        ],
        answer: 1,
        explain: 'A subquery is a SELECT nested inside another query, e.g. in WHERE or FROM.',
      },
      {
        id: 'adv-case',
        q: 'Which clause lets you write conditional logic inline, like an if/else?',
        options: ['IF/ELSE', 'CASE WHEN … THEN … END', 'SWITCH', 'WHEN/OTHERWISE'],
        answer: 1,
        explain: 'CASE WHEN … THEN … ELSE … END is SQL\'s inline conditional expression.',
      },
      {
        id: 'adv-window',
        q: 'What does a window function (e.g. ROW_NUMBER() OVER (...)) do that GROUP BY cannot?',
        options: [
          'Delete rows',
          'Compute per-row values across a partition without collapsing the rows',
          'Create a new table',
          'Enforce a foreign key',
        ],
        answer: 1,
        explain: 'A window function computes across a set of rows but keeps every row, unlike GROUP BY which collapses them.',
      },
      {
        id: 'adv-coalesce',
        q: 'COALESCE(nickname, name) returns…',
        options: [
          'Always nickname',
          'The first non-NULL of its arguments',
          'Both values concatenated',
          'NULL if either is NULL',
        ],
        answer: 1,
        explain: 'COALESCE returns its first argument that is not NULL.',
      },
      {
        id: 'adv-correlated',
        q: 'A correlated subquery is one that…',
        options: [
          'Runs once and is cached',
          'References columns from the outer query, re-evaluated per outer row',
          'Cannot use WHERE',
          'Always returns a single number',
        ],
        answer: 1,
        explain: 'A correlated subquery references the outer query, so it is re-evaluated for each outer row.',
      },
    ],
  },
  {
    track: 'Hands-on',
    title: 'Hands-on Quiz',
    pass: 70,
    questions: [
      {
        id: 'ho-insert',
        q: 'Which statement adds a brand-new row to a table?',
        options: ['ADD ROW', 'INSERT INTO', 'CREATE ROW', 'APPEND'],
        answer: 1,
        explain: 'INSERT INTO <table> (cols) VALUES (...) adds a new row.',
      },
      {
        id: 'ho-update-where',
        q: 'You run UPDATE products SET price = 0 with no WHERE clause. What happens?',
        options: [
          'Only the first product is changed',
          'Nothing changes without a WHERE',
          'EVERY row in products is set to price 0',
          'It raises an error',
        ],
        answer: 2,
        explain: 'Without a WHERE, UPDATE (and DELETE) affect every row — always double-check the filter.',
      },
      {
        id: 'ho-delete',
        q: "Which removes only the cancelled orders?",
        options: [
          'DELETE orders WHERE status = "cancelled"',
          "DELETE FROM orders WHERE status = 'cancelled'",
          "REMOVE FROM orders WHERE status = 'cancelled'",
          "DROP FROM orders WHERE status = 'cancelled'",
        ],
        answer: 1,
        explain: "DELETE FROM <table> WHERE <condition> removes just the matching rows.",
      },
      {
        id: 'ho-ddl',
        q: 'Which statement adds a new column to an existing table?',
        options: [
          'ALTER TABLE products ADD COLUMN discount REAL',
          'UPDATE TABLE products ADD discount',
          'CREATE COLUMN discount ON products',
          'INSERT COLUMN discount INTO products',
        ],
        answer: 0,
        explain: 'ALTER TABLE … ADD COLUMN changes a table’s structure (DDL).',
      },
      {
        id: 'ho-transaction',
        q: 'What does wrapping several writes in BEGIN … COMMIT give you?',
        options: [
          'It makes the writes run faster only',
          'All the writes apply together, or none do if you ROLLBACK',
          'It creates a backup table automatically',
          'It converts the writes to read-only',
        ],
        answer: 1,
        explain: 'A transaction is atomic: COMMIT applies everything; ROLLBACK undoes the whole group.',
      },
    ],
  },
  {
    track: 'Foundations',
    title: 'Foundations Quiz',
    pass: 70,
    questions: [
      {
        id: 'fnd-once',
        q: 'Why does the shop database store each customer once and have orders point at them by id?',
        options: ['A change is made in one place, so copies cannot disagree', 'A table is not able to hold the same value twice', 'So that orders can be read without SQL', 'Because an id takes the place of an index'],
        answer: 0,
        explain: 'One stored copy means a name is fixed once, and two spellings of one customer cannot drift apart.',
      },
      {
        id: 'fnd-clauses',
        q: 'In SELECT name FROM products WHERE price < 100, which part decides which rows are kept?',
        options: ['SELECT name', 'FROM products', 'WHERE price < 100', 'The semicolon'],
        answer: 2,
        explain: 'FROM says which table, WHERE which rows, SELECT which columns.',
      },
      {
        id: 'fnd-order',
        q: 'In which order does the database actually work through these parts of a query?',
        options: ['SELECT, FROM, WHERE, ORDER BY', 'FROM, WHERE, SELECT, ORDER BY', 'WHERE, FROM, ORDER BY, SELECT', 'FROM, SELECT, ORDER BY, WHERE'],
        answer: 1,
        explain: 'Rows are fetched, filtered, turned into output columns and then sorted.',
      },
      {
        id: 'fnd-alias',
        q: 'What does AS change in SELECT price * stock AS stock_value FROM products?',
        options: ['The heading of that column in the result, and nothing stored', 'The name of the column in the table', 'The values saved in the database', 'The type of the price column'],
        answer: 0,
        explain: 'AS renames a column of the output only.',
      },
      {
        id: 'fnd-null',
        q: 'Which condition finds the rows where email has no value (NULL)?',
        options: ['email = NULL', "email = ''", 'email = 0', 'email IS NULL'],
        answer: 3,
        explain: 'NULL means unknown, so = NULL is never true. IS NULL asks about the state.',
      },
    ],
  },
  {
    track: 'Querying',
    title: 'Querying Quiz',
    pass: 70,
    questions: [
      {
        id: 'qry-andor',
        q: 'How does the database read a OR b AND c?',
        options: ['(a OR b) AND c', 'a OR (b AND c)', 'Strictly from left to right', 'As an error until brackets are added'],
        answer: 1,
        explain: 'AND binds tighter than OR. Brackets say what you mean.',
      },
      {
        id: 'qry-between',
        q: 'Which prices does price BETWEEN 10 AND 20 keep?',
        options: ['Above 10 and below 20, without the ends', 'From 10 up to, but not including, 20', 'From 10 to 20, both ends included', 'Only exactly 10 and exactly 20'],
        answer: 2,
        explain: 'BETWEEN a AND b is shorthand for >= a AND <= b.',
      },
      {
        id: 'qry-not-in',
        q: 'What does WHERE x NOT IN (1, 2, NULL) keep?',
        options: ['Every row where x is neither 1 nor 2', 'Only the rows where x is NULL', 'Nothing: it raises an error', 'No rows at all'],
        answer: 3,
        explain: 'Whether x differs from an unknown value cannot be answered, so no row passes.',
      },
      {
        id: 'qry-paging',
        q: 'With an ORDER BY, which rows does LIMIT 10 OFFSET 20 return?',
        options: ['Rows 21 to 30', 'Rows 20 to 30', 'Rows 10 to 20', 'Rows 11 to 30'],
        answer: 0,
        explain: 'OFFSET skips 20 rows first, then LIMIT takes 10.',
      },
      {
        id: 'qry-division',
        q: 'In SQLite, what is 7 / 2?',
        options: ['3.5', '4', '3', 'An error'],
        answer: 2,
        explain: 'An integer divided by an integer gives an integer. Make one side a decimal to get 3.5.',
      },
    ],
  },
  {
    track: 'Aggregation',
    title: 'Aggregation Quiz',
    pass: 70,
    questions: [
      {
        id: 'agg-distinct',
        q: 'Which counts how many different customers have placed an order?',
        options: ['COUNT(*)', 'COUNT(customer_id)', 'COUNT(DISTINCT customer_id)', 'SUM(customer_id)'],
        answer: 2,
        explain: 'COUNT(*) counts rows; COUNT(DISTINCT …) counts different values.',
      },
      {
        id: 'agg-group',
        q: 'With GROUP BY country, which of these may stand in SELECT without an aggregate around it?',
        options: ['country', 'Any column of the table', 'The primary key of the rows', 'None of the columns'],
        answer: 0,
        explain: 'Only a grouped column has one value for the whole group.',
      },
      {
        id: 'agg-case',
        q: "What does SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) give?",
        options: ['The total value of cancelled orders', 'The number of cancelled rows', 'The number of all rows', '1 if any row is cancelled, otherwise 0'],
        answer: 1,
        explain: 'Each cancelled row adds 1 and every other row adds 0.',
      },
      {
        id: 'agg-window',
        q: 'How does SUM(total) OVER (PARTITION BY customer_id) differ from grouping by customer_id?',
        options: ['It returns one row for each customer', 'It adds all customers together', 'It cannot be used beside other columns', 'It keeps every order row and shows the customer total on each'],
        answer: 3,
        explain: 'A window function computes across rows without collapsing them.',
      },
      {
        id: 'agg-percent',
        q: 'part and whole are integers. Why write 100.0 * part / whole?',
        options: ['So the division is done in decimals and the fraction is kept', 'So that NULL counts as zero', 'So the result is rounded to two places', 'Because SUM only accepts decimals'],
        answer: 0,
        explain: 'With integers only, everything after the decimal point is thrown away.',
      },
    ],
  },
  {
    track: 'Relationships',
    title: 'Relationships Quiz',
    pass: 70,
    questions: [
      {
        id: 'rel-fk',
        q: 'orders.customer_id holds values of customers.id. What is it?',
        options: ['A primary key of orders', 'An index', 'A foreign key', 'A view'],
        answer: 2,
        explain: 'A foreign key holds another table’s primary key, which links the two rows.',
      },
      {
        id: 'rel-left',
        q: 'A customer has no orders. What does customers LEFT JOIN orders do with that customer?',
        options: ['Leaves the customer out', 'Keeps the customer, with NULL in the order columns', 'Keeps the customer, with zeros in the order columns', 'Raises an error'],
        answer: 1,
        explain: 'LEFT keeps every row of the left table; INNER would drop this one.',
      },
      {
        id: 'rel-missing',
        q: 'Which is the safe way to list customers who never ordered, even where NULLs are involved?',
        options: ['NOT EXISTS with a subquery that refers to the customer', 'An INNER JOIN to orders', 'NOT IN with a subquery that can return NULL', 'WHERE orders = NULL'],
        answer: 0,
        explain: 'NOT EXISTS keeps a row when the subquery finds nothing, NULLs or not.',
      },
      {
        id: 'rel-self',
        q: 'What is needed to join a table to itself?',
        options: ['UNION instead of JOIN', 'A second primary key', 'A LEFT JOIN, never an INNER JOIN', 'A different alias for each copy'],
        answer: 3,
        explain: 'Without aliases the database cannot tell which copy a column belongs to.',
      },
      {
        id: 'rel-union',
        q: 'What is the difference between UNION and UNION ALL?',
        options: ['UNION ALL removes duplicate rows and UNION keeps them', 'UNION joins side by side and UNION ALL stacks', 'UNION removes duplicate rows and UNION ALL keeps them', 'UNION ALL allows different numbers of columns'],
        answer: 2,
        explain: 'UNION ALL skips the removal of duplicates, which also makes it faster.',
      },
    ],
  },
  {
    track: 'Design',
    title: 'Design Quiz',
    pass: 70,
    questions: [
      {
        id: 'dsg-1nf',
        q: "A tags column holds 'red,large,sale'. What does it break?",
        options: ['First normal form: one value in each cell', 'Third normal form only', 'The rule for foreign keys', 'Nothing: a list is an ordinary value'],
        answer: 0,
        explain: 'A list in one cell cannot be joined or indexed; give each value its own row.',
      },
      {
        id: 'dsg-3nf',
        q: 'Why keep category_id in products and the category name only in categories?',
        options: ['Text is not allowed to repeat in a table', 'A rename happens in one place and cannot leave two answers', 'So that products needs no primary key', 'Text columns cannot be selected in a join'],
        answer: 1,
        explain: 'Each fact is stored once, with the key it belongs to.',
      },
      {
        id: 'dsg-price',
        q: 'Why does order_items store unit_price when products already has a price?',
        options: ['It is a mistake that should be removed', 'To make inserting orders faster', 'Because a join cannot read prices', 'An order must keep what was charged, even after the price changes'],
        answer: 3,
        explain: 'The two columns answer different questions: the price now, and the price paid.',
      },
      {
        id: 'dsg-check',
        q: 'Which of these refuses a row whose price is below zero?',
        options: ['UNIQUE', 'NOT NULL', 'CHECK (price >= 0)', 'DEFAULT 0'],
        answer: 2,
        explain: 'CHECK enforces a rule on the values of a row.',
      },
      {
        id: 'dsg-index',
        q: 'What does an index cost?',
        options: ['Slower writes and extra disk space', 'Slower searches on the indexed column', 'The table can no longer be updated', 'Nothing, so index every column'],
        answer: 0,
        explain: 'Every insert, update and delete must maintain the index too.',
      },
    ],
  },
  {
    track: 'Operations',
    title: 'Operations Quiz',
    pass: 70,
    questions: [
      {
        id: 'ops-atomic',
        q: 'Money is taken from one account and added to another. Why put both statements in one transaction?',
        options: ['So that they run at the same time', 'So that either both happen or neither does', 'So that no WHERE clause is needed', 'So that the balances are cached'],
        answer: 1,
        explain: 'A transaction is one indivisible unit.',
      },
      {
        id: 'ops-rollback',
        q: 'After BEGIN, an UPDATE changed far too many rows. What undoes it before anything is committed?',
        options: ['COMMIT', 'DELETE', 'ROLLBACK', 'DROP TABLE'],
        answer: 2,
        explain: 'ROLLBACK abandons everything done since BEGIN.',
      },
      {
        id: 'ops-scan',
        q: 'EXPLAIN QUERY PLAN answers SCAN orders. What does that mean?',
        options: ['Every row of orders will be read', 'An index will lead straight to the rows', 'The query has a syntax error', 'The orders table is locked'],
        answer: 0,
        explain: 'SCAN reads the whole table; SEARCH … USING INDEX jumps to the rows.',
      },
      {
        id: 'ops-index',
        q: 'A big table is scanned for a query with a WHERE clause. What is the usual remedy?',
        options: ['Add DISTINCT to the query', 'Remove the WHERE clause', 'Put the query in a transaction', 'Index the column the WHERE filters on'],
        answer: 3,
        explain: 'An index lets the database find the matching rows without reading them all.',
      },
      {
        id: 'ops-params',
        q: 'How should a value typed by a user get into a query?',
        options: ['Glued into the SQL text', 'Sent separately, through a placeholder such as ? or $1', 'Glued in after its spaces are removed', 'Used as a column name'],
        answer: 1,
        explain: 'Sent separately, a value is only ever a value, never part of the statement.',
      },
    ],
  },
];
