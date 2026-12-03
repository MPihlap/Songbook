// Songbook server: plain Node (>= 22.13) with the built-in SQLite module. No npm deps.
//
// Several bands share one site. Each band has its own address and password, and its own database:
//   /<slug>/        the app for that band (data/bands/<slug>.db)
//   /admin          create bands, rename them, set their passwords (data/admin.db)
//   /               the bands this device is signed into
//
//   node server.js               run the server
//   node server.js --init        create data/admin.db (and move an old single-band database in), then exit
//   node server.js --list-bands  print each band's address, one per line (used by the container to restore them)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { openRegistry, slugProblem, SLUG_RE } from './bands.js';
import { createBandApp } from './band-app.js';
import { bandSessionOk, handleAdminAuth, handleBandAuth, pageShell } from './auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3070;
const HOST = process.env.HOST || '127.0.0.1'; // 0.0.0.0 in the container
const LOCAL_ONLY = ['127.0.0.1', '::1', 'localhost'].includes(HOST);
// SONGBOOK_DB is the database of the single-band version; its folder holds the data.
const LEGACY_DB = process.env.SONGBOOK_DB || path.join(process.env.SONGBOOK_DATA || path.join(__dirname, 'data'), 'songbook.db');
const DATA = process.env.SONGBOOK_DATA || path.dirname(LEGACY_DB);
const BANDS_DIR = path.join(DATA, 'bands');
// The band created on the first start, as "address:Name". The old single-band data moves into it.
const FIRST_BAND = process.env.SONGBOOK_FIRST_BAND || 'andonix:Andonix';
const PUBLIC = path.join(__dirname, 'public');

const bandFile = (slug) => path.join(BANDS_DIR, `${slug}.db`);

// ---------- setup ----------
fs.mkdirSync(BANDS_DIR, { recursive: true });
const args = process.argv.slice(2);

if (args.includes('--list-bands')) {
  const reg = openRegistry(path.join(DATA, 'admin.db'));
  for (const b of reg.list()) console.log(b.slug);
  reg.close();
  process.exit(0);
}

const registry = openRegistry(path.join(DATA, 'admin.db'));

/** First start: create the first band, moving the single-band database (data/songbook.db) into it. */
function init() {
  if (registry.list().length) return;
  const [slug, ...rest] = FIRST_BAND.split(':');
  const problem = slugProblem(slug);
  if (problem) throw new Error(`SONGBOOK_FIRST_BAND: ${problem}`);
  const target = bandFile(slug);
  if (fs.existsSync(LEGACY_DB) && !fs.existsSync(target)) {
    const old = new DatabaseSync(LEGACY_DB);
    old.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    old.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
    old.close();
    // Keep the old file, renamed, as a fallback copy.
    for (const ext of ['', '-wal', '-shm']) {
      if (fs.existsSync(LEGACY_DB + ext)) fs.renameSync(LEGACY_DB + ext, `${LEGACY_DB}.migrated${ext}`);
    }
    console.log(`Moved ${LEGACY_DB} into band "${slug}" (${target})`);
  }
  // The old band password (if any) becomes this band's password.
  registry.create({ slug, name: rest.join(':') || slug, password: process.env.SONGBOOK_PASSWORD || '' });
}
init();
// Make sure every band's database file exists, so it's backed up from the start.
for (const b of registry.list()) createBandApp(bandFile(b.slug), b.slug).close();

if (args.includes('--init')) {
  registry.close();
  process.exit(0);
}

const apps = new Map();
function bandApp(slug) {
  if (!apps.has(slug)) apps.set(slug, createBandApp(bandFile(slug), slug));
  return apps.get(slug);
}

// ---------- http helpers ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/json; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
};

function send(res, status, data, type = 'application/json; charset=utf-8', headers = {}) {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', ...headers });
  res.end(type.startsWith('application/json') && typeof data !== 'string' && !Buffer.isBuffer(data) ? JSON.stringify(data) : data);
}
const redirect = (res, location, status = 303) => { res.writeHead(status, { Location: location }); res.end(); };

async function readRaw(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  return Buffer.concat(chunks).toString('utf8');
}
async function readBody(req) {
  const s = await readRaw(req);
  return s ? JSON.parse(s) : undefined;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function serveStatic(res, rel) {
  let file = path.normalize(path.join(PUBLIC, decodeURIComponent(rel)));
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
  send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
}

// ---------- landing page ----------
function landing(req, res) {
  const bands = registry.list();
  // A site with one band goes straight to it.
  if (bands.length === 1) return redirect(res, `/${bands[0].slug}/`, 302);
  const mine = bands.filter((b) => bandSessionOk(req, b, registry.secret));
  const list = mine.length
    ? `<p>Your bands on this device:</p><ul>${mine.map((b) => `<li><a href="/${esc(b.slug)}/">${esc(b.name)}</a></li>`).join('')}</ul>`
    : '<p>Open your band’s link to sign in, for example <b>this-site/your-band/</b>. Ask a bandmate for it.</p>';
  // Old bookmarks (/#/setlist/6) go to the band if this device only knows one.
  const forward = mine.length === 1 ? `<script>if (location.hash) location.replace('/${mine[0].slug}/' + location.hash);</script>` : '';
  send(res, 200, pageShell('Songbook', `<div class="card"><h1>♪ Songbook</h1>${list}<p class="small"><a href="/admin">Admin</a></p></div>${forward}`), 'text/html; charset=utf-8');
}

// ---------- admin ----------
function adminPage(url) {
  const msg = url.searchParams.get('msg'), err = url.searchParams.get('err');
  const needPw = !!process.env.SONGBOOK_ADMIN_PASSWORD;
  const rows = registry.list().map((b) => {
    let stats = { songs: '?', setlists: '?' };
    try { stats = bandApp(b.slug).stats(); } catch { /* shown as ? */ }
    return `<tr>
      <td><form method="post" action="/admin/bands/${esc(b.slug)}" class="inline"><input type="hidden" name="action" value="rename">
        <input name="name" value="${esc(b.name)}" required><button>Rename</button></form></td>
      <td><a href="/${esc(b.slug)}/">/${esc(b.slug)}/</a></td>
      <td>${stats.songs} songs · ${stats.setlists} setlists</td>
      <td><form method="post" action="/admin/bands/${esc(b.slug)}" class="inline"><input type="hidden" name="action" value="password">
        <input type="password" name="password" placeholder="${b.pw_hash ? 'New password' : 'No password yet'}" autocomplete="new-password" ${needPw ? 'required minlength="8"' : ''}><button>Set</button></form></td>
      <td><a href="/admin/bands/${esc(b.slug)}/backup">Backup</a></td></tr>`;
  }).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Songbook admin</title><style>
body{margin:0;background:#f4f3ef;font:15px/1.45 "Segoe UI",system-ui,sans-serif;color:#1f1e1b}
main{max-width:1000px;margin:0 auto;padding:24px}
header{display:flex;align-items:center;gap:12px}header h1{flex:1;margin:0;font-size:22px}
a{color:#b4432c}table{width:100%;border-collapse:collapse;background:#fff;border:1px solid #dedbd2;border-radius:8px;margin:12px 0 28px}
th,td{text-align:left;padding:9px 10px;border-bottom:1px solid #eeebe4;vertical-align:middle}th{font-size:12px;text-transform:uppercase;color:#6d6a62;background:#faf9f6}
input{font:inherit;padding:6px 9px;border:1px solid #dedbd2;border-radius:6px}button{font:inherit;padding:6px 12px;border:1px solid #dedbd2;border-radius:6px;background:#fff;cursor:pointer}
button.primary{background:#b4432c;border-color:#b4432c;color:#fff}form.inline{display:flex;gap:6px}
.create{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;align-items:end;background:#fff;border:1px solid #dedbd2;border-radius:8px;padding:14px}
.create label{display:grid;gap:4px;font-size:13px;color:#6d6a62}.msg{padding:10px 14px;border-radius:8px;background:#e5f2e5}.err{background:#f6e0dc}
.muted{color:#6d6a62;font-size:13px}</style></head><body><main>
<header><h1>♪ Songbook admin</h1>${needPw ? '<a href="/admin/logout">Sign out</a>' : ''}</header>
${msg ? `<p class="msg">${esc(msg)}</p>` : ''}${err ? `<p class="msg err">${esc(err)}</p>` : ''}
<h2>Bands</h2>
<table><thead><tr><th>Name</th><th>Address</th><th>Contents</th><th>Password</th><th></th></tr></thead><tbody>${rows}</tbody></table>
<h2>New band</h2>
<form class="create" method="post" action="/admin/bands">
  <label>Band name <input name="name" required placeholder="The Blues Band"></label>
  <label>Address <input name="slug" required pattern="[a-z0-9][a-z0-9-]{0,38}[a-z0-9]|[a-z0-9]" placeholder="blues-band"></label>
  <label>Band password <input type="password" name="password" autocomplete="new-password" ${needPw ? 'required minlength="8"' : 'placeholder="(optional locally)"'}></label>
  <button class="primary">Create band</button>
</form>
<p class="muted">Each band has its own songs, setlists, members and notes. Changing a band's password signs all its devices out; tell the band the new one.</p>
</main></body></html>`;
}

async function handleAdmin(req, res, url) {
  if (await handleAdminAuth(req, res, { url, secret: registry.secret, localOnly: LOCAL_ONLY })) return;
  const back = (key, text) => redirect(res, `/admin?${key}=${encodeURIComponent(text)}`);
  const needPw = !!process.env.SONGBOOK_ADMIN_PASSWORD;
  const pwProblem = (pw) => (needPw && String(pw || '').length < 8 ? 'Use a band password of at least 8 characters.' : null);
  try {
    if (req.method === 'GET' && (url.pathname === '/admin' || url.pathname === '/admin/')) {
      return send(res, 200, adminPage(url), 'text/html; charset=utf-8');
    }
    const backup = url.pathname.match(/^\/admin\/bands\/([a-z0-9-]+)\/backup$/);
    if (req.method === 'GET' && backup && registry.get(backup[1])) {
      const handler = bandApp(backup[1]).routes.find((r) => r.method === 'GET' && r.re.test('/api/backup')).handler;
      return send(res, 200, JSON.stringify(handler({}, undefined, req), null, 1), 'application/json; charset=utf-8',
        { 'Content-Disposition': `attachment; filename="songbook-${backup[1]}-${new Date().toISOString().slice(0, 10)}.json"` });
    }
    if (req.method === 'POST' && url.pathname === '/admin/bands') {
      const form = new URLSearchParams(await readRaw(req));
      const problem = pwProblem(form.get('password'));
      if (problem) return back('err', problem);
      const b = registry.create({ slug: (form.get('slug') || '').trim().toLowerCase(), name: form.get('name'), password: form.get('password') || '' });
      bandApp(b.slug); // creates its database right away, so it's backed up
      return back('msg', `Created ${b.name} at /${b.slug}/`);
    }
    const edit = url.pathname.match(/^\/admin\/bands\/([a-z0-9-]+)$/);
    if (req.method === 'POST' && edit && registry.get(edit[1])) {
      const form = new URLSearchParams(await readRaw(req));
      if (form.get('action') === 'rename') {
        registry.rename(edit[1], form.get('name'));
        return back('msg', 'Renamed.');
      }
      if (form.get('action') === 'password') {
        const problem = pwProblem(form.get('password'));
        if (problem) return back('err', problem);
        registry.setPassword(edit[1], form.get('password') || '');
        return back('msg', form.get('password') ? `New password set for /${edit[1]}/. Its devices need to sign in again.` : `/${edit[1]}/ no longer needs a password.`);
      }
    }
    send(res, 404, pageShell('Not found', '<div class="card"><h1>Not found</h1></div>'), 'text/html; charset=utf-8');
  } catch (e) {
    if (e.status === 400) return back('err', e.message);
    throw e;
  }
}

// ---------- one band ----------
async function handleBand(req, res, url, band, rest) {
  if (await handleBandAuth(req, res, { band, rest, url, secret: registry.secret })) return;
  if (!rest.startsWith('/api/')) return serveStatic(res, rest);

  // Things that involve other bands: which ones this device can copy songs to, and the copy itself.
  if (req.method === 'GET' && rest === '/api/band') {
    // bands without a password (local installs) are open, so they count as signed in
    const others = registry.list().filter((b) => b.slug !== band.slug && bandSessionOk(req, b, registry.secret))
      .map((b) => ({ slug: b.slug, name: b.name }));
    return send(res, 200, { slug: band.slug, name: band.name, others });
  }
  const copy = rest.match(/^\/api\/songs\/(\d+)\/copy$/);
  if (req.method === 'POST' && copy) {
    const body = await readBody(req);
    const target = registry.get(String(body?.to || ''));
    if (!target || target.slug === band.slug || !bandSessionOk(req, target, registry.secret)) {
      return send(res, 403, { error: 'Sign in to that band on this device first.' });
    }
    const song = bandApp(band.slug).songForCopy(Number(copy[1]));
    if (!song) return send(res, 404, { error: 'Not found' });
    const id = bandApp(target.slug).insertSong(song);
    return send(res, 200, { id, slug: target.slug, name: target.name });
  }

  const app = bandApp(band.slug);
  for (const r of app.routes) {
    const m = r.method === req.method && rest.match(r.re);
    if (!m) continue;
    const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : undefined;
    const out = r.handler(m.groups || {}, body, req);
    return out == null ? send(res, 404, { error: 'Not found' }) : send(res, 200, out);
  }
  return send(res, 404, { error: 'Not found' });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    const p = url.pathname;
    if (p === '/healthz') return send(res, 200, { ok: true });
    if (p === '/favicon.ico') { res.writeHead(204); return res.end(); } // pages use an inline icon
    if (p === '/') return landing(req, res);
    if (p === '/admin' || p.startsWith('/admin/')) return await handleAdmin(req, res, url);
    const m = p.match(/^\/([^/]+)(\/.*)?$/);
    const band = m && SLUG_RE.test(m[1]) ? registry.get(m[1]) : null;
    if (!band) {
      return send(res, 404, pageShell('Not found', `<div class="card"><h1>No band here</h1><p>Check the link, or open <a href="/">the start page</a>.</p></div>`), 'text/html; charset=utf-8');
    }
    if (!m[2]) return redirect(res, `/${band.slug}/${url.search}`, 301); // the app's files are relative to /<slug>/
    return await handleBand(req, res, url, band, m[2]);
  } catch (e) {
    console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  const bands = registry.list();
  console.log(`Songbook running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (data: ${DATA}; bands: ${bands.map((b) => `/${b.slug}/${b.pw_hash ? ' (password)' : ''}`).join(', ')})`);
});

// Cloud Run sends SIGTERM before stopping the container: finish requests and close the databases cleanly.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => {
      for (const a of apps.values()) { try { a.close(); } catch {} }
      try { registry.close(); } catch {}
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
