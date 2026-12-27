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
// Not every track needs a quiz — LearnPanel only shows a Quiz entry for tracks
// that appear here.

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
];
