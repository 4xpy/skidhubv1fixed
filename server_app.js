import express from 'express';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sessionMiddleware, requireMutationHeaders } from './server_auth.js';
import { apiRouter } from './server_routes.js';

const root = path.dirname(fileURLToPath(import.meta.url));

// Only these files are public. Server code, package.json and .env are never served.
const PAGES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/client.js': 'client.js',
  '/style.css': 'style.css',
  '/theme.js': 'theme.js',
  '/legal/privacy.html': 'legal_privacy.html',
  '/legal/terms.html': 'legal_terms.html',
  '/legal/cookies.html': 'legal_cookies.html',
  '/legal/imprint.html': 'legal_imprint.html',
};

export function createApp({ db, config }) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', 1);

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'"],
        fontSrc: ["'self'"],
        imgSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        formAction: ["'self'"],
        baseUri: ["'self'"],
      },
    },
    strictTransportSecurity: config.cookieSecure ? undefined : false,
  }));

  app.use(express.json({ limit: '32kb' }));
  app.use((req, res, next) => {
    req.body ??= {};
    next();
  });
  app.use(sessionMiddleware(db));
  app.use('/api', rateLimit({
    windowMs: 15 * 60e3,
    limit: 600,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' },
  }));
  app.use('/api', requireMutationHeaders);
  app.use('/api', apiRouter({ db, config }));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  for (const [url, file] of Object.entries(PAGES)) {
    app.get(url, (req, res) => res.sendFile(path.join(root, file)));
  }
  app.get(/^\/(SFPRODISPLAY[A-Z]+\.OTF)$/, (req, res) => res.sendFile(path.join(root, req.params[0])));

  // Single error handler: clients get a safe message, the server log gets the detail.
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request is too large.' });
    if (err.name === 'MulterError') {
      const tooBig = err.code === 'LIMIT_FILE_SIZE';
      return res.status(tooBig ? 413 : 400).json({
        error: tooBig ? 'File is too large.' : 'Upload failed. Try again.',
      });
    }
    console.error(err);
    res.status(500).json({ error: 'Something went wrong. Please try again.' });
  });

  return app;
}
