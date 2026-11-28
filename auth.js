// Optional shared band password. Active only when SONGBOOK_PASSWORD is set (e.g. on Cloud Run);
// local use without it stays open. Sessions are HMAC-signed cookies, so no session storage is needed.
// Changing the password logs everyone out.
import crypto from 'node:crypto';

const PASSWORD = process.env.SONGBOOK_PASSWORD || '';
const COOKIE = 'sb_session';
const SESSION_DAYS = 120;
const KEY = crypto.createHash('sha256').update(`songbook-session\0${PASSWORD}`).digest();

export const authEnabled = PASSWORD.length > 0;

const sign = (exp) => crypto.createHmac('sha256', KEY).update(String(exp)).digest('base64url');
const sha = (s) => crypto.createHash('sha256').update(String(s)).digest();

export function cookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function validSession(req) {
  const [exp, sig] = (cookies(req)[COOKIE] || '').split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  const a = Buffer.from(sig), b = Buffer.from(sign(exp));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const isHttps = (req) => req.headers['x-forwarded-proto'] === 'https';
const safeNext = (n) => (typeof n === 'string' && n.startsWith('/') && !n.startsWith('//') ? n : '/');

function loginPage(next, failed) {
  const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Songbook · sign in</title><style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#23211d;font:16px/1.4 "Segoe UI",system-ui,sans-serif}
form{background:#fff;padding:28px 30px;border-radius:12px;width:min(340px,86vw);box-shadow:0 10px 40px rgba(0,0,0,.35)}
h1{margin:0 0 4px;font-size:22px}p{margin:0 0 18px;color:#6d6a62;font-size:14px}
input{width:100%;box-sizing:border-box;font:inherit;padding:10px 12px;border:1px solid #dedbd2;border-radius:8px}
button{margin-top:12px;width:100%;font:inherit;padding:10px;border:0;border-radius:8px;background:#b4432c;color:#fff;cursor:pointer}
.err{color:#a01c1c;font-size:14px;margin:10px 0 0}</style></head><body>
<form method="post" action="/login"><h1>♪ Songbook</h1><p>Enter the band password.</p>
<input type="hidden" name="next" value="${esc(next)}">
<input type="password" name="password" autocomplete="current-password" autofocus required>
${failed ? '<div class="err">Wrong password.</div>' : ''}<button>Sign in</button></form></body></html>`;
}

async function readForm(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) { size += c.length; if (size > 10_000) break; chunks.push(c); }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/** Handles /login and /logout, and blocks everything else without a session. Returns true if it answered. */
export async function handleAuth(req, res, url) {
  if (!authEnabled) return false;
  if (url.pathname === '/login') {
    if (req.method === 'POST') {
      const form = await readForm(req);
      const next = safeNext(form.get('next'));
      if (crypto.timingSafeEqual(sha(form.get('password') || ''), sha(PASSWORD))) {
        const exp = Date.now() + SESSION_DAYS * 86400e3;
        res.writeHead(303, {
          Location: next,
          'Set-Cookie': `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`,
        });
        res.end();
      } else {
        await new Promise((r) => setTimeout(r, 1000)); // slow down guessing
        res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(loginPage(next, true));
      }
      return true;
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(loginPage(safeNext(url.searchParams.get('next')), false));
    return true;
  }
  if (url.pathname === '/logout') {
    res.writeHead(303, { Location: '/login', 'Set-Cookie': `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0` });
    res.end();
    return true;
  }
  if (validSession(req)) return false;
  if (url.pathname.startsWith('/api/')) {
    res.writeHead(401, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'Not signed in' }));
  } else {
    res.writeHead(303, { Location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` });
    res.end();
  }
  return true;
}
