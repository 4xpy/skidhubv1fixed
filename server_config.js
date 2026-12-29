import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

export function loadConfig(env = process.env) {
  const dataDir = path.resolve(root, env.DATA_DIR || './data');
  return {
    port: Number(env.PORT || 3000),
    // Render sets RENDER_EXTERNAL_URL automatically, so APP_URL is only needed elsewhere.
    appUrl: (env.APP_URL || env.RENDER_EXTERNAL_URL || 'http://localhost:3000').replace(/\/$/, ''),
    adminUsername: env.ADMIN_USERNAME || '',
    dbPath: env.DB_PATH ? path.resolve(root, env.DB_PATH) : path.join(dataDir, 'hub.sqlite'),
    uploadDir: env.UPLOAD_DIR ? path.resolve(root, env.UPLOAD_DIR) : path.join(dataDir, 'uploads'),
    cookieSecure: env.COOKIE_SECURE === 'true',
    trustProxy: env.TRUST_PROXY === 'true',
  };
}
