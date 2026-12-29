"use strict";

const app = document.getElementById("app");
const nav = document.getElementById("nav");
const notice = document.getElementById("notice");
let me = null;
let csrf = null;

// Builds DOM nodes. Text is always inserted as text, never as HTML.
function el(tag, props, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

async function api(path, opts = {}) {
  const { method = "GET", body, form } = opts;
  const headers = { "X-Requested-With": "fetch" };
  if (method !== "GET" && csrf) headers["X-CSRF-Token"] = csrf;
  let payload;
  if (form) payload = form;
  else if (body !== undefined) {
    headers["Content-Type"] = "application/json";
    payload = JSON.stringify(body);
  }
  let res;
  try {
    res = await fetch("/api" + path, { method, headers, body: payload, credentials: "same-origin" });
  } catch {
    throw new Error(unreachableMessage());
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || "Something went wrong.");
    err.data = data;
    throw err;
  }
  return data;
}

function unreachableMessage() {
  if (location.protocol === "file:") {
    return "Open the site through its web address (for example http://localhost:3000), not by opening the file directly.";
  }
  return "Can't reach the server. Check that the RBXM Hub server is running and that you are using its address.";
}

let noticeTimer;
function say(message, isError = false) {
  notice.textContent = message;
  notice.className = "notice-bar show" + (isError ? " error" : "");
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => (notice.className = "notice-bar"), 5000);
}

const go = (hash) => (location.hash === hash ? route() : (location.hash = hash));
const formData = (form) => Object.fromEntries(new FormData(form));
const field = (name, label, type = "text", extra = {}) =>
  el("label", {}, label, el("input", { class: "field", name, type, "aria-label": label, ...extra }));
const btn = (label, cls = "", type = "button") => el("button", { class: `btn small ${cls}`.trim(), type }, label);

function page(...children) {
  app.replaceChildren(el("section", { class: "wrap" }, ...children));
}

function messagePage(title, message, ...extra) {
  page(el("h1", {}, title), el("p", { class: "sub" }, message), ...extra,
    el("p", {}, el("a", { href: "#/" }, "Back to the script library")));
}

function formPage(title, sub, fields, label, onSubmit, footer = []) {
  const submit = el("button", { class: "btn", type: "submit" }, label);
  const form = el("form", { class: "upform" }, ...fields, el("div", { class: "row" }, submit));
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      await onSubmit(form);
    } catch (err) {
      say(err.message, true);
    } finally {
      submit.disabled = false;
    }
  });
  page(el("h1", {}, title), sub ? el("p", { class: "sub" }, sub) : null, form,
    footer.length ? el("p", { class: "sub" }, ...footer) : null);
}

async function loadSession() {
  try {
    const data = await api("/me");
    me = data.user;
    csrf = data.csrfToken;
  } catch {
    me = null;
    csrf = null;
  }
}

function currentTheme() {
  const set = document.documentElement.getAttribute("data-theme");
  if (set === "dark" || set === "light") return set;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

function toggleTheme() {
  const next = currentTheme() === "dark" ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("theme", next); } catch { /* storage blocked: the choice lasts this visit */ }
  renderNav();
}

function renderNav() {
  // Clicking Scripts while already on it should reload the list, since the hash does not change.
  const links = [el("a", { href: "#/", onclick: (event) => {
    if (location.hash === "" || location.hash === "#/") { event.preventDefault(); route(); }
  } }, "Scripts")];
  const themeBtn = el("button", { class: "themebtn", type: "button", onclick: toggleTheme, "aria-label": "Switch between light and dark mode" },
    currentTheme() === "dark" ? "Light mode" : "Dark mode");
  links.push(themeBtn);
  if (me) {
    links.push(el("a", { href: "#/upload" }, "Upload"), el("a", { href: "#/account" }, "Account"));
    if (me.role === "admin") links.push(el("a", { href: "#/admin" }, "Admin"));
    links.push(el("button", { class: "linkbtn", type: "button", onclick: logout }, "Log out"));
  } else {
    links.push(el("a", { href: "#/login" }, "Log in"), el("a", { href: "#/register" }, "Register"));
  }
  nav.replaceChildren(...links);
}

async function logout() {
  try { await api("/auth/logout", { method: "POST" }); } catch { /* session is cleared client-side anyway */ }
  me = null;
  csrf = null;
  go("#/");
}

async function route() {
  await loadSession();
  renderNav();
  const [name = "", arg] = location.hash.replace(/^#\/?/, "").split("/");
  const views = {
    "": library, login, register, forgot, reset: forgot, upload, account, admin,
  };
  app.replaceChildren(el("section", { class: "wrap" }, el("div", { class: "skeleton" }), el("div", { class: "skeleton" })));
  try {
    await (views[name] || library)(arg);
  } catch (err) {
    messagePage("Something went wrong", err.message);
  }
}

window.addEventListener("hashchange", route);

// ---------- Script library ----------

function modelCard(s) {
  return el("article", { class: "card" },
    el("img", { class: "preview", src: `/api/scripts/${s.id}/preview`, alt: `Thumbnail of ${s.title}`, loading: "lazy" }),
    el("div", { class: "card-head" }, el("h3", {}, s.title), el("span", { class: "tag" }, "Model .rbxm")),
    el("p", {}, s.description || "No description."),
    el("p", { class: "from" }, `By ${s.owner} · ${s.views} views`),
    el("div", { class: "card-foot" }, el("a", { class: "btn small", href: `/api/scripts/${s.id}/download` }, "Download .rbxm")));
}

function scriptCard(script) {
  if (script.kind === "model") return modelCard(script);
  const codeEl = el("code");
  const pre = el("pre", { hidden: true }, codeEl);
  let cached = null;

  async function getCode() {
    if (cached === null) {
      let res;
      try {
        res = await fetch(`/api/scripts/${script.id}/content`, { credentials: "same-origin" });
      } catch {
        throw new Error(unreachableMessage());
      }
      if (!res.ok) throw new Error("Could not load this script.");
      cached = await res.text();
    }
    return cached;
  }

  const viewBtn = btn("View code", "ghost");
  viewBtn.addEventListener("click", async () => {
    try {
      codeEl.textContent = await getCode();
      pre.hidden = !pre.hidden;
      viewBtn.textContent = pre.hidden ? "View code" : "Hide code";
    } catch (err) {
      say(err.message, true);
    }
  });

  const copyBtn = btn("Copy");
  copyBtn.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(await getCode());
      say("Copied to clipboard.");
    } catch {
      say("Copy failed. Use View code and copy by hand.", true);
    }
  });

  const actions = [viewBtn, copyBtn, el("a", { class: "btn small ghost", href: `/api/scripts/${script.id}/download` }, "Download")];
  if (me) {
    const reportBtn = btn("Report", "ghost");
    reportBtn.addEventListener("click", async () => {
      const reason = window.prompt("What is wrong with this script? (10 to 500 characters)");
      if (!reason) return;
      try {
        await api(`/scripts/${script.id}/report`, { method: "POST", body: { reason } });
        say("Thanks. We will review it.");
      } catch (err) {
        say(err.message, true);
      }
    });
    actions.push(reportBtn);
  }

  const preview = script.hasPreview
    ? el("img", { class: "preview", src: `/api/scripts/${script.id}/preview`, alt: `Preview of ${script.title}`, loading: "lazy" })
    : null;
  return el("article", { class: "card" },
    preview,
    el("div", { class: "card-head" }, el("h3", {}, script.title), el("span", { class: "tag" }, script.category)),
    el("p", {}, script.description || "No description."),
    el("p", { class: "from" }, `By ${script.owner}${script.tutorial ? " · From: " + script.tutorial : ""} · ${script.views} views`),
    pre,
    el("div", { class: "card-foot" }, ...actions));
}

async function library() {
  const search = el("input", { class: "field", type: "search", placeholder: "Search scripts", "aria-label": "Search scripts" });
  const category = el("select", { class: "field", "aria-label": "Category" });
  const grid = el("div", { class: "grid" });
  const empty = el("p", { class: "sub", hidden: true }, "No scripts match that search.");

  async function refresh() {
    const params = new URLSearchParams();
    if (search.value.trim()) params.set("q", search.value.trim());
    if (category.value) params.set("category", category.value);
    const { scripts } = await api("/scripts?" + params);
    grid.replaceChildren(...scripts.map(scriptCard));
    empty.hidden = scripts.length > 0;
  }

  const { categories } = await api("/scripts/categories");
  category.append(el("option", { value: "" }, "All categories"), ...categories.map((c) => el("option", { value: c }, c)));

  let timer;
  search.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(() => refresh().catch((e) => say(e.message, true)), 250);
  });
  category.addEventListener("change", () => refresh().catch((e) => say(e.message, true)));

  const { scripts: trending } = await api("/scripts/trending");
  const trendingSection = trending.length
    ? el("section", { class: "trending" }, el("h2", {}, "Trending"), el("div", { class: "grid" }, ...trending.map(scriptCard)))
    : null;

  page(
    el("h1", {}, "Library"),
    el("p", { class: "sub" }, "Scripts and Roblox models from scripting tutorials, shared by the community."),
    trendingSection,
    el("h2", {}, "All uploads"),
    el("div", { class: "controls" }, search, category),
    grid,
    empty,
    el("section", { class: "steps" },
      el("div", { class: "step" }, el("h3", {}, "1. Find a script"), el("p", {}, "Search or filter. Each card names its tutorial.")),
      el("div", { class: "step" }, el("h3", {}, "2. Copy the code"), el("p", {}, "Press Copy to put the full script on your clipboard.")),
      el("div", { class: "step" }, el("h3", {}, "3. Paste into Studio"), el("p", {}, "Server logic goes in a Script. Client logic goes in a LocalScript."))),
  );
  await refresh();
}

// ---------- Accounts ----------

function login() {
  formPage("Log in", null, [
    field("username", "Username", "text", { required: true, autocomplete: "username" }),
    field("password", "Password", "password", { required: true, autocomplete: "current-password" }),
  ], "Log in", async (form) => {
    const data = await api("/auth/login", { method: "POST", body: formData(form) });
    me = data.user;
    csrf = data.csrfToken;
    say("Welcome back.");
    go("#/");
  }, [
    "No account yet? ", el("a", { href: "#/register" }, "Register"), " · ",
    el("a", { href: "#/forgot" }, "Forgot your password?"),
  ]);
}

function register() {
  formPage("Create an account", "Pick a username, a password and a safe word. The safe word is how you reset your password if you forget it, so write it down somewhere safe.", [
    field("username", "Username (3 to 20 letters, numbers or _)", "text", { required: true, minlength: 3, maxlength: 20, autocomplete: "username" }),
    field("password", "Password (10 to 72 characters)", "password", { required: true, minlength: 10, maxlength: 72, autocomplete: "new-password" }),
    field("safeWord", "Safe word (6 to 60 characters)", "text", { required: true, minlength: 6, maxlength: 60, autocomplete: "off" }),
  ], "Register", async (form) => {
    const data = await api("/auth/register", { method: "POST", body: formData(form) });
    me = data.user;
    csrf = data.csrfToken;
    say("Account created. Welcome!");
    go("#/");
  }, [
    "Already registered? ", el("a", { href: "#/login" }, "Log in"),
  ]);
}

function forgot() {
  formPage("Reset your password", "Enter your username, your safe word and a new password.", [
    field("username", "Username", "text", { required: true, autocomplete: "username" }),
    field("safeWord", "Safe word", "text", { required: true, autocomplete: "off" }),
    field("newPassword", "New password (10 to 72 characters)", "password", { required: true, minlength: 10, maxlength: 72, autocomplete: "new-password" }),
  ], "Reset password", async (form) => {
    const data = await api("/auth/reset", { method: "POST", body: formData(form) });
    messagePage("Password updated", data.message, el("p", {}, el("a", { href: "#/login" }, "Log in")));
  });
}

// ---------- Uploads ----------

function upload() {
  if (!me) return go("#/login");
  const visibility = el("select", { class: "field", name: "visibility", "aria-label": "Visibility" },
    el("option", { value: "private" }, "Private: only you can see it"),
    el("option", { value: "public" }, "Public: shown in the library"));

  formPage("Upload a script", "One file per upload. Scripts: .lua, .txt, .html or .js (text, up to 256 KB). Models: .rbxm (binary, up to 10 MB, thumbnail required). Thumbnail: PNG, JPEG or WebP, up to 2 MB.", [
    field("title", "Title (3 to 100 characters)", "text", { required: true, minlength: 3, maxlength: 100 }),
    field("description", "Short description", "text", { maxlength: 500 }),
    field("category", "Category, e.g. Data", "text", { maxlength: 40 }),
    field("tutorial", "Tutorial it comes from", "text", { maxlength: 100 }),
    el("label", {}, "Visibility", visibility),
    el("label", {}, "File", el("input", { class: "field", type: "file", name: "file", accept: ".lua,.txt,.html,.js,.rbxm", required: true, "aria-label": "Script file" })),
    el("label", {}, "Thumbnail (optional for scripts, required for .rbxm)", el("input", { class: "field", type: "file", name: "preview", accept: "image/png,image/jpeg,image/webp", "aria-label": "Preview image" })),
    el("p", { class: "review-note" }, "HTML and JS files are shared as text. Do not open a downloaded .html file in a browser unless you trust its author."),
    el("p", { class: "review-note" }, "Roblox models can contain scripts that run when placed in a game. Only upload models you have checked yourself, and never run one from a stranger without inspecting it first."),
  ], "Upload", async (form) => {
    await api("/scripts", { method: "POST", form: new FormData(form) });
    say("Script uploaded.");
    go("#/account");
  });
}

async function account() {
  if (!me) return go("#/login");
  const { scripts } = await api("/scripts/mine");

  const passForm = el("form", { class: "upform" },
    field("current", "Current password", "password", { required: true, autocomplete: "current-password" }),
    field("password", "New password (10 to 72 characters)", "password", { required: true, minlength: 10, maxlength: 72, autocomplete: "new-password" }),
    el("div", { class: "row" }, btn("Change password", "", "submit")));
  passForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await api("/account/password", { method: "POST", body: formData(passForm) });
      passForm.reset();
      say("Password changed. Other devices were logged out.");
    } catch (err) { say(err.message, true); }
  });

  const safeForm = el("form", { class: "upform" },
    field("password", "Your password", "password", { required: true, autocomplete: "current-password" }),
    field("safeWord", "New safe word (6 to 60 characters)", "text", { required: true, minlength: 6, maxlength: 60, autocomplete: "off" }),
    el("div", { class: "row" }, btn("Change safe word", "", "submit")));
  safeForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      await api("/account/safe-word", { method: "POST", body: formData(safeForm) });
      safeForm.reset();
      say("Safe word changed.");
    } catch (err) { say(err.message, true); }
  });

  const list = scripts.length
    ? el("div", { class: "list" }, ...scripts.map(myScriptRow))
    : el("p", { class: "sub" }, "You have not uploaded anything yet.");

  const deleteForm = el("form", { class: "upform" },
    field("password", "Enter your password to confirm", "password", { required: true, autocomplete: "current-password" }),
    el("div", { class: "row" }, btn("Delete my account", "danger", "submit")));
  deleteForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!window.confirm("Delete your account and all your uploads? This cannot be undone.")) return;
    try {
      await api("/account", { method: "DELETE", body: formData(deleteForm) });
      me = null;
      csrf = null;
      say("Your account was deleted.");
      go("#/");
    } catch (err) { say(err.message, true); }
  });

  page(
    el("h1", {}, me.username),
    el("p", { class: "sub" }, "Your account"),
    el("div", { class: "block" }, el("h2", {}, "Your uploads"), list,
      el("p", { class: "row" }, el("a", { class: "btn small ghost", href: "#/upload" }, "Upload a file"))),
    el("div", { class: "block" }, el("h2", {}, "Change password"), passForm),
    el("div", { class: "block" }, el("h2", {}, "Change safe word"),
      el("p", { class: "sub small" }, "Used to reset your password if you forget it."),
      safeForm),
    el("div", { class: "block" }, el("h2", {}, "Your data"),
      el("p", { class: "sub small" }, "Download everything we hold about your account as a JSON file."),
      el("a", { class: "btn small ghost", href: "/api/account/export", download: "" }, "Download my data")),
    el("div", { class: "block" }, el("h2", {}, "Delete account"),
      el("p", { class: "sub small" }, "Removes your account and everything you uploaded."),
      deleteForm),
  );
}

function myScriptRow(s) {
  const vis = el("select", { class: "field", "aria-label": `Visibility of ${s.title}` },
    el("option", { value: "private", selected: s.visibility === "private" ? true : null }, "Private"),
    el("option", { value: "public", selected: s.visibility === "public" ? true : null }, "Public"));
  vis.addEventListener("change", async () => {
    try {
      await api(`/scripts/${s.id}`, { method: "PATCH", body: { visibility: vis.value } });
      say("Visibility updated.");
    } catch (err) { say(err.message, true); vis.value = s.visibility; }
  });
  const del = btn("Delete", "danger");
  del.addEventListener("click", async () => {
    if (!window.confirm(`Delete "${s.title}"?`)) return;
    try {
      await api(`/scripts/${s.id}`, { method: "DELETE" });
      route();
    } catch (err) { say(err.message, true); }
  });
  const status = s.status === "hidden" ? "Hidden by a moderator" : "Active";
  return el("div", { class: "list-row" },
    el("div", {}, el("strong", {}, s.title), el("div", { class: "meta" }, `${s.category} · ${s.originalName} · ${status}`)),
    el("div", { class: "row" }, vis, del));
}

// ---------- Admin ----------

function adminScriptRow(s) {
  const input = (name, value, label, cls = "field") => el("input", { class: cls, name, value, "aria-label": label });
  const form = el("tr", {},
    el("td", {}, input("title", s.title, "Name")),
    el("td", {}, input("description", s.description, "Description")),
    el("td", {}, input("category", s.category, "Category")),
    el("td", {}, input("tutorial", s.tutorial, "Tutorial")),
    el("td", {}, el("select", { class: "field", name: "visibility", "aria-label": "Visibility" },
      el("option", { value: "private", selected: s.visibility === "private" ? true : null }, "Private"),
      el("option", { value: "public", selected: s.visibility === "public" ? true : null }, "Public"))),
    el("td", {}, s.ownerName),
    el("td", {}, s.status === "hidden" ? "Hidden" : "Active", s.hasPreview ? " · thumbnail" : "", s.kind === "model" ? " · .rbxm" : ""),
    el("td", {}, el("div", { class: "row" }, btn("Save"), btn(s.status === "hidden" ? "Restore" : "Hide", "ghost"), btn("Delete", "danger"))));

  const [saveBtn, hideBtn, deleteBtn] = form.querySelectorAll("button");
  const getValues = () => {
    const values = {};
    for (const node of form.querySelectorAll("input, select")) values[node.name] = node.value;
    return values;
  };
  saveBtn.addEventListener("click", async () => {
    try {
      await api(`/admin/scripts/${s.id}`, { method: "PATCH", body: getValues() });
      say("Saved.");
      route();
    } catch (err) { say(err.message, true); }
  });
  hideBtn.addEventListener("click", async () => {
    try {
      await api(`/admin/scripts/${s.id}/${s.status === "hidden" ? "restore" : "hide"}`, { method: "POST" });
      route();
    } catch (err) { say(err.message, true); }
  });
  deleteBtn.addEventListener("click", async () => {
    if (!window.confirm(`Permanently delete "${s.title}" and its preview?`)) return;
    try {
      await api(`/scripts/${s.id}`, { method: "DELETE" });
      say("Script deleted.");
      route();
    } catch (err) { say(err.message, true); }
  });
  return form;
}

async function admin() {
  if (!me || me.role !== "admin") {
    return messagePage("Admins only", "You need an admin account to see this page.");
  }
  const [overview, reports, users, audit, scripts] = await Promise.all([
    api("/admin/overview"), api("/admin/reports"), api("/admin/users"), api("/admin/audit"), api("/admin/scripts"),
  ]);

  const reportRows = reports.reports.length
    ? el("div", { class: "list" }, ...reports.reports.map((r) => {
      const toggle = r.script_status === "hidden" ? btn("Restore", "ghost") : btn("Hide", "danger");
      toggle.addEventListener("click", async () => {
        const action = r.script_status === "hidden" ? "restore" : "hide";
        try { await api(`/admin/scripts/${r.script_id}/${action}`, { method: "POST" }); route(); } catch (err) { say(err.message, true); }
      });
      const close = btn("Close report", "ghost");
      close.addEventListener("click", async () => {
        try { await api(`/admin/reports/${r.id}/close`, { method: "POST" }); route(); } catch (err) { say(err.message, true); }
      });
      return el("div", { class: "list-row" },
        el("div", {}, el("strong", {}, r.title), el("div", { class: "meta" }, `Reported by ${r.reporter || "a deleted account"}: ${r.reason}`)),
        el("div", { class: "row" }, toggle, close));
    }))
    : el("p", { class: "sub" }, "No open reports.");

  const userRows = users.users.map((u) => {
    const roleSelect = el("select", { class: "field", "aria-label": `Role of ${u.username}` },
      el("option", { value: "user", selected: u.role === "user" ? true : null }, "User"),
      el("option", { value: "admin", selected: u.role === "admin" ? true : null }, "Admin"));
    roleSelect.addEventListener("change", async () => {
      try {
        await api(`/admin/users/${u.id}/role`, { method: "POST", body: { role: roleSelect.value } });
        say("Role updated.");
      } catch (err) { say(err.message, true); roleSelect.value = u.role; }
    });
    return el("tr", {},
      el("td", {}, u.username), el("td", {}, roleSelect));
  });

  const scriptRows = scripts.scripts.map(adminScriptRow);

  const auditRows = audit.entries.map((e) => el("tr", {},
    el("td", {}, e.created_at), el("td", {}, e.actor_id ?? "-"), el("td", {}, e.action), el("td", {}, e.target ?? "")));

  page(
    el("h1", {}, "Admin"),
    el("p", { class: "sub" }, `Users: ${overview.users} · Scripts: ${overview.scripts} · Hidden: ${overview.hiddenScripts} · Open reports: ${overview.openReports}`),
    el("div", { class: "block" }, el("h2", {}, "Reports"), reportRows),
    el("div", { class: "block" }, el("h2", {}, "Scripts"),
      el("p", { class: "sub small" }, "Edit any script's name, description, category, tutorial and visibility. Changes are logged. Delete removes the script and its thumbnail."),
      el("div", { class: "wrap-x" }, el("table", { class: "edit-table" },
        el("thead", {}, el("tr", {}, el("th", {}, "Name"), el("th", {}, "Description"), el("th", {}, "Category"), el("th", {}, "Tutorial"),
          el("th", {}, "Visibility"), el("th", {}, "Owner"), el("th", {}, "Status"), el("th", {}, ""))),
        el("tbody", {}, ...scriptRows)))),
    el("div", { class: "block" }, el("h2", {}, "Users"),
      el("div", { class: "wrap-x" }, el("table", {},
        el("thead", {}, el("tr", {}, el("th", {}, "Username"), el("th", {}, "Role"))),
        el("tbody", {}, ...userRows)))),
    el("div", { class: "block" }, el("h2", {}, "Audit log"),
      el("p", { class: "sub small" }, "Every admin action and every admin view of a script is recorded here."),
      el("div", { class: "wrap-x" }, el("table", {},
        el("thead", {}, el("tr", {}, el("th", {}, "When (UTC)"), el("th", {}, "Actor"), el("th", {}, "Action"), el("th", {}, "Target"))),
        el("tbody", {}, ...auditRows)))),
  );
}

route();
