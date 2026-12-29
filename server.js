import { mkdirSync } from 'node:fs';
import { loadConfig } from './server_config.js';
import { openDb } from './server_db.js';
import { createApp } from './server_app.js';

const config = loadConfig();
mkdirSync(config.uploadDir, { recursive: true, mode: 0o700 });
const db = openDb(config.dbPath);
const app = createApp({ db, config });

if (!config.cookieSecure) {
  console.warn('COOKIE_SECURE is not true. Use it in production, behind HTTPS.');
}

app.listen(config.port, () => {
  console.log(`RBXM Hub listening on port ${config.port} (${config.appUrl})`);
});
