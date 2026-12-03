// Songbook server: plain Node (>= 22.13) with the built-in SQLite module. No npm deps.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { SEED_SONGS } from './seed.js';
import { handleAuth, authEnabled, cookies } from './auth.js';
import { keepPlanner, registerPlanner } from './planner-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 3070;
const HOST = process.env.HOST || '127.0.0.1'; // 0.0.0.0 in the container
const DB_PATH = process.env.SONGBOOK_DB || path.join(__dirname, 'data', 'songbook.db');
const PUBLIC = path.join(__dirname, 'public');

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const db = new DatabaseSync(DB_PATH);
db.exec(`
  PRAGMA foreign_keys = ON;
  PRAGMA journal_mode = WAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS songs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT '',
    artist TEXT NOT NULL DEFAULT '',
    key TEXT NOT NULL DEFAULT '',
    capo INTEGER NOT NULL DEFAULT 0,
    tempo TEXT NOT NULL DEFAULT '',
    duration TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    layout TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS setlists (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL DEFAULT '',
    date TEXT NOT NULL DEFAULT '',
    venue TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );
  CREATE TABLE IF NOT EXISTS setlist_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    setlist_id INTEGER NOT NULL REFERENCES setlists(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    kind TEXT NOT NULL DEFAULT 'song',
    song_id INTEGER REFERENCES songs(id) ON DELETE CASCADE,
    transpose INTEGER NOT NULL DEFAULT 0,
    label TEXT NOT NULL DEFAULT '',
    notes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_items_setlist ON setlist_items(setlist_id, position);
  CREATE TABLE IF NOT EXISTS members (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE
  );
  CREATE TABLE IF NOT EXISTS member_notes (
    member_id INTEGER NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    song_id INTEGER NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
    body TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT (datetime('now')),
    PRIMARY KEY (member_id, song_id)
  );
`);

const SONG_FIELDS = ['title', 'artist', 'key', 'capo', 'tempo', 'duration', 'tags', 'body', 'layout'];
const SETLIST_FIELDS = ['name', 'date', 'venue', 'notes', 'options'];

function insertSong(s) {
  const vals = SONG_FIELDS.map((f) => normField(f, s[f]));
  const r = db.prepare(`INSERT INTO songs (${SONG_FIELDS.join(',')}) VALUES (${SONG_FIELDS.map(() => '?').join(',')})`).run(...vals);
  return Number(r.lastInsertRowid);
}

function normField(f, v) {
  if (f === 'layout' || f === 'options') return JSON.stringify(v && typeof v === 'object' ? v : {});
  if (f === 'capo') return Number.parseInt(v, 10) || 0;
  return v == null ? '' : String(v);
}

if (db.prepare('SELECT COUNT(*) AS n FROM songs').get().n === 0) {
  for (const s of SEED_SONGS) insertSong(s);
}

const parseJson = (s) => { try { return JSON.parse(s || '{}'); } catch { return {}; } };
const songOut = (r) => r && { ...r, layout: parseJson(r.layout) };
const setlistOut = (r) => r && { ...r, options: parseJson(r.options) };

function getSetlist(id) {
  const sl = setlistOut(db.prepare('SELECT * FROM setlists WHERE id = ?').get(id));
  if (!sl) return null;
  sl.items = db.prepare(`
    SELECT i.id, i.kind, i.song_id, i.transpose, i.label, i.notes,
           s.title, s.artist, s.key, s.duration
    FROM setlist_items i LEFT JOIN songs s ON s.id = i.song_id
    WHERE i.setlist_id = ? ORDER BY i.position`).all(id);
  return sl;
}

function writeItems(setlistId, items) {
  db.prepare('DELETE FROM setlist_items WHERE setlist_id = ?').run(setlistId);
  const ins = db.prepare('INSERT INTO setlist_items (setlist_id, position, kind, song_id, transpose, label, notes) VALUES (?,?,?,?,?,?,?)');
  items.forEach((it, i) => {
    const kind = it.kind === 'break' ? 'break' : 'song';
    ins.run(setlistId, i, kind, kind === 'song' ? Number(it.song_id) : null,
      Number.parseInt(it.transpose, 10) || 0, String(it.label || ''), String(it.notes || ''));
  });
}

function tx(fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
}

function insertSetlist(body) {
  const vals = SETLIST_FIELDS.map(f => normField(f, body[f]));
  const result = db.prepare(`INSERT INTO setlists (${SETLIST_FIELDS.join(',')}) VALUES (?,?,?,?,?)`).run(...vals);
  const id = Number(result.lastInsertRowid);
  if (Array.isArray(body.items)) writeItems(id, body.items);
  return id;
}

// ---------- routes ----------
const routes = [];
const route = (method, pattern, handler) => routes.push({ method, re: new RegExp(`^${pattern.replace(/:(\w+)/g, '(?<$1>\\d+)')}$`), handler });

route('GET', '/api/songs', () =>
  db.prepare(`SELECT id, title, artist, key, capo, tempo, duration, tags, updated_at,
    (SELECT COUNT(*) FROM setlist_items i WHERE i.song_id = songs.id) AS setlist_count
    FROM songs ORDER BY title COLLATE NOCASE`).all());

// The member picked on this device (trust-based, set by the client in the sb_member cookie).
function memberOf(req) {
  const id = Number.parseInt(cookies(req).sb_member, 10);
  return id ? db.prepare('SELECT id, name FROM members WHERE id = ?').get(id) || null : null;
}

route('GET', '/api/songs/:id', ({ id }, _, req) => {
  const song = songOut(db.prepare('SELECT * FROM songs WHERE id = ?').get(id));
  const me = memberOf(req);
  if (song) song.my_note = me ? db.prepare('SELECT body FROM member_notes WHERE member_id = ? AND song_id = ?').get(me.id, id)?.body || '' : '';
  return song;
});

route('PUT', '/api/songs/:id/mynote', ({ id }, body, req) => {
  const me = memberOf(req);
  if (!me) throw Object.assign(new Error('Pick your name first'), { status: 400 });
  const text = String(body?.body || '');
  if (text.trim()) {
    db.prepare(`INSERT INTO member_notes (member_id, song_id, body) VALUES (?, ?, ?)
      ON CONFLICT(member_id, song_id) DO UPDATE SET body = excluded.body, updated_at = datetime('now')`).run(me.id, id, text);
  } else {
    db.prepare('DELETE FROM member_notes WHERE member_id = ? AND song_id = ?').run(me.id, id);
  }
  return { ok: true };
});

route('GET', '/api/members', (_, __, req) => ({
  members: db.prepare('SELECT id, name FROM members ORDER BY name COLLATE NOCASE').all(),
  me: memberOf(req),
}));

route('POST', '/api/members', (_, body) => {
  const name = String(body?.name || '').trim();
  if (!name) throw Object.assign(new Error('Name is required'), { status: 400 });
  const found = db.prepare('SELECT id, name FROM members WHERE name = ?').get(name);
  if (found) return found;
  const r = db.prepare('INSERT INTO members (name) VALUES (?)').run(name);
  return { id: Number(r.lastInsertRowid), name };
});

route('PUT', '/api/members/:id', ({ id }, body) => {
  const name = String(body?.name || '').trim();
  if (!name) throw Object.assign(new Error('Name is required'), { status: 400 });
  db.prepare('UPDATE members SET name = ? WHERE id = ?').run(name, id);
  return db.prepare('SELECT id, name FROM members WHERE id = ?').get(id);
});

route('DELETE', '/api/members/:id', ({ id }) => { db.prepare('DELETE FROM members WHERE id = ?').run(id); return { ok: true }; });

route('POST', '/api/songs', (_, body) => songOut(db.prepare('SELECT * FROM songs WHERE id = ?').get(insertSong(body || {}))));

route('PUT', '/api/songs/:id', ({ id }, body) => {
  if (body && 'layout' in body) {
    const saved = db.prepare('SELECT layout FROM songs WHERE id = ?').get(id);
    if (!saved) return null;
    body.layout = keepPlanner(body.layout, parseJson(saved.layout));
  }
  const fields = SONG_FIELDS.filter((f) => body && f in body);
  if (fields.length) {
    db.prepare(`UPDATE songs SET ${fields.map((f) => `${f} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .run(...fields.map((f) => normField(f, body[f])), id);
  }
  return songOut(db.prepare('SELECT * FROM songs WHERE id = ?').get(id));
});

route('DELETE', '/api/songs/:id', ({ id }) => { db.prepare('DELETE FROM songs WHERE id = ?').run(id); return { ok: true }; });

route('GET', '/api/setlists', () =>
  db.prepare(`SELECT s.id, s.name, s.date, s.venue, s.updated_at, s.options,
    (SELECT COUNT(*) FROM setlist_items i WHERE i.setlist_id = s.id AND i.kind = 'song') AS song_count
    FROM setlists s ORDER BY s.date DESC, s.updated_at DESC`).all()
    // the list only needs the planner part (gig or rehearsal, status, time)
    .map(({ options, ...l }) => ({ ...l, planner: parseJson(options)?.planner || {} })));

route('GET', '/api/setlists/:id', ({ id }) => getSetlist(id));

route('POST', '/api/setlists', (_, body = {}) => tx(() => getSetlist(insertSetlist(body))));

route('PUT', '/api/setlists/:id', ({ id }, body = {}) => tx(() => {
  const saved = db.prepare('SELECT options, date FROM setlists WHERE id = ?').get(id);
  if (!saved) return null;
  if ('expectedDate' in body && saved.date !== body.expectedDate && saved.date !== body.date) {
    throw Object.assign(new Error('The date changed in another view. Reopen the setlist to edit it.'), { status: 409 });
  }
  const options = parseJson(saved.options);
  const moved = options?.planner?.kind === 'rehearsal' && 'date' in body && body.date !== saved.date;
  if ('options' in body || moved) {
    body.options = keepPlanner('options' in body ? body.options : options, options, moved);
  }
  const fields = SETLIST_FIELDS.filter((f) => f in body);
  if (fields.length) {
    db.prepare(`UPDATE setlists SET ${fields.map((f) => `${f} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .run(...fields.map((f) => normField(f, body[f])), id);
  }
  if (Array.isArray(body.items)) writeItems(id, body.items);
  return getSetlist(id);
}));

route('DELETE', '/api/setlists/:id', ({ id }) => { db.prepare('DELETE FROM setlists WHERE id = ?').run(id); return { ok: true }; });

registerPlanner({ db, route, tx, parseJson, insertSong, insertSetlist, memberOf });

route('GET', '/api/backup', () => ({
  version: 1,
  exported_at: new Date().toISOString(),
  songs: db.prepare('SELECT * FROM songs').all().map(songOut),
  setlists: db.prepare('SELECT * FROM setlists').all().map(setlistOut),
  setlist_items: db.prepare('SELECT * FROM setlist_items').all(),
  members: db.prepare('SELECT * FROM members').all(),
  member_notes: db.prepare('SELECT * FROM member_notes').all(),
}));

route('POST', '/api/restore', (_, data) => {
  if (!data || !Array.isArray(data.songs)) throw Object.assign(new Error('Not a songbook backup file'), { status: 400 });
  return tx(() => {
    db.exec('DELETE FROM member_notes; DELETE FROM members; DELETE FROM setlist_items; DELETE FROM setlists; DELETE FROM songs;');
    const s = db.prepare(`INSERT INTO songs (id, ${SONG_FIELDS.join(',')}, created_at, updated_at) VALUES (?, ${SONG_FIELDS.map(() => '?').join(',')}, ?, ?)`);
    for (const r of data.songs) s.run(r.id, ...SONG_FIELDS.map((f) => normField(f, r[f])), r.created_at || new Date().toISOString(), r.updated_at || new Date().toISOString());
    const l = db.prepare(`INSERT INTO setlists (id, ${SETLIST_FIELDS.join(',')}, created_at, updated_at) VALUES (?, ?,?,?,?,?, ?, ?)`);
    for (const r of data.setlists || []) l.run(r.id, ...SETLIST_FIELDS.map((f) => normField(f, r[f])), r.created_at || '', r.updated_at || '');
    const i = db.prepare('INSERT INTO setlist_items (id, setlist_id, position, kind, song_id, transpose, label, notes) VALUES (?,?,?,?,?,?,?,?)');
    for (const r of data.setlist_items || []) i.run(r.id, r.setlist_id, r.position, r.kind, r.song_id ?? null, r.transpose || 0, r.label || '', r.notes || '');
    // Older backups have no members/notes: those tables simply stay empty.
    const m = db.prepare('INSERT INTO members (id, name) VALUES (?, ?)');
    for (const r of data.members || []) m.run(r.id, r.name);
    const n = db.prepare('INSERT INTO member_notes (member_id, song_id, body, updated_at) VALUES (?, ?, ?, ?)');
    for (const r of data.member_notes || []) n.run(r.member_id, r.song_id, r.body || '', r.updated_at || '');
    return { ok: true, songs: data.songs.length };
  });
});

// ---------- http ----------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png' };

function send(res, status, data, type = 'application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(data) : data);
}

async function readBody(req) {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString('utf8');
  return s ? JSON.parse(s) : undefined;
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/healthz') return send(res, 200, { ok: true });
    if (await handleAuth(req, res, url)) return;
    if (url.pathname.startsWith('/api/')) {
      for (const r of routes) {
        const m = r.method === req.method && url.pathname.match(r.re);
        if (!m) continue;
        const body = ['POST', 'PUT'].includes(req.method) ? await readBody(req) : undefined;
        const out = r.handler(m.groups || {}, body, req);
        return out == null ? send(res, 404, { error: 'Not found' }) : send(res, 200, out);
      }
      return send(res, 404, { error: 'Not found' });
    }
    let file = path.normalize(path.join(PUBLIC, decodeURIComponent(url.pathname)));
    if (!file.startsWith(PUBLIC)) return send(res, 403, 'Forbidden', 'text/plain');
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(PUBLIC, 'index.html');
    send(res, 200, fs.readFileSync(file), MIME[path.extname(file)] || 'application/octet-stream');
  } catch (e) {
    console.error(e);
    send(res, e.status || 500, { error: e.message });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`Songbook running at http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}  (database: ${DB_PATH}${authEnabled ? ', password required' : ''})`);
});

// Cloud Run sends SIGTERM before stopping the container: finish requests and close the DB cleanly.
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.on(sig, () => {
    server.close(() => { try { db.close(); } catch {} process.exit(0); });
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
