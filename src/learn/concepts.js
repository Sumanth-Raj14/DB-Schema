// Plain-language database concept explainers.
// body is plain text (\n separates paragraphs) — rendered as text, NOT html.

export const concepts = [
  {
    id: 'keys',
    title: 'Primary & Foreign Keys',
    sections: [
      {
        heading: 'What a primary key is',
        body:
          'A primary key is the column (or set of columns) that uniquely identifies each row in a table. No two rows can share the same value, and it can never be empty (NULL).\n' +
          'Think of it as the row\'s ID badge. In a users table, an id column like 1, 2, 3 is the primary key: given an id you always land on exactly one row.',
      },
      {
        heading: 'Natural vs surrogate keys',
        body:
          'A natural key is real-world data that happens to be unique — an email address, a country code.\n' +
          'A surrogate key is a meaningless number the database generates for you (auto-increment id, UUID). Surrogate keys are usually safer: real-world values change (people switch emails) but a surrogate id never has to.',
      },
      {
        heading: 'What a foreign key is',
        body:
          'A foreign key is a column in one table that points at the primary key of another table. It is how tables link together.\n' +
          'Example: an orders table has a user_id column. Each order\'s user_id equals the id of the user who placed it. That is a foreign key from orders.user_id to users.id.',
      },
      {
        heading: 'Why they matter',
        body:
          'A foreign key constraint makes the database enforce the link. You cannot insert an order for user_id 999 if no user 999 exists, and (depending on the rule you set) deleting a user can be blocked or can cascade to delete their orders.\n' +
          'This is referential integrity: the database guarantees the connections between rows stay valid, so your data never points at things that are not there.',
      },
    ],
  },
  {
    id: 'joins',
    title: 'JOIN Types',
    sections: [
      {
        heading: 'What a JOIN does',
        body:
          'A JOIN combines rows from two tables by matching a value they share — almost always a foreign key matching a primary key. It lets you answer questions that span tables, like "show each order together with the customer\'s name".',
      },
      {
        heading: 'The worked example',
        body:
          'Two tables.\n' +
          'users: (1, Ann), (2, Ben), (3, Cy)\n' +
          'orders: (100, user_id 1), (101, user_id 1), (102, user_id 2)\n' +
          'Note: Cy (3) has no orders, and every order belongs to a real user.\n' +
          'We join on users.id = orders.user_id.',
      },
      {
        heading: 'INNER JOIN',
        body:
          'Keeps only rows that match on BOTH sides.\n' +
          'Result: Ann/100, Ann/101, Ben/102. Cy is dropped (no orders).\n' +
          'Use it when you only care about records that have a partner on the other side.',
      },
      {
        heading: 'LEFT JOIN',
        body:
          'Keeps every row from the LEFT table; fills the right side with NULL when there is no match.\n' +
          'Result: Ann/100, Ann/101, Ben/102, Cy/NULL.\n' +
          'This is the everyday workhorse: "list all users and their orders, including users with none". Add WHERE orders.id IS NULL to find users who never ordered.',
      },
      {
        heading: 'RIGHT JOIN',
        body:
          'Mirror image of LEFT: keeps every row from the RIGHT table, NULLs the left when unmatched.\n' +
          'With our data every order has a user, so the result matches INNER JOIN. RIGHT JOIN is rarely used — most people just flip the tables and write a LEFT JOIN instead.',
      },
      {
        heading: 'FULL (OUTER) JOIN',
        body:
          'Keeps every row from BOTH tables, matching where possible and NULLing whichever side is missing.\n' +
          'Result: Ann/100, Ann/101, Ben/102, and Cy/NULL. If an order existed with no matching user, it would appear too as NULL/that-order.\n' +
          'Use it to find mismatches on either side. (SQLite and MySQL historically lack it; you emulate it with a LEFT JOIN UNION a RIGHT JOIN.)',
      },
    ],
  },
  {
    id: 'indexes',
    title: 'Indexes',
    sections: [
      {
        heading: 'What an index is',
        body:
          'An index is a separate, sorted lookup structure the database keeps alongside a table, like the index at the back of a book. Instead of scanning every page to find a topic, you jump to the right page directly.\n' +
          'Without an index, finding rows means reading the whole table top to bottom (a "full table scan"). With one, the database goes straight to the matching rows.',
      },
      {
        heading: 'Why and when to add one',
        body:
          'Add an index on columns you frequently search, filter, or join on — anything in a WHERE, JOIN, or ORDER BY that runs often on a big table.\n' +
          'Primary keys are indexed automatically. Foreign key columns are prime candidates because you join on them constantly. A column with many distinct values (like email) benefits far more than one with few (like a yes/no flag).',
      },
      {
        heading: 'The tradeoffs',
        body:
          'Indexes are not free.\n' +
          'They take disk space (a copy of the indexed columns, kept sorted).\n' +
          'They slow down writes: every INSERT, UPDATE, or DELETE must also update every index on that table.\n' +
          'So index the columns you read by, not every column. On a table that is write-heavy and rarely queried, extra indexes cost more than they save.',
      },
      {
        heading: 'Rule of thumb',
        body:
          'Start with none beyond the primary key. When a query on a large table feels slow, look at which column it filters or joins on and index that. Measure before and after — an index that the database never uses is pure overhead.',
      },
    ],
  },
  {
    id: 'normalization',
    title: 'Normalization',
    sections: [
      {
        heading: 'What it is and why',
        body:
          'Normalization is organizing tables so each fact is stored in exactly one place. The goal is to remove redundancy — the same information copied into many rows — because duplicated data drifts out of sync and is a nightmare to update.\n' +
          'The rules come in numbered "normal forms". Each one builds on the previous.',
      },
      {
        heading: '1NF — First Normal Form',
        body:
          'Rule: each cell holds a single value, and each row is unique.\n' +
          'Bad: a phone_numbers column containing "555-1000, 555-2000".\n' +
          'Fixed: split into separate rows (or a separate phones table), one number per row. No lists crammed into one cell.',
      },
      {
        heading: '2NF — Second Normal Form',
        body:
          'Rule: be in 1NF, and every non-key column must depend on the WHOLE primary key, not just part of it. (Only matters when the key is made of multiple columns.)\n' +
          'Bad: an order_items table keyed on (order_id, product_id) that also stores product_name — product_name depends only on product_id, not the whole key.\n' +
          'Fixed: move product_name to a products table keyed on product_id.',
      },
      {
        heading: '3NF — Third Normal Form',
        body:
          'Rule: be in 2NF, and non-key columns must depend on the key ONLY — not on other non-key columns.\n' +
          'Bad: an employees table storing dept_id and dept_name. dept_name depends on dept_id, not on the employee.\n' +
          'Fixed: keep dept_id in employees and put dept_name in a departments table. The name lives in one place.',
      },
      {
        heading: 'How far to go',
        body:
          '3NF is the practical target for most applications: it kills the common update anomalies without over-splitting your data.\n' +
          'Sometimes you deliberately break the rules ("denormalize") — copying a value to avoid an expensive join in a read-heavy report. That is a conscious speed tradeoff, not a default.',
      },
    ],
  },
  {
    id: 'transactions',
    title: 'Transactions & ACID',
    sections: [
      {
        heading: 'What a transaction is',
        body:
          'A transaction groups several statements into one all-or-nothing unit. Either every statement succeeds and the changes are saved (COMMIT), or something fails and the database undoes all of them (ROLLBACK), as if none had run.\n' +
          'The classic example: moving money. Debit account A, credit account B. If the credit fails after the debit, you must not leave the money vanished — the whole transaction rolls back.',
      },
      {
        heading: 'A — Atomicity',
        body:
          'All or nothing. The statements in a transaction cannot half-apply. Either the debit AND the credit both land, or neither does.',
      },
      {
        heading: 'C — Consistency',
        body:
          'A transaction moves the database from one valid state to another, never breaking its rules. Constraints (primary keys, foreign keys, checks) hold true before and after. You cannot commit a state that violates them.',
      },
      {
        heading: 'I — Isolation',
        body:
          'Concurrent transactions do not step on each other. While one transaction is mid-flight, others should not see its half-finished changes. The database behaves as if transactions ran one after another, even when they overlap in time.',
      },
      {
        heading: 'D — Durability',
        body:
          'Once a transaction is committed, it stays committed — even if the power dies one second later. The database has written the change to permanent storage; a crash cannot lose an acknowledged commit.',
      },
      {
        heading: 'In practice',
        body:
          'You wrap work in BEGIN ... COMMIT, and ROLLBACK on error.\n' +
          'BEGIN;\n' +
          'UPDATE accounts SET balance = balance - 100 WHERE id = 1;\n' +
          'UPDATE accounts SET balance = balance + 100 WHERE id = 2;\n' +
          'COMMIT;\n' +
          'If the second UPDATE throws, you ROLLBACK and both accounts are untouched.',
      },
    ],
  },
];
