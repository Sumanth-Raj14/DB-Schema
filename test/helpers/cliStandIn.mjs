// Stands in for mysql and sqlcmd: says what it was started with, then answers each line typed.
import { createInterface } from 'node:readline';

const [program, ...args] = process.argv.slice(2);
const { MYSQL_PWD = null, SQLCMDPASSWORD = null } = process.env;
console.log(JSON.stringify({ program, args, MYSQL_PWD, SQLCMDPASSWORD }));
createInterface({ input: process.stdin }).on('line', (line) => {
  if (line === 'quit') process.exit(0);
  console.log(`ran ${line}`);
});
