// The list of bands (data/admin.db): name, address (slug) and hashed password for each.
// Each band's songs live in their own file, data/bands/<slug>.db (see band-app.js).
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Paths the server uses itself, so they can't be band addresses.
const RESERVED = new Set(['admin', 'api', 'login', 'logout', 'healthz', 'js', 'examples', 'static', 'assets', 'bands', 'favicon.ico', 'style.css']);
export const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;

export function slugProblem(slug) {
  if (!SLUG_RE.test(slug || '')) return 'Use 1–40 lowercase letters, digits or dashes (e.g. "andonix" or "the-blues-band").';
  if (RESERVED.has(slug)) return `"${slug}" is used by the app itself. Choose another address.`;
  return null;
}

/** scrypt hash as "salt:hash" (hex). An empty password stays empty: that band needs no sign-in. */
export function hashPassword(pw) {
  if (!pw) return '';
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${crypto.scryptSync(pw, salt, 32).toString('hex')}`;
}

export function checkPassword(pw, stored) {
  const [salt, hash] = (stored || '').split(':');
  if (!salt || !hash) return false;
  const a = crypto.scryptSync(String(pw || ''), Buffer.from(salt, 'hex'), 32);
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function openRegistry(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS bands (
      slug TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      pw_hash TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  `);
  // Signs sign-in cookies. Kept in the (backed-up) database so sessions survive restarts.
  let secret = db.prepare("SELECT value FROM settings WHERE key = 'secret'").get()?.value;
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    db.prepare("INSERT INTO settings (key, value) VALUES ('secret', ?)").run(secret);
  }

  return {
    secret,
    list: () => db.prepare('SELECT slug, name, pw_hash, created_at FROM bands ORDER BY name COLLATE NOCASE').all(),
    get: (slug) => db.prepare('SELECT slug, name, pw_hash, created_at FROM bands WHERE slug = ?').get(slug) || null,
    create({ slug, name, password }) {
      const problem = slugProblem(slug);
      if (problem) throw Object.assign(new Error(problem), { status: 400 });
      if (!String(name || '').trim()) throw Object.assign(new Error('Give the band a name.'), { status: 400 });
      if (this.get(slug)) throw Object.assign(new Error(`There is already a band at /${slug}/.`), { status: 400 });
      db.prepare('INSERT INTO bands (slug, name, pw_hash) VALUES (?, ?, ?)').run(slug, String(name).trim(), hashPassword(password));
      return this.get(slug);
    },
    rename(slug, name) {
      if (!String(name || '').trim()) throw Object.assign(new Error('Give the band a name.'), { status: 400 });
      db.prepare('UPDATE bands SET name = ? WHERE slug = ?').run(String(name).trim(), slug);
    },
    /** Changing the password signs everyone in that band out (the cookie key depends on it). */
    setPassword(slug, password) {
      db.prepare('UPDATE bands SET pw_hash = ? WHERE slug = ?').run(hashPassword(password), slug);
    },
    close: () => db.close(),
  };
}
