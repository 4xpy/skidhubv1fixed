import { Router } from 'express';
import multer from 'multer';
import rateLimit from 'express-rate-limit';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';
import {
  hashPassword, checkPassword, createSession, setSessionCookie, clearSessionCookie,
  requireUser, requireAdmin, DUMMY_HASH,
} from './server_auth.js';

const USERNAME_RE = /^[A-Za-z0-9_]{3,20}$/;
const LOCK_AFTER = 10;
const LOCK_MS = 15 * 60e3;
const ALLOWED_EXT = new Set(['.lua', '.txt', '.html', '.js', '.rbxm']);
const MAX_SCRIPT_BYTES = 256 * 1024;
const MAX_MODEL_BYTES = 10 * 1024 * 1024;
const MAX_PREVIEW_BYTES = 2 * 1024 * 1024;
const RBXM_MAGIC = Buffer.from('<roblox!'); // first 8 bytes of a binary .rbxm file
const MAX_SCRIPTS_PER_USER = 200;
const MAX_REPORTS_PER_HOUR = 10;

const bad = (res, error, status = 400) => res.status(status).json({ error });
const notFound = (res) => res.status(404).json({ error: 'Not found.' });

function text(value, min, max) {
  if (typeof value !== 'string') return null;
  const t = value.trim();
  return t.length < min || t.length > max ? null : t;
}

function optText(value, max) {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' && value.trim().length <= max ? value.trim() : null;
}

const validPassword = (p) => typeof p === 'string' && p.length >= 10 && Buffer.byteLength(p, 'utf8') <= 72;
const validSafeWord = (s) => typeof s === 'string' && s.trim().length >= 6 && s.trim().length <= 60;
// Safe words are compared case-insensitively and ignore surrounding spaces, so they are easy to retype.
const normSafe = (s) => (typeof s === 'string' ? s.trim().toLowerCase() : '');
const parseId = (v) => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
};
const safeFilename = (name) => (name.replace(/[^\w.\- ]/g, '_').slice(0, 120) || 'script.lua');

// Looks at the file's first bytes, so a renamed file cannot pass as an image.
function detectImage(buf) {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp';
  return null;
}

// Shared by the owner and admin edit routes. Returns null when a value is invalid.
function editScript(row, body) {
  const title = body.title !== undefined ? text(body.title, 3, 100) : row.title;
  const description = body.description !== undefined ? optText(body.description, 500) : row.description;
  const category = body.category !== undefined ? text(body.category, 1, 40) : row.category;
  const tutorial = body.tutorial !== undefined ? optText(body.tutorial, 100) : row.tutorial;
  const visibility = body.visibility === undefined ? row.visibility
    : (['public', 'private'].includes(body.visibility) ? body.visibility : null);
  if (!title || description === null || !category || tutorial === null || !visibility) return null;
  return { title, description, category, tutorial, visibility };
}

function publicUser(u) {
  return { id: u.id, username: u.display_name, role: u.role, createdAt: u.created_at };
}

function scriptView(s) {
  return {
    id: s.id,
    title: s.title,
    description: s.description,
    category: s.category,
    tutorial: s.tutorial,
    visibility: s.visibility,
    status: s.status,
    size: s.size,
    hasPreview: Boolean(s.preview_name),
    kind: s.kind,
    views: s.views,
    originalName: s.original_name,
    createdAt: s.created_at,
    owner: s.owner,
  };
}

export function apiRouter({ db, config }) {
  const r = Router();

  const authLimiter = rateLimit({
    windowMs: 15 * 60e3,
    limit: config.authRateLimit ?? 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: 'Too many requests. Try again later.' },
  });
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_MODEL_BYTES, files: 2 },
  });

  const removeFile = (name) => unlink(path.join(config.uploadDir, name)).catch(() => {});
  const audit = (actorId, action, target) => {
    db.prepare('INSERT INTO audit_log (actor_id, action, target) VALUES (?, ?, ?)').run(actorId, action, target ?? null);
  };
  const loadUser = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const loadScript = (id) => db.prepare(
    'SELECT s.*, u.display_name AS owner FROM scripts s JOIN users u ON u.id = s.user_id WHERE s.id = ?',
  ).get(id);

  function canRead(row, user) {
    if (!row) return false;
    if (user && (user.id === row.user_id || user.role === 'admin')) return true;
    return row.visibility === 'public' && row.status === 'active';
  }

  // Counts failed passwords and safe words together. After 10 misses the account locks for 15 minutes.
  function recordFailure(user) {
    const failed = user.failed_logins + 1;
    const lockedUntil = failed >= LOCK_AFTER ? Date.now() + LOCK_MS : null;
    db.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
      .run(lockedUntil ? 0 : failed, lockedUntil, user.id);
  }
  const isLocked = (user) => user.locked_until && user.locked_until > Date.now();

  // ---------- Accounts ----------

  r.post('/auth/register', authLimiter, async (req, res, next) => {
    try {
      const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
      if (!USERNAME_RE.test(username)) return bad(res, 'Username: 3 to 20 letters, numbers or underscores.');
      if (!validPassword(req.body.password)) return bad(res, 'Password must be 10 to 72 characters.');
      if (!validSafeWord(req.body.safeWord)) {
        return bad(res, 'Safe word must be 6 to 60 characters. You need it to reset your password.');
      }
      if (db.prepare('SELECT id FROM users WHERE username = ?').get(username)) {
        return bad(res, 'That username is taken.', 409);
      }
      const [passwordHash, safeWordHash] = await Promise.all([
        hashPassword(req.body.password),
        hashPassword(normSafe(req.body.safeWord)),
      ]);
      // The account named in ADMIN_USERNAME becomes admin when it signs up. Set it before anyone else registers that name.
      const isAdmin = config.adminUsername && username.toLowerCase() === config.adminUsername.toLowerCase();
      const info = db.prepare('INSERT INTO users (username, display_name, password_hash, safe_word_hash, role) VALUES (?, ?, ?, ?, ?)')
        .run(username, username, passwordHash, safeWordHash, isAdmin ? 'admin' : 'user');
      const user = loadUser(Number(info.lastInsertRowid));
      const { token, csrf } = createSession(db, user.id);
      setSessionCookie(res, token, config.cookieSecure);
      res.status(201).json({ user: publicUser(user), csrfToken: csrf });
    } catch (err) {
      next(err);
    }
  });

  r.post('/auth/login', authLimiter, async (req, res, next) => {
    try {
      const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
      const password = typeof req.body.password === 'string' ? req.body.password : '';
      const user = username ? db.prepare('SELECT * FROM users WHERE username = ?').get(username) : undefined;
      if (!user) {
        await checkPassword(password, DUMMY_HASH);
        return bad(res, 'Username or password is incorrect.', 401);
      }
      if (isLocked(user)) return bad(res, 'Too many failed attempts. Try again in 15 minutes.', 429);
      if (!(await checkPassword(password, user.password_hash))) {
        recordFailure(user);
        return bad(res, 'Username or password is incorrect.', 401);
      }
      db.prepare('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = ?').run(user.id);
      const { token, csrf } = createSession(db, user.id);
      setSessionCookie(res, token, config.cookieSecure);
      res.json({ user: publicUser(user), csrfToken: csrf });
    } catch (err) {
      next(err);
    }
  });

  r.post('/auth/logout', (req, res) => {
    if (req.session) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(req.session.tokenHash);
    clearSessionCookie(res, config.cookieSecure);
    res.json({ ok: true });
  });

  // Forgot password: username + safe word, then a new password.
  r.post('/auth/reset', authLimiter, async (req, res, next) => {
    try {
      const username = typeof req.body.username === 'string' ? req.body.username.trim() : '';
      const wrong = 'Username or safe word is incorrect.';
      if (!validPassword(req.body.newPassword)) return bad(res, 'New password must be 10 to 72 characters.');
      const user = username ? db.prepare('SELECT * FROM users WHERE username = ?').get(username) : undefined;
      if (!user || !user.safe_word_hash) {
        await checkPassword(normSafe(req.body.safeWord), DUMMY_HASH);
        return bad(res, wrong, 401);
      }
      if (isLocked(user)) return bad(res, 'Too many failed attempts. Try again in 15 minutes.', 429);
      if (!(await checkPassword(normSafe(req.body.safeWord), user.safe_word_hash))) {
        recordFailure(user);
        return bad(res, wrong, 401);
      }
      const hash = await hashPassword(req.body.newPassword);
      db.prepare('UPDATE users SET password_hash = ?, failed_logins = 0, locked_until = NULL WHERE id = ?').run(hash, user.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      res.json({ message: 'Password updated. Log in with your new password.' });
    } catch (err) {
      next(err);
    }
  });

  r.get('/me', (req, res) => {
    res.json({ user: req.user, csrfToken: req.session?.csrfToken ?? null });
  });

  r.post('/account/password', requireUser, async (req, res, next) => {
    try {
      const row = loadUser(req.user.id);
      if (!(await checkPassword(String(req.body.current ?? ''), row.password_hash))) {
        return bad(res, 'Current password is incorrect.', 403);
      }
      if (!validPassword(req.body.password)) return bad(res, 'New password must be 10 to 72 characters.');
      const hash = await hashPassword(req.body.password);
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.user.id);
      // Sign out every other device; keep this one.
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(req.user.id, req.session.tokenHash);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  r.post('/account/safe-word', requireUser, async (req, res, next) => {
    try {
      const row = loadUser(req.user.id);
      if (!(await checkPassword(String(req.body.password ?? ''), row.password_hash))) {
        return bad(res, 'Password is incorrect.', 403);
      }
      if (!validSafeWord(req.body.safeWord)) return bad(res, 'Safe word must be 6 to 60 characters.');
      const hash = await hashPassword(normSafe(req.body.safeWord));
      db.prepare('UPDATE users SET safe_word_hash = ? WHERE id = ?').run(hash, req.user.id);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  r.get('/account/export', requireUser, async (req, res, next) => {
    try {
      const user = db.prepare('SELECT id, username, role, created_at FROM users WHERE id = ?').get(req.user.id);
      const scripts = db.prepare('SELECT * FROM scripts WHERE user_id = ?').all(req.user.id);
      const withContent = await Promise.all(scripts.map(async (s) => {
        const bytes = await readFile(path.join(config.uploadDir, s.stored_name)).catch(() => null);
        return {
          ...scriptView({ ...s, owner: user.username }),
          content: bytes && s.kind !== 'model' ? bytes.toString('utf8') : null,
          contentBase64: bytes && s.kind === 'model' ? bytes.toString('base64') : undefined,
        };
      }));
      const reports = db.prepare('SELECT script_id, reason, created_at FROM reports WHERE reporter_id = ?').all(req.user.id);
      res.setHeader('Content-Disposition', 'attachment; filename="my-data.json"');
      res.json({ exportedAt: new Date().toISOString(), user, scripts: withContent, reportsFiled: reports });
    } catch (err) {
      next(err);
    }
  });

  r.delete('/account', requireUser, async (req, res, next) => {
    try {
      const row = loadUser(req.user.id);
      if (!(await checkPassword(String(req.body.password ?? ''), row.password_hash))) {
        return bad(res, 'Password is incorrect.', 403);
      }
      const files = db.prepare('SELECT stored_name, preview_name FROM scripts WHERE user_id = ?').all(req.user.id);
      // Cascades remove sessions, scripts and reports filed by this user.
      db.prepare('DELETE FROM users WHERE id = ?').run(req.user.id);
      await Promise.all(files.flatMap((f) => [f.stored_name, f.preview_name].filter(Boolean).map(removeFile)));
      clearSessionCookie(res, config.cookieSecure);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  // ---------- Scripts and models ----------

  r.get('/scripts', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 100) : '';
    const category = typeof req.query.category === 'string' ? req.query.category.trim().slice(0, 40) : '';
    const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
    const rows = db.prepare(`
      SELECT s.*, u.display_name AS owner FROM scripts s JOIN users u ON u.id = s.user_id
      WHERE s.visibility = 'public' AND s.status = 'active'
        AND (s.title LIKE ? ESCAPE '\\' OR s.description LIKE ? ESCAPE '\\')
        AND (? = '' OR s.category = ?)
      ORDER BY s.created_at DESC LIMIT 200`).all(like, like, category, category);
    res.json({ scripts: rows.map(scriptView) });
  });

  r.get('/scripts/trending', (req, res) => {
    const rows = db.prepare(`SELECT s.*, u.display_name AS owner FROM scripts s JOIN users u ON u.id = s.user_id
      WHERE s.visibility = 'public' AND s.status = 'active'
      ORDER BY s.views DESC, s.created_at DESC LIMIT 6`).all();
    res.json({ scripts: rows.map(scriptView) });
  });

  r.get('/scripts/categories', (req, res) => {
    const rows = db.prepare("SELECT DISTINCT category FROM scripts WHERE visibility = 'public' AND status = 'active' ORDER BY category").all();
    res.json({ categories: rows.map((row) => row.category) });
  });

  r.get('/scripts/mine', requireUser, (req, res) => {
    const rows = db.prepare('SELECT s.*, u.display_name AS owner FROM scripts s JOIN users u ON u.id = s.user_id WHERE s.user_id = ? ORDER BY s.created_at DESC')
      .all(req.user.id);
    res.json({ scripts: rows.map(scriptView) });
  });

  r.post('/scripts', requireUser,
    upload.fields([{ name: 'file', maxCount: 1 }, { name: 'preview', maxCount: 1 }]),
    async (req, res, next) => {
      try {
        const file = req.files?.file?.[0];
        let preview = req.files?.preview?.[0];
        if (preview && preview.size === 0) preview = null; // empty file input from the browser
        if (!file) return bad(res, 'Choose a file to upload.');
        const ext = path.extname(file.originalname).toLowerCase();
        if (!ALLOWED_EXT.has(ext)) return bad(res, 'Allowed file types: .lua, .txt, .html, .js, .rbxm.');
        if (file.size === 0) return bad(res, 'The file is empty.');
        const kind = ext === '.rbxm' ? 'model' : 'script';

        if (kind === 'model') {
          if (file.size < 8 || !file.buffer.subarray(0, 8).equals(RBXM_MAGIC)) {
            return bad(res, 'This is not a valid binary .rbxm file.');
          }
          if (!preview) return bad(res, 'Roblox models need a thumbnail image.');
        } else {
          if (file.size > MAX_SCRIPT_BYTES) return bad(res, 'Script is too large. The limit is 256 KB.', 413);
          if (file.buffer.includes(0)) return bad(res, 'This file looks like binary data, not text.');
          try {
            new TextDecoder('utf-8', { fatal: true }).decode(file.buffer);
          } catch {
            return bad(res, 'The file must be UTF-8 text.');
          }
        }

        let previewType = null;
        if (preview) {
          if (preview.size > MAX_PREVIEW_BYTES) return bad(res, 'Thumbnail is too large. The limit is 2 MB.', 413);
          previewType = detectImage(preview.buffer);
          if (!previewType) return bad(res, 'Thumbnail must be a PNG, JPEG or WebP image.');
        }

        const title = text(req.body.title, 3, 100);
        const description = optText(req.body.description, 500);
        const category = optText(req.body.category, 40) || 'Uncategorized';
        const tutorial = optText(req.body.tutorial, 100);
        const visibility = req.body.visibility === 'public' ? 'public' : 'private';
        if (!title) return bad(res, 'Title must be 3 to 100 characters.');
        if (description === null || tutorial === null) return bad(res, 'Description or tutorial is too long.');

        const count = db.prepare('SELECT COUNT(*) AS n FROM scripts WHERE user_id = ?').get(req.user.id).n;
        if (count >= MAX_SCRIPTS_PER_USER) return bad(res, `You can keep up to ${MAX_SCRIPTS_PER_USER} uploads. Delete some first.`, 429);

        // Random names on disk, never the user's filenames. Files live outside the public folder.
        const storedName = randomBytes(24).toString('hex') + '.dat';
        const previewName = preview ? randomBytes(24).toString('hex') + '.img' : null;
        await writeFile(path.join(config.uploadDir, storedName), file.buffer, { flag: 'wx', mode: 0o600 });
        if (preview) await writeFile(path.join(config.uploadDir, previewName), preview.buffer, { flag: 'wx', mode: 0o600 });

        const info = db.prepare(`INSERT INTO scripts
          (user_id, title, description, category, tutorial, visibility, stored_name, original_name, size, preview_name, preview_type, kind)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
          req.user.id, title, description, category, tutorial, visibility,
          storedName, path.basename(file.originalname).slice(0, 255), file.size, previewName, previewType, kind,
        );
        res.status(201).json({ script: scriptView(loadScript(Number(info.lastInsertRowid))) });
      } catch (err) {
        next(err);
      }
    });

  async function sendScript(req, res, asAttachment) {
    const id = parseId(req.params.id);
    const row = id ? loadScript(id) : null;
    if (!row || !canRead(row, req.user)) return notFound(res);
    if (!asAttachment && row.kind === 'model') {
      return res.status(415).json({ error: 'This is a Roblox model. Download it to use it in Studio.' });
    }
    if (req.user?.role === 'admin' && req.user.id !== row.user_id) audit(req.user.id, 'script.view', `script:${row.id}`);
    if (req.user?.id !== row.user_id) db.prepare('UPDATE scripts SET views = views + 1 WHERE id = ?').run(row.id);
    const body = await readFile(path.join(config.uploadDir, row.stored_name));
    res.setHeader('Content-Type', row.kind === 'model' ? 'application/octet-stream' : 'text/plain; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (asAttachment) res.setHeader('Content-Disposition', `attachment; filename="${safeFilename(row.original_name)}"`);
    res.send(body);
  }

  r.get('/scripts/:id/content', (req, res, next) => sendScript(req, res, false).catch(next));
  r.get('/scripts/:id/download', (req, res, next) => sendScript(req, res, true).catch(next));

  r.get('/scripts/:id/preview', async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const row = id ? loadScript(id) : null;
      if (!row || !row.preview_name || !canRead(row, req.user)) return notFound(res);
      const body = await readFile(path.join(config.uploadDir, row.preview_name));
      res.setHeader('Content-Type', row.preview_type);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
      res.setHeader('Cache-Control', 'private, no-cache');
      res.send(body);
    } catch (err) {
      next(err);
    }
  });

  r.patch('/scripts/:id', requireUser, (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? loadScript(id) : null;
    if (!row || row.user_id !== req.user.id) return notFound(res);
    const f = editScript(row, req.body);
    if (!f) return bad(res, 'Check the values you changed.');
    db.prepare('UPDATE scripts SET title = ?, description = ?, category = ?, tutorial = ?, visibility = ? WHERE id = ?')
      .run(f.title, f.description, f.category, f.tutorial, f.visibility, id);
    res.json({ script: scriptView(loadScript(id)) });
  });

  r.delete('/scripts/:id', requireUser, async (req, res, next) => {
    try {
      const id = parseId(req.params.id);
      const row = id ? loadScript(id) : null;
      const isAdmin = req.user.role === 'admin';
      if (!row || (row.user_id !== req.user.id && !isAdmin)) return notFound(res);
      db.prepare('DELETE FROM scripts WHERE id = ?').run(id);
      await Promise.all([row.stored_name, row.preview_name].filter(Boolean).map(removeFile));
      if (row.user_id !== req.user.id) audit(req.user.id, 'script.delete', `script:${id}`);
      res.json({ ok: true });
    } catch (err) {
      next(err);
    }
  });

  r.post('/scripts/:id/report', requireUser, (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? loadScript(id) : null;
    if (!row || !canRead(row, req.user)) return notFound(res);
    const reason = text(req.body.reason, 10, 500);
    if (!reason) return bad(res, 'Describe the problem in 10 to 500 characters.');
    const recent = db.prepare("SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ? AND created_at >= datetime('now', '-1 hour')")
      .get(req.user.id).n;
    if (recent >= MAX_REPORTS_PER_HOUR) return bad(res, 'You have sent too many reports. Try again later.', 429);
    db.prepare('INSERT INTO reports (script_id, reporter_id, reason) VALUES (?, ?, ?)').run(id, req.user.id, reason);
    res.status(201).json({ ok: true });
  });

  // ---------- Admin ----------

  const admin = Router();
  admin.use(requireUser, requireAdmin);

  admin.get('/overview', (req, res) => {
    const n = (sql) => db.prepare(sql).get().n;
    res.json({
      users: n('SELECT COUNT(*) AS n FROM users'),
      scripts: n('SELECT COUNT(*) AS n FROM scripts'),
      hiddenScripts: n("SELECT COUNT(*) AS n FROM scripts WHERE status = 'hidden'"),
      openReports: n("SELECT COUNT(*) AS n FROM reports WHERE status = 'open'"),
    });
  });

  admin.get('/reports', (req, res) => {
    const rows = db.prepare(`
      SELECT r.id, r.reason, r.created_at, s.id AS script_id, s.title, s.status AS script_status, u.display_name AS reporter
      FROM reports r JOIN scripts s ON s.id = r.script_id LEFT JOIN users u ON u.id = r.reporter_id
      WHERE r.status = 'open' ORDER BY r.created_at`).all();
    res.json({ reports: rows });
  });

  admin.post('/reports/:id/close', (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return notFound(res);
    db.prepare("UPDATE reports SET status = 'closed' WHERE id = ?").run(id);
    audit(req.user.id, 'report.close', `report:${id}`);
    res.json({ ok: true });
  });

  function setScriptStatus(status) {
    return (req, res) => {
      const id = parseId(req.params.id);
      if (!id || !loadScript(id)) return notFound(res);
      db.prepare('UPDATE scripts SET status = ? WHERE id = ?').run(status, id);
      audit(req.user.id, `script.${status}`, `script:${id}`);
      res.json({ ok: true });
    };
  }
  admin.post('/scripts/:id/hide', setScriptStatus('hidden'));
  admin.post('/scripts/:id/restore', setScriptStatus('active'));

  admin.get('/scripts', (req, res) => {
    const rows = db.prepare(`SELECT s.*, u.display_name AS owner FROM scripts s JOIN users u ON u.id = s.user_id
      ORDER BY s.created_at DESC LIMIT 500`).all();
    res.json({ scripts: rows.map((s) => ({ ...scriptView(s), ownerName: s.owner })) });
  });

  admin.patch('/scripts/:id', (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? loadScript(id) : null;
    if (!row) return notFound(res);
    const f = editScript(row, req.body);
    if (!f) return bad(res, 'Check the values you changed.');
    db.prepare('UPDATE scripts SET title = ?, description = ?, category = ?, tutorial = ?, visibility = ? WHERE id = ?')
      .run(f.title, f.description, f.category, f.tutorial, f.visibility, id);
    audit(req.user.id, 'script.edit', `script:${id}`);
    res.json({ script: scriptView(loadScript(id)) });
  });

  admin.get('/users', (req, res) => {
    const rows = db.prepare('SELECT id, display_name, role, created_at FROM users ORDER BY id LIMIT 500').all();
    res.json({
      users: rows.map((u) => ({ id: u.id, username: u.display_name, role: u.role, createdAt: u.created_at })),
    });
  });

  admin.post('/users/:id/role', (req, res) => {
    const id = parseId(req.params.id);
    const role = req.body.role;
    if (!['user', 'admin'].includes(role)) return bad(res, 'Role must be user or admin.');
    if (!id) return notFound(res);
    if (id === req.user.id) return bad(res, 'You cannot change your own role.');
    if (!loadUser(id)) return notFound(res);
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
    audit(req.user.id, 'user.role', `user:${id}->${role}`);
    res.json({ ok: true });
  });

  admin.get('/audit', (req, res) => {
    res.json({ entries: db.prepare('SELECT * FROM audit_log ORDER BY id DESC LIMIT 200').all() });
  });

  r.use('/admin', admin);

  return r;
}
