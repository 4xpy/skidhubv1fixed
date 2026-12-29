# RBXM Hub

A Roblox script and model hub with username accounts, safe-word password reset, script and model uploads, moderation, an admin area, data export, account deletion and legal pages.

The backend is Node.js with Express and the built-in SQLite database. The frontend is plain HTML, CSS and JavaScript, served by the same server. All files sit in the top level of the project folder.

## What is included

- **Accounts:** username and password sign-up, no email needed. A **safe word**, chosen at sign-up, resets a forgotten password. Change your password or safe word from the account page. Account deletion.
- **Security:** bcrypt password hashing (cost 12), passwords 10 to 72 characters, random session tokens stored hashed, httpOnly SameSite cookies, CSRF tokens and a required request header on every state-changing call, login lockout after 10 failures, rate limiting, a Content-Security-Policy, and generic responses on login and reset. Only the public pages and fonts are served; server code, `package.json` and `.env` are never sent to visitors.
- **Uploads:** `.lua`, `.txt`, `.html` or `.js` scripts (256 KB limit), and `.rbxm` Roblox models (10 MB, binary, must have a thumbnail). Thumbnails and optional script previews are PNG, JPEG or WebP (2 MB), checked by file content. HTML and JS are stored and shared as text and never run on the site. Files are stored under random names outside the public pages. Private uploads are visible only to their owner and admins.
- **Look and feel:** light and dark mode (follows the device by default, with a toggle in the top bar that is remembered in the browser), smooth transitions, and motion turned off for visitors who set reduced motion.
- **Library:** a Trending section, search and category filter, view code, copy, download and report.
- **Admin:** overview, report queue, an editable table of every upload (name, description, category, tutorial, visibility, with Save, Hide/Restore and Delete), user list with role changes, and an audit log. Every admin edit, delete and view of someone else's upload is recorded.
- **Privacy:** data export as JSON (includes upload contents, never password hashes) and account deletion that removes files.
- **Legal pages:** privacy policy, terms, cookie policy and imprint, as drafts with highlighted placeholders. They are not legal advice and are not claimed to be compliant.

## Requirements

- Node.js 22.13 or newer. Node prints an "ExperimentalWarning" for its built-in SQLite module. This is expected on Node 22.

## Run locally

```bash
npm install
npm start          # then open http://localhost:3000
```

Register on the site. Without an email service, nothing is emailed, and no email is needed.

Run the tests:

```bash
npm test
```

## Create an admin

Admin is not granted from the website. Register first with the username you want, then run this on the computer or server that runs the site:

```bash
npm run make-admin -- your_username
```

Log out and log back in to see the Admin link.

On Render, set `ADMIN_USERNAME` instead. The account with that username becomes admin when it signs up.

## Deploy

### Render (free, public URL like https://rbxm-hub.onrender.com)

1. Create a new GitHub repository and upload every file in the project (not the zip itself). `.env` and `data` are excluded by `.gitignore`.
2. In Render, choose **New → Blueprint**, connect the repository, and click **Apply**. `render.yaml` sets up the service and its settings. Leave **Blueprint Path** as `render.yaml`.
3. When Render asks for `ADMIN_USERNAME`, type the username you will register with.
4. Open the URL Render shows, and register with that username.

The free plan has no disk, so accounts and uploads are erased whenever the site restarts or redeploys, and the site sleeps after inactivity. For permanent data, change the plan to `starter`, add a disk mounted at `/var/data`, and set `DATA_DIR=/var/data`.

### Your own server

1. Put Nginx, Caddy or another reverse proxy with HTTPS in front of the app. Set `COOKIE_SECURE=true` and `APP_URL` to the `https://` address.
2. Set `TRUST_PROXY=true` only when the proxy sets `X-Forwarded-For`.
3. Keep `DATA_DIR` out of the web root. It holds the database and uploads. Restrict its permissions (`chmod 700`).
4. Run the app under a process manager such as systemd or pm2.
5. Back up `DATA_DIR` regularly and test a restore.
6. Create the admin with `npm run make-admin -- your_username`.
7. Complete the legal pages before inviting anyone.

Example Nginx location for the app on port 3000:

```nginx
server {
    listen 443 ssl;
    server_name scripts.example.com;
    # ssl_certificate and ssl_certificate_key lines from your certificate setup
    client_max_body_size 11m;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Host $host;
    }
}
```

## Project layout

Everything is in the top level:

- `server.js`: server entry point
- `server_app.js`: Express setup, security headers, public pages, error handling
- `server_routes.js`: all API routes (accounts, uploads, admin)
- `server_auth.js`: sessions, CSRF, password hashing, access checks
- `server_db.js`: database schema and upgrades
- `server_config.js`: settings read from environment variables
- `make_admin.js`: grants the admin role from the command line
- `client.js`, `index.html`, `style.css`, `theme.js`: the browser app
- `legal_*.html`: privacy, terms, cookies and imprint drafts
- `SFPRODISPLAY*.OTF`: fonts used by the site
- `app.test.js`: backend tests
- `render.yaml`: Render setup

## Testing status

- **Backend tests (24):** all pass with `npm test`. They cover sign-up with username and safe word, login lockout, safe-word resets, password and safe-word changes, upload validation, private and public access, RBXM models and thumbnails, views and trending, reporting, admin access and moderation, data export without password hashes, and account deletion.
- **Browser checks (14):** run in a simulated browser against the live server. They cover sign-up, login, logout, password reset, uploads, the library, View code and trending. They were not run in a real browser, so layout and mobile are untested.
- **Not tested:** HTTPS and reverse proxies, load, a penetration test, and the upload form with a real file picker.

## Before launch

**Legal (needs a qualified lawyer):**
- Privacy policy: controller details, legal basis, retention periods (including backups and logs), processors and data processing agreements.
- Terms: minimum age, liability, governing law, and how uploaded content and copyright complaints are handled.
- Imprint: under German law (§ 5 DDG), a commercial site needs the operator's details. They are left blank on purpose.
- Trademark: the site says it is not affiliated with Roblox. Check that wording.
- Cookies: only the strictly necessary `sid` cookie is set, so there is no consent banner. Re-check this if you add analytics.

**Font:** the SF Pro files come from your own copy. Check that Apple's licence allows use on a public website.

**Product gaps:**
- Uploads are not scanned for malicious code. Reports and moderators are the only safeguard. Roblox models can contain scripts that run in a game.
- No two-factor authentication.
- The audit log is never pruned. Set a retention policy.
- No total storage quota, only a limit of 200 uploads per user.
- SQLite only. For many users, move to PostgreSQL and object storage.
- Monitoring, error alerts and uptime checks are not included.
