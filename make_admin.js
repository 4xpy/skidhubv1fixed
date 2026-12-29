import { loadConfig } from './server_config.js';
import { openDb } from './server_db.js';

const username = (process.argv[2] || '').trim();
if (!username) {
  console.error('Usage: npm run make-admin -- your_username');
  process.exit(1);
}

const db = openDb(loadConfig().dbPath);
const result = db.prepare("UPDATE users SET role = 'admin' WHERE username = ?").run(username);
if (Number(result.changes) === 0) {
  console.error('No account with that username. Register on the site first, then run this again.');
  process.exit(1);
}
console.log(`${username} is now an admin. You can log in right away.`);
