// Guided "build one query" walkthroughs: each assembles a single query one
// clause at a time so the learner watches it grow. Every step.sql is a COMPLETE,
// runnable read-only SELECT against data/learn.db (see scripts/seed-learn-db.mjs)
// that adds exactly ONE new idea to the previous step and returns >=1 row.

export const walkthroughs = [
  {
    id: 'revenue-per-category',
    title: 'Revenue per category',
    goal: 'Find total and average catalog value each product category carries, ranked highest first.',
    steps: [
      {
        title: 'Start from the products table',
        explain:
          'Every query starts with the rows you care about. Here that is the catalog itself — one row per product, with its price.',
        sql: 'SELECT id, name, category_id, price\nFROM products;',
      },
      {
        title: 'Join in the category name',
        explain:
          'products only stores category_id, a number. JOIN to categories on that id so each row also shows the human-readable category name.',
        sql:
          "SELECT p.name AS product, c.name AS category, p.price\n" +
          'FROM products p\n' +
          'JOIN categories c ON p.category_id = c.id;',
      },
      {
        title: 'Filter to products in stock',
        explain:
          'WHERE keeps only the rows worth counting. We drop anything with zero stock so the revenue view reflects sellable inventory.',
        sql:
          "SELECT p.name AS product, c.name AS category, p.price\n" +
          'FROM products p\n' +
          'JOIN categories c ON p.category_id = c.id\n' +
          'WHERE p.stock > 0;',
      },
      {
        title: 'Collapse to one row per category',
        explain:
          'GROUP BY folds all the product rows of a category into a single group. Now we have one row per category instead of one per product.',
        sql:
          'SELECT c.name AS category\n' +
          'FROM products p\n' +
          'JOIN categories c ON p.category_id = c.id\n' +
          'WHERE p.stock > 0\n' +
          'GROUP BY c.name;',
      },
      {
        title: 'Add the totals for each group',
        explain:
          'With rows grouped, aggregates summarise each group: SUM adds up every price in the category, AVG gives the typical price.',
        sql:
          'SELECT c.name AS category,\n' +
          '       SUM(p.price) AS total_value,\n' +
          '       AVG(p.price) AS avg_price\n' +
          'FROM products p\n' +
          'JOIN categories c ON p.category_id = c.id\n' +
          'WHERE p.stock > 0\n' +
          'GROUP BY c.name;',
      },
      {
        title: 'Rank the categories highest first',
        explain:
          'ORDER BY sorts the finished summary so the most valuable category sits on top — the answer to "which category carries the most".',
        sql:
          'SELECT c.name AS category,\n' +
          '       SUM(p.price) AS total_value,\n' +
          '       AVG(p.price) AS avg_price\n' +
          'FROM products p\n' +
          'JOIN categories c ON p.category_id = c.id\n' +
          'WHERE p.stock > 0\n' +
          'GROUP BY c.name\n' +
          'ORDER BY total_value DESC;',
      },
    ],
  },

  {
    id: 'top-customers-by-spend',
    title: 'Top 5 customers by spend',
    goal: 'Rank the five customers who have spent the most across all their non-cancelled orders.',
    steps: [
      {
        title: 'Start from the orders table',
        explain:
          'Spend lives in orders — each row is one order with its total. That is where the money numbers come from.',
        sql: 'SELECT id, customer_id, status, total\nFROM orders;',
      },
      {
        title: 'Join in the customer',
        explain:
          'An order only knows its customer_id. JOIN to customers so each order carries the buyer\'s name instead of a bare id.',
        sql:
          "SELECT o.id, c.name AS customer, o.status, o.total\n" +
          'FROM orders o\n' +
          'JOIN customers c ON o.customer_id = c.id;',
      },
      {
        title: 'Drop cancelled orders',
        explain:
          'Cancelled orders never earned money, so WHERE filters them out before we start adding totals up.',
        sql:
          "SELECT o.id, c.name AS customer, o.total\n" +
          'FROM orders o\n' +
          'JOIN customers c ON o.customer_id = c.id\n' +
          "WHERE o.status <> 'cancelled';",
      },
      {
        title: 'Group the orders by customer',
        explain:
          'GROUP BY gathers every order that belongs to the same customer into one group, ready to be summed.',
        sql:
          'SELECT c.name AS customer\n' +
          'FROM orders o\n' +
          'JOIN customers c ON o.customer_id = c.id\n' +
          "WHERE o.status <> 'cancelled'\n" +
          'GROUP BY c.id, c.name;',
      },
      {
        title: 'Sum each customer\'s spend',
        explain:
          'SUM(total) adds up all of a customer\'s order totals into a single lifetime-spend figure per group.',
        sql:
          'SELECT c.name AS customer,\n' +
          '       SUM(o.total) AS total_spent\n' +
          'FROM orders o\n' +
          'JOIN customers c ON o.customer_id = c.id\n' +
          "WHERE o.status <> 'cancelled'\n" +
          'GROUP BY c.id, c.name;',
      },
      {
        title: 'Take the top 5 spenders',
        explain:
          'ORDER BY ... DESC puts the biggest spenders first, and LIMIT 5 keeps only the top five — the leaderboard we wanted.',
        sql:
          'SELECT c.name AS customer,\n' +
          '       SUM(o.total) AS total_spent\n' +
          'FROM orders o\n' +
          'JOIN customers c ON o.customer_id = c.id\n' +
          "WHERE o.status <> 'cancelled'\n" +
          'GROUP BY c.id, c.name\n' +
          'ORDER BY total_spent DESC\n' +
          'LIMIT 5;',
      },
    ],
  },

  {
    id: 'monthly-order-volume-2024',
    title: 'Monthly order volume in 2024',
    goal: 'Count how many orders were placed in each month of 2024, listed in calendar order.',
    steps: [
      {
        title: 'Start from the orders table',
        explain:
          'One row per order, each stamped with an order_date. That date column is the raw material for a monthly report.',
        sql: 'SELECT id, order_date, total\nFROM orders;',
      },
      {
        title: 'Derive the month from the date',
        explain:
          "strftime('%Y-%m', order_date) trims each full date down to a year-month label like 2024-03, the bucket we will count by.",
        sql:
          "SELECT id, order_date, strftime('%Y-%m', order_date) AS month\n" +
          'FROM orders;',
      },
      {
        title: 'Keep only 2024 orders',
        explain:
          'WHERE restricts the rows to the 2024 calendar year, so no stray earlier or later date sneaks into the report.',
        sql:
          "SELECT id, order_date, strftime('%Y-%m', order_date) AS month\n" +
          'FROM orders\n' +
          "WHERE order_date >= '2024-01-01' AND order_date <= '2024-12-31';",
      },
      {
        title: 'Group the orders by month',
        explain:
          'GROUP BY month collapses all orders sharing a year-month into one group — one row per month instead of per order.',
        sql:
          "SELECT strftime('%Y-%m', order_date) AS month\n" +
          'FROM orders\n' +
          "WHERE order_date >= '2024-01-01' AND order_date <= '2024-12-31'\n" +
          'GROUP BY month;',
      },
      {
        title: 'Count the orders in each month',
        explain:
          'COUNT(*) tallies how many order rows fell into each monthly group — the volume figure the report is about.',
        sql:
          "SELECT strftime('%Y-%m', order_date) AS month,\n" +
          '       COUNT(*) AS order_count\n' +
          'FROM orders\n' +
          "WHERE order_date >= '2024-01-01' AND order_date <= '2024-12-31'\n" +
          'GROUP BY month;',
      },
      {
        title: 'Sort into calendar order',
        explain:
          'ORDER BY month sorts the months chronologically so the finished report reads January through December.',
        sql:
          "SELECT strftime('%Y-%m', order_date) AS month,\n" +
          '       COUNT(*) AS order_count\n' +
          'FROM orders\n' +
          "WHERE order_date >= '2024-01-01' AND order_date <= '2024-12-31'\n" +
          'GROUP BY month\n' +
          'ORDER BY month;',
      },
    ],
  },
];
