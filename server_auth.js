import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';

export const SESSION_DAYS = 14;
const BCRYPT_COST = 12;

// Used to spend the same time on unknown usernames as on real ones, so login timing does not reveal accounts.
export const DUMMY_HASH = bcrypt.hashSync('not-a-real-password-placeholder', BCRYPT_COST);

export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export const newToken = () => randomBytes(32).toString('base64url');
export const hashPassword = (password) => bcrypt.hash(password, BCRYPT_COST);
export const checkPassword = (password, hash) => bcrypt.compare(password, hash);

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function createSession(db, userId) {
  const token = newToken();
  const csrf = newToken();
  db.prepare('INSERT INTO sessions (token_hash, user_id, csrf_token, expires_at) VALUES (?, ?, ?, ?)')
    .run(sha256(token), userId, csrf, Date.now() + SESSION_DAYS * 24 * 3600e3);
  return { token, csrf };
}

export function setSessionCookie(res, token, secure) {
  const maxAge = SESSION_DAYS * 24 * 3600;
  res.append('Set-Cookie', `sid=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${secure ? '; Secure' : ''}`);
}

export function clearSessionCookie(res, secure) {
  res.append('Set-Cookie', `sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0${secure ? '; Secure' : ''}`);
}

// Loads the logged-in user (if any) from the httpOnly session cookie.
export function sessionMiddleware(db) {
  const find = db.prepare(`
    SELECT s.csrf_token, s.expires_at, u.id, u.display_name, u.role
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`);
  const remove = db.prepare('DELETE FROM sessions WHERE token_hash = ?');
  return (req, res, next) => {
    req.session = null;
    req.user = null;
    const token = parseCookies(req.headers.cookie).sid;
    if (!token) return next();
    const tokenHash = sha256(token);
    const row = find.get(tokenHash);
    if (!row) return next();
    if (row.expires_at < Date.now()) {
      remove.run(tokenHash);
      return next();
    }
    req.session = { tokenHash, csrfToken: row.csrf_token };
    req.user = { id: row.id, username: row.display_name, role: row.role };
    next();
  };
}

// Every state-changing API call must send a custom header (blocks cross-site form posts)
// and, when logged in, the CSRF token issued with the session.
export function requireMutationHeaders(req, res, next) {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) return next();
  if (req.get('X-Requested-With') !== 'fetch') {
    return res.status(403).json({ error: 'Request blocked. Reload the page and try again.' });
  }
  if (req.session && req.get('X-CSRF-Token') !== req.session.csrfToken) {
    return res.status(403).json({ error: 'Your session token is out of date. Reload the page.' });
  }
  next();
}

export function requireUser(req, res, next) {
  if (!req.user) return res.status(401).json({ error: 'Log in to continue.' });
  next();
}

export function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') return res.status(403).json({ error: 'Admins only.' });
  next();
}
