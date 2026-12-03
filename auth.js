// Sign-in: each band has its own password (set on the admin page); /admin has the admin password
// (SONGBOOK_ADMIN_PASSWORD). Sessions are HMAC-signed cookies, so no session storage is needed.
// A band without a password needs no sign-in (handy for the local app).
// Changing a band's password signs that band's devices out.
import crypto from 'node:crypto';
import { checkPassword } from './bands.js';

const SESSION_DAYS = 120;
const ADMIN_PASSWORD = process.env.SONGBOOK_ADMIN_PASSWORD || '';
const ADMIN_COOKIE = 'sb_admin';

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) {
      try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore a malformed cookie */ }
    }
  }
  return out;
}

/** Name of a band's sign-in cookie. Path=/ with one name per band, so the server can see which
 *  other bands a device is signed into (for "Copy to another band"). */
export const sessionCookie = (slug) => `sb_s_${slug}`;

// The signature covers the password hash, so a new password invalidates old cookies.
const sign = (secret, scope, exp, pwKey) =>
  crypto.createHmac('sha256', secret).update(`${scope}\0${exp}\0${pwKey}`).digest('base64url');

function validCookie(value, secret, scope, pwKey) {
  const [exp, sig] = (value || '').split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(secret, scope, exp, pwKey));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function cookieHeader(name, value, req, maxAge = SESSION_DAYS * 86400) {
  const secure = req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function newSession(secret, scope, pwKey) {
  const exp = Date.now() + SESSION_DAYS * 86400e3;
  return `${exp}.${sign(secret, scope, exp, pwKey)}`;
}

/** Is this device signed into the band? Bands without a password are open. */
export function bandSessionOk(req, band, secret) {
  if (!band.pw_hash) return true;
  return validCookie(cookies(req)[sessionCookie(band.slug)], secret, `band:${band.slug}`, band.pw_hash);
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function pageShell(title, inner) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#23211d;font:16px/1.4 "Segoe UI",system-ui,sans-serif;color:#1f1e1b}
.card{background:#fff;padding:28px 30px;border-radius:12px;width:min(340px,86vw);box-shadow:0 10px 40px rgba(0,0,0,.35)}
h1{margin:0 0 4px;font-size:22px}p{margin:0 0 18px;color:#6d6a62;font-size:14px}
input{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #dedbd2;border-radius:8px}
button{margin-top:12px;width:100%;font:inherit;padding:10px;border:0;border-radius:8px;background:#b4432c;color:#fff;cursor:pointer}
.err{color:#a01c1c;font-size:14px;margin:10px 0 0} ul{padding:0;margin:0;list-style:none} li a{display:block;padding:10px 0;color:#b4432c;font-weight:600;text-decoration:none;border-bottom:1px solid #eeebe4}
.small{font-size:13px;margin:18px 0 0}.small a{color:#6d6a62}
.user{display:flex;align-items:center;gap:8px;margin:0 0 10px;font-size:13px;color:#6d6a62}
.user input{border:0;padding:0;background:none;color:#6d6a62;font-size:13px;width:auto;flex:1;outline:0}</style></head><body>${inner}</body></html>`;
}

// `user` fills a read-only username field (the band's address, or "admin"). The server ignores it, but
// password managers store logins per site and tell them apart by username: without it, every band's
// password on this site would look like the same login.
function loginPage({ title, subtitle, action, next, failed, user }) {
  return pageShell(`${title} · sign in`, `<form class="card" method="post" action="${esc(action)}"><h1>♪ ${esc(title)}</h1><p>${esc(subtitle)}</p>
<input type="hidden" name="next" value="${esc(next)}">
<label class="user">${user === 'admin' ? 'Account' : 'Band'} <input type="text" name="username" value="${esc(user)}" autocomplete="username" readonly tabindex="-1"></label>
<input type="password" name="password" autocomplete="current-password" autofocus required>
${failed ? '<div class="err">Wrong password.</div>' : ''}<button>Sign in</button></form>`);
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 10_000) break; chunks.push(c); }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

function sendHtml(res, status, html) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(html);
}

/**
 * Sign-in for one band, at /<slug>/login and /<slug>/logout; blocks the rest of /<slug>/ without a session.
 * `rest` is the path inside the band ("/", "/api/songs", …). Returns true if it answered the request.
 */
export async function handleBandAuth(req, res, { band, rest, url, secret }) {
  const base = `/${band.slug}/`;
  const safeNext = (n) => (typeof n === 'string' && n.startsWith(base) ? n : base);
  if (rest === '/logout') {
    res.writeHead(303, { Location: `${base}login`, 'Set-Cookie': cookieHeader(sessionCookie(band.slug), '', req, 0) });
    res.end();
    return true;
  }
  if (!band.pw_hash) {
    if (rest === '/login') { res.writeHead(303, { Location: base }); res.end(); return true; }
    return false;
  }
  if (rest === '/login') {
    const page = { title: band.name, subtitle: 'Enter the band password.', action: `${base}login`, user: band.slug };
    if (req.method === 'POST') {
      const form = await readForm(req);
      const next = safeNext(form.get('next'));
      if (checkPassword(form.get('password'), band.pw_hash)) {
        res.writeHead(303, { Location: next, 'Set-Cookie': cookieHeader(sessionCookie(band.slug), newSession(secret, `band:${band.slug}`, band.pw_hash), req) });
        res.end();
      } else {
        await new Promise((r) => setTimeout(r, 1000)); // slow down guessing
        sendHtml(res, 401, loginPage({ ...page, next, failed: true }));
      }
      return true;
    }
    sendHtml(res, 200, loginPage({ ...page, next: safeNext(url.searchParams.get('next')) }));
    return true;
  }
  if (bandSessionOk(req, band, secret)) return false;
  if (rest.startsWith('/api/')) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not signed in' }));
  } else {
    res.writeHead(303, { Location: `${base}login?next=${encodeURIComponent(url.pathname + url.search)}` });
    res.end();
  }
  return true;
}

/**
 * The admin page. With SONGBOOK_ADMIN_PASSWORD set it asks for that password. Without it, the admin
 * page is open only on a local install (server bound to this computer); otherwise it is switched off.
 * Returns true if it answered the request (sign-in page, redirect or "switched off").
 */
export async function handleAdminAuth(req, res, { url, secret, localOnly }) {
  const pwKey = ADMIN_PASSWORD ? crypto.createHash('sha256').update(ADMIN_PASSWORD).digest('hex') : '';
  if (!ADMIN_PASSWORD) {
    if (localOnly) return false;
    sendHtml(res, 403, pageShell('Songbook admin', `<div class="card"><h1>Admin is switched off</h1>
<p>Set SONGBOOK_ADMIN_PASSWORD on the server to use the admin page (deploy.ps1 asks for it).</p></div>`));
    return true;
  }
  if (url.pathname === '/admin/logout') {
    res.writeHead(303, { Location: '/admin', 'Set-Cookie': cookieHeader(ADMIN_COOKIE, '', req, 0) });
    res.end();
    return true;
  }
  if (url.pathname === '/admin/login' && req.method === 'POST') {
    const form = await readForm(req);
    const a = crypto.createHash('sha256').update(form.get('password') || '').digest();
    const b = crypto.createHash('sha256').update(ADMIN_PASSWORD).digest();
    if (crypto.timingSafeEqual(a, b)) {
      res.writeHead(303, { Location: '/admin', 'Set-Cookie': cookieHeader(ADMIN_COOKIE, newSession(secret, 'admin', pwKey), req) });
      res.end();
    } else {
      await new Promise((r) => setTimeout(r, 1000));
      sendHtml(res, 401, loginPage({ title: 'Songbook admin', subtitle: 'Enter the admin password.', action: '/admin/login', next: '/admin', failed: true, user: 'admin' }));
    }
    return true;
  }
  if (validCookie(cookies(req)[ADMIN_COOKIE], secret, 'admin', pwKey)) return false;
  if (url.pathname.startsWith('/admin/api/') || req.method !== 'GET') {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not signed in' }));
    return true;
  }
  sendHtml(res, 200, loginPage({ title: 'Songbook admin', subtitle: 'Enter the admin password.', action: '/admin/login', next: '/admin', user: 'admin' }));
  return true;
}
