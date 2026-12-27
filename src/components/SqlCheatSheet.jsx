import styles from './SqlCheatSheet.module.css';

// Static SQL quick-reference. Data-driven so the markup stays one small map.
const GROUPS = [
  {
    title: 'Querying rows',
    rows: [
      ['Select columns', 'SELECT id, name FROM users;'],
      ['Select everything', 'SELECT * FROM users;'],
      ['Filter rows', "SELECT * FROM users WHERE age >= 18;"],
      ['Combine conditions', "WHERE age >= 18 AND country = 'US';"],
      ['Match a set', "WHERE status IN ('active', 'trial');"],
      ['Range', 'WHERE price BETWEEN 10 AND 50;'],
      ['Pattern match', "WHERE name LIKE 'A%';"],
      ['Null test', 'WHERE deleted_at IS NULL;'],
      ['Sort results', 'ORDER BY created_at DESC;'],
      ['Limit / paginate', 'LIMIT 20 OFFSET 40;'],
      ['Distinct values', 'SELECT DISTINCT country FROM users;'],
    ],
  },
  {
    title: 'Aggregates & grouping',
    rows: [
      ['Count rows', 'SELECT COUNT(*) FROM orders;'],
      ['Sum / average', 'SELECT SUM(total), AVG(total) FROM orders;'],
      ['Min / max', 'SELECT MIN(price), MAX(price) FROM products;'],
      ['Group by', 'SELECT country, COUNT(*) FROM users GROUP BY country;'],
      ['Filter groups', 'GROUP BY country HAVING COUNT(*) > 100;'],
      ['WHERE vs HAVING', 'WHERE filters rows; HAVING filters groups.'],
    ],
  },
  {
    title: 'Joining tables',
    rows: [
      ['Inner join', 'SELECT * FROM orders o\n  JOIN users u ON u.id = o.user_id;'],
      ['Left join', 'SELECT * FROM users u\n  LEFT JOIN orders o ON o.user_id = u.id;'],
      ['Right join', 'SELECT * FROM users u\n  RIGHT JOIN orders o ON o.user_id = u.id;'],
      ['Full outer join', 'SELECT * FROM a\n  FULL OUTER JOIN b ON a.id = b.a_id;'],
      ['Alias tables', 'FROM orders AS o JOIN users AS u ...'],
    ],
  },
  {
    title: 'Changing data',
    rows: [
      ['Insert a row', "INSERT INTO users (name, age)\n  VALUES ('Ann', 30);"],
      ['Insert many', "INSERT INTO users (name) VALUES ('A'), ('B');"],
      ['Update rows', 'UPDATE users SET age = 31 WHERE id = 1;'],
      ['Delete rows', 'DELETE FROM users WHERE id = 1;'],
      ['Careful!', 'Always add WHERE to UPDATE / DELETE.'],
    ],
  },
  {
    title: 'Defining tables',
    rows: [
      [
        'Create table',
        'CREATE TABLE users (\n  id INTEGER PRIMARY KEY,\n  name TEXT NOT NULL,\n  email TEXT UNIQUE,\n  created_at TIMESTAMP DEFAULT now()\n);',
      ],
      [
        'Foreign key',
        'CREATE TABLE orders (\n  id INTEGER PRIMARY KEY,\n  user_id INTEGER REFERENCES users(id)\n);',
      ],
      ['Add an index', 'CREATE INDEX idx_users_email ON users(email);'],
      ['Add a column', 'ALTER TABLE users ADD COLUMN phone TEXT;'],
      ['Drop a table', 'DROP TABLE users;'],
    ],
  },
  {
    title: 'Common functions',
    rows: [
      ['Text length', 'LENGTH(name)'],
      ['Upper / lower', 'UPPER(name), LOWER(email)'],
      ['Trim spaces', 'TRIM(name)'],
      ['Concatenate', "first || ' ' || last"],
      ['Substring', 'SUBSTR(name, 1, 3)'],
      ['Replace', "REPLACE(phone, '-', '')"],
      ['Round number', 'ROUND(price, 2)'],
      ['Current time', 'CURRENT_TIMESTAMP'],
      ['Null fallback', 'COALESCE(nickname, name)'],
      ['Inline if', "CASE WHEN age >= 18 THEN 'adult' ELSE 'minor' END"],
    ],
  },
];

export default function SqlCheatSheet() {
  return (
    <div className={styles.sheet}>
      {GROUPS.map((group) => (
        <section key={group.title} className={styles.group}>
          <h3 className={styles.groupTitle}>{group.title}</h3>
          <dl className={styles.list}>
            {group.rows.map(([label, code]) => (
              <div key={label} className={styles.row}>
                <dt className={styles.label}>{label}</dt>
                <dd className={styles.codeCell}>
                  <code className={styles.code}>{code}</code>
                </dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
