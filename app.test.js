import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb } from './server_db.js';
import { createApp } from './server_app.js';

let server, base, db, uploadDir, tmp;

class Client {
  constructor() { this.cookie = ''; this.csrf = null; }
  async call(method, url, { body, form } = {}) {
    const headers = { 'X-Requested-With': 'fetch' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.csrf && method !== 'GET') headers['X-CSRF-Token'] = this.csrf;
    let payload;
    if (form) payload = form;
    else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(base + url, { method, headers, body: payload, redirect: 'manual' });
    for (const c of res.headers.getSetCookie()) {
      const m = /^sid=([^;]*)/.exec(c);
      if (m) this.cookie = m[1] ? `sid=${m[1]}` : '';
    }
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, data, headers: res.headers };
  }
  // Registers (which also logs in) and remembers the session.
  async register(username, password = PW, safeWord = SAFE) {
    const r = await this.call('POST', '/api/auth/register', { body: { username, password, safeWord } });
    if (r.status === 201) this.csrf = r.data.csrfToken;
    return r;
  }
  async login(username, password = PW) {
    const r = await this.call('POST', '/api/auth/login', { body: { username, password } });
    if (r.status === 200) this.csrf = r.data.csrfToken;
    return r;
  }
}

const PW = 'correct-horse-battery';
const SAFE = 'blue giraffe 42';
const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('not-really-pixels')]);
const RBXM_BYTES = Buffer.concat([Buffer.from('<roblox!'), Buffer.from([0x89, 0xff, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

function uploadForm(content, name, extra = {}) {
  const fd = new FormData();
  fd.append('title', extra.title ?? 'Test script');
  fd.append('description', extra.description ?? 'A test script');
  fd.append('category', extra.category ?? 'Data');
  fd.append('tutorial', 'Test tutorial');
  fd.append('visibility', extra.visibility ?? 'public');
  fd.append('file', new Blob([content]), name);
  if (extra.preview) fd.append('preview', new Blob([extra.preview]), extra.previewName || 'preview.png');
  return fd;
}

before(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), 'hub-test-'));
  uploadDir = path.join(tmp, 'uploads');
  mkdirSync(uploadDir, { recursive: true });
  db = openDb(':memory:');
  const app = createApp({ db, config: { appUrl: 'http://test.local', cookieSecure: false, trustProxy: false, uploadDir, authRateLimit: 1000, adminUsername: 'chief' } });
  await new Promise((resolve) => {
    server = app.listen(0, () => { base = `http://127.0.0.1:${server.address().port}`; resolve(); });
  });
});

after(() => {
  server?.close();
  rmSync(tmp, { recursive: true, force: true });
});

test('registration needs a username, password and safe word, and logs the user in', async () => {
  const c = new Client();
  assert.equal((await c.register('ab')).status, 400, 'username too short');
  assert.equal((await c.register('bad name!')).status, 400, 'username has invalid characters');
  assert.equal((await c.register('alice', 'short')).status, 400, 'password too short');
  assert.equal((await c.call('POST', '/api/auth/register', { body: { username: 'alice', password: PW, safeWord: 'abc' } })).status, 400, 'safe word too short');
  const ok = await c.register('alice');
  assert.equal(ok.status, 201);
  assert.equal(ok.data.user.username, 'alice');
  assert.equal((await c.call('GET', '/api/me')).data.user.username, 'alice');
});

test('usernames are unique and not case sensitive', async () => {
  const dup = await new Client().register('ALICE');
  assert.equal(dup.status, 409);
});

test('login works straight away, with no email step', async () => {
  const c = new Client();
  assert.equal((await c.login('alice', 'wrong-password-1')).status, 401);
  assert.equal((await c.login('alice')).status, 200);
});

test('a user can upload right after signing up', async () => {
  const c = new Client();
  await c.register('bob');
  const up = await c.call('POST', '/api/scripts', { form: uploadForm('print("hi")', 'hi.lua', { title: 'Hello bob', visibility: 'public' }) });
  assert.equal(up.status, 201);
});

test('uploads without a session are refused', async () => {
  assert.equal((await new Client().call('POST', '/api/scripts', { form: uploadForm('print(1)', 'a.lua') })).status, 401);
});

test('state-changing requests without the header are blocked', async () => {
  assert.equal((await fetch(base + '/api/auth/logout', { method: 'POST' })).status, 403);
});

test('security headers and CSP are set', async () => {
  const res = await fetch(base + '/api/me', { headers: { 'X-Requested-With': 'fetch' } });
  assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
  assert.equal(res.headers.get('x-powered-by'), null);
});

test('lockout after ten wrong passwords', async () => {
  const c = new Client();
  for (let i = 0; i < 10; i++) assert.equal((await c.login('alice', 'wrong-password-1')).status, 401);
  assert.equal((await c.login('alice')).status, 429);
  db.prepare('UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE username = ?').run('alice');
});

test('forgot password: wrong safe word is refused, correct one resets and signs out other sessions', async () => {
  const c = new Client();
  assert.equal((await c.call('POST', '/api/auth/reset', { body: { username: 'alice', safeWord: 'wrong words', newPassword: 'brand-new-pass-1' } })).status, 401);
  assert.equal((await c.call('POST', '/api/auth/reset', { body: { username: 'alice', safeWord: '  BLUE Giraffe 42 ', newPassword: 'brand-new-pass-1' } })).status, 200);
  assert.equal((await new Client().login('alice', PW)).status, 401, 'old password stops working');
  assert.equal((await new Client().login('alice', 'brand-new-pass-1')).status, 200, 'new password works');
});

test('change password and change safe word from the account', async () => {
  const c = new Client();
  await c.login('alice', 'brand-new-pass-1');
  assert.equal((await c.call('POST', '/api/account/password', { body: { current: 'nope-nope-nope', password: 'third-pass-word-1' } })).status, 403);
  assert.equal((await c.call('POST', '/api/account/password', { body: { current: 'brand-new-pass-1', password: 'third-pass-word-1' } })).status, 200);
  assert.equal((await c.call('POST', '/api/account/safe-word', { body: { password: 'third-pass-word-1', safeWord: 'new safe phrase' } })).status, 200);
  assert.equal((await new Client().call('POST', '/api/auth/reset', { body: { username: 'alice', safeWord: 'new safe phrase', newPassword: 'fourth-pass-word-1' } })).status, 200);
});

let erin, htmlId, previewedId, privateId, modelId;

test('HTML and JS upload as plain text and are never served as web pages', async () => {
  erin = new Client();
  await erin.register('erin');
  const h = await erin.call('POST', '/api/scripts', { form: uploadForm('<script>alert(1)</script>', 'page.html', { title: 'Html page', visibility: 'public' }) });
  assert.equal(h.status, 201);
  htmlId = h.data.script.id;
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('console.log("hi")', 'tool.js', { title: 'Js tool', visibility: 'public' }) })).status, 201);
  const view = await new Client().call('GET', `/api/scripts/${htmlId}/content`);
  assert.match(view.headers.get('content-type'), /^text\/plain/);
  assert.equal(view.headers.get('x-content-type-options'), 'nosniff');
  const dl = await new Client().call('GET', `/api/scripts/${htmlId}/download`);
  assert.match(dl.headers.get('content-disposition'), /^attachment/);
});

test('bad files are rejected: wrong type, binary, empty, too big', async () => {
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('MZ', 'virus.exe') })).status, 400);
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('ab\0cd', 'bin.lua') })).status, 400);
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('', 'empty.lua') })).status, 400);
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('x'.repeat(300 * 1024), 'big.lua') })).status, 413);
});

test('uploaded files are stored outside the public folder under random names', () => {
  for (const name of readdirSync(uploadDir)) assert.match(name, /^[a-f0-9]{48}\.(dat|img)$/);
});

test('preview images are checked by content and served with safe headers', async () => {
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('print(1)', 'fake.lua', { preview: 'just text', previewName: 'fake.png' }) })).status, 400);
  const up = await erin.call('POST', '/api/scripts', { form: uploadForm('print("with preview")', 'shot.lua', { title: 'With preview', visibility: 'public', preview: PNG_BYTES, previewName: 'shot.png' }) });
  assert.equal(up.status, 201);
  assert.equal(up.data.script.hasPreview, true);
  previewedId = up.data.script.id;
  const img = await new Client().call('GET', `/api/scripts/${previewedId}/preview`);
  assert.equal(img.headers.get('content-type'), 'image/png');
  assert.match(img.headers.get('content-security-policy'), /default-src 'none'/);
});

test('private scripts are visible only to their owner; public ones appear in the library', async () => {
  const p = await erin.call('POST', '/api/scripts', { form: uploadForm('-- secret', 'secret.lua', { visibility: 'private', title: 'Secret thing' }) });
  privateId = p.data.script.id;
  assert.equal((await erin.call('GET', `/api/scripts/${privateId}/content`)).data, '-- secret');
  assert.equal((await new Client().call('GET', `/api/scripts/${privateId}/content`)).status, 404);
  const list = await new Client().call('GET', '/api/scripts?q=html');
  assert.ok(list.data.scripts.some((s) => s.id === htmlId));
  assert.ok(!(await new Client().call('GET', '/api/scripts')).data.scripts.some((s) => s.id === privateId));
});

test('other users cannot edit or delete someone else’s upload', async () => {
  const mallory = new Client();
  await mallory.register('mallory');
  assert.equal((await mallory.call('PATCH', `/api/scripts/${htmlId}`, { body: { title: 'Hacked' } })).status, 404);
  assert.equal((await mallory.call('DELETE', `/api/scripts/${htmlId}`)).status, 404);
});

test('owners can rename and change visibility', async () => {
  const r = await erin.call('PATCH', `/api/scripts/${privateId}`, { body: { title: 'Renamed secret', visibility: 'public' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.script.title, 'Renamed secret');
  await erin.call('PATCH', `/api/scripts/${privateId}`, { body: { visibility: 'private' } });
});

test('RBXM models need the Roblox header and a thumbnail, and download only', async () => {
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm(RBXM_BYTES, 'cool.rbxm', { title: 'Cool model' }) })).status, 400, 'no thumbnail');
  assert.equal((await erin.call('POST', '/api/scripts', { form: uploadForm('plain', 'fake.rbxm', { title: 'Fake model', preview: PNG_BYTES }) })).status, 400, 'no header');
  const ok = await erin.call('POST', '/api/scripts', { form: uploadForm(RBXM_BYTES, 'cool.rbxm', { title: 'Cool model', visibility: 'public', preview: PNG_BYTES, previewName: 'thumb.png' }) });
  assert.equal(ok.status, 201);
  assert.equal(ok.data.script.kind, 'model');
  modelId = ok.data.script.id;
  assert.equal((await new Client().call('GET', `/api/scripts/${modelId}/content`)).status, 415);
  const dl = await new Client().call('GET', `/api/scripts/${modelId}/download`);
  assert.equal(dl.headers.get('content-type'), 'application/octet-stream');
  assert.match(dl.headers.get('content-disposition'), /cool\.rbxm/);
});

test('views count visitors, not the owner, and trending is sorted by views', async () => {
  const viewsOf = async () => (await new Client().call('GET', '/api/scripts/trending')).data.scripts.find((s) => s.id === modelId).views;
  const start = await viewsOf();
  for (let i = 0; i < 3; i++) await new Client().call('GET', `/api/scripts/${modelId}/download`);
  assert.equal(await viewsOf(), start + 3);
  await erin.call('GET', `/api/scripts/${modelId}/download`);
  assert.equal(await viewsOf(), start + 3, 'owner downloads are not counted');
  const trending = await new Client().call('GET', '/api/scripts/trending');
  assert.equal(trending.data.scripts[0].id, modelId);
  assert.ok(!trending.data.scripts.some((s) => s.visibility === 'private'));
});

test('reports work, and admin routes are closed to ordinary users', async () => {
  const rep = await new Client().register('reporter');
  assert.equal(rep.status, 201);
  const reporter = new Client();
  await reporter.login('reporter');
  assert.equal((await reporter.call('POST', `/api/scripts/${htmlId}/report`, { body: { reason: 'This is spam content' } })).status, 201);
  assert.equal((await reporter.call('GET', '/api/admin/users')).status, 403);
});

test('an admin can edit any script and delete it along with its thumbnail', async () => {
  const frank = new Client();
  await frank.register('frank');
  db.prepare("UPDATE users SET role = 'admin' WHERE username = ?").run('frank');
  await frank.login('frank');

  const list = await frank.call('GET', '/api/admin/scripts');
  assert.ok(list.data.scripts.some((s) => s.id === privateId && s.ownerName === 'erin'));

  const edit = await frank.call('PATCH', `/api/admin/scripts/${privateId}`, { body: { title: 'Renamed by admin', visibility: 'public' } });
  assert.equal(edit.data.script.title, 'Renamed by admin');
  assert.equal((await frank.call('PATCH', `/api/admin/scripts/${privateId}`, { body: { visibility: 'secret' } })).status, 400);

  const before = readdirSync(uploadDir).length;
  assert.equal((await frank.call('DELETE', `/api/scripts/${previewedId}`)).status, 200);
  assert.ok(readdirSync(uploadDir).length < before);
  assert.equal((await new Client().call('GET', `/api/scripts/${previewedId}/preview`)).status, 404);

  const log = await frank.call('GET', '/api/admin/audit');
  const actions = log.data.entries.map((e) => e.action);
  assert.ok(actions.includes('script.edit'));
  assert.ok(actions.includes('script.delete'));
});

test('data export contains content and never the password hash', async () => {
  const exp = await erin.call('GET', '/api/account/export');
  assert.equal(exp.status, 200);
  assert.ok(JSON.stringify(exp.data).includes('<script>alert(1)</script>'));
  assert.ok(!JSON.stringify(exp.data).includes('password_hash'));
});

test('account deletion needs the password and removes the user and their files', async () => {
  const before = readdirSync(uploadDir).length;
  assert.equal((await erin.call('DELETE', '/api/account', { body: { password: 'wrong-password-x' } })).status, 403);
  assert.equal(readdirSync(uploadDir).length, before, 'nothing removed on a wrong password');
  assert.equal((await erin.call('DELETE', '/api/account', { body: { password: PW } })).status, 200);
  assert.ok(readdirSync(uploadDir).length < before, 'her files are removed');
  assert.equal((await new Client().call('GET', `/api/scripts/${htmlId}/content`)).status, 404);
});

test('the account named in ADMIN_USERNAME becomes admin on sign-up', async () => {
  const c = new Client();
  const r = await c.register('Chief');
  assert.equal(r.status, 201);
  assert.equal(r.data.user.role, 'admin');
  assert.equal((await new Client().register('someoneelse')).data.user.role, 'user');
});
