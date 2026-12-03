// Several bands on one server: the old single-band data moves into the first band, each band has its
// own password and data, the admin page creates bands, and songs can be copied between bands.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBandDb } from '../band-app.js';

async function startServer(t, dir, env = {}) {
  const probe = net.createServer();
  probe.listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  await new Promise((r) => probe.close(r));
  const server = spawn(process.execPath, [fileURLToPath(new URL('../server.js', import.meta.url))], {
    env: { ...process.env, SONGBOOK_DB: path.join(dir, 'songbook.db'), HOST: '127.0.0.1', PORT: String(port), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let errText = '', outText = '';
  server.stderr.on('data', (d) => { errText += d; });
  const exited = once(server, 'exit');
  // stop the server before the temp folder is removed (its databases are open)
  t.after(async () => {
    if (server.exitCode === null) server.kill('SIGTERM');
    await exited;
    await rm(dir, { recursive: true, force: true });
  });
  // wait until it's listening (it may print other lines first, e.g. about moving the old database)
  const listening = new Promise((resolve) => server.stdout.on('data', (d) => { outText += d; if (outText.includes('running at')) resolve(); }));
  await Promise.race([listening, exited.then(() => { throw Error(`server exited: ${errText}`); })]);
  return `http://127.0.0.1:${port}`;
}

/** A tiny browser: keeps cookies between requests. */
function browser(base) {
  const jar = new Map();
  const cookie = () => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  async function go(method, p, { json, form } = {}) {
    const headers = { Cookie: cookie() };
    let body;
    if (json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
    if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(form).toString(); }
    const r = await fetch(base + p, { method, headers, body, redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) {
      const [kv, ...attrs] = c.split(';');
      const [k, v] = kv.split('=');
      if (attrs.some((a) => a.trim() === 'Max-Age=0')) jar.delete(k.trim()); else jar.set(k.trim(), v);
    }
    const text = await r.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* html */ }
    return { status: r.status, location: r.headers.get('location'), data };
  }
  return { go, jar };
}

test('several bands: migration, separate sign-in and data, admin, copy between bands', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'songbook-bands-'));

  // The old single-band database, as on the live site before this change.
  const legacy = openBandDb(path.join(dir, 'songbook.db'));
  legacy.prepare("INSERT INTO songs (title, body) VALUES ('Legacy Song', 'G\nla la')").run();
  legacy.close();

  const base = await startServer(t, dir, {
    SONGBOOK_PASSWORD: 'old-band-pass', SONGBOOK_FIRST_BAND: 'andonix:Andonix', SONGBOOK_ADMIN_PASSWORD: 'admin-pass-1',
  });
  assert.ok(fs.existsSync(path.join(dir, 'bands', 'andonix.db')), 'old database moved into the first band');
  assert.ok(fs.existsSync(path.join(dir, 'songbook.db.migrated')), 'old file kept, renamed');

  const me = browser(base);
  // one band: the start page goes straight to it; the band needs its (old) password
  assert.equal((await me.go('GET', '/')).location, '/andonix/');
  assert.equal((await me.go('GET', '/andonix')).status, 301);
  assert.equal((await me.go('GET', '/andonix/api/songs')).status, 401);
  assert.match((await me.go('GET', '/andonix/')).location, /^\/andonix\/login\?next=/);
  assert.equal((await me.go('POST', '/andonix/login', { form: { password: 'wrong', next: '/andonix/' } })).status, 401);
  const login = await me.go('POST', '/andonix/login', { form: { password: 'old-band-pass', next: '//evil.example/' } });
  assert.equal(login.status, 303);
  assert.equal(login.location, '/andonix/', 'no redirect off the band');
  const songs = (await me.go('GET', '/andonix/api/songs')).data;
  assert.ok(songs.some((s) => s.title === 'Legacy Song'), 'old songs are in the band');
  assert.equal((await me.go('GET', '/nope/')).status, 404);

  // admin: password-protected; creates a second band
  assert.equal((await me.go('POST', '/admin/bands', { form: { name: 'Blues', slug: 'blues', password: 'blues-pass' } })).status, 401);
  assert.equal((await me.go('POST', '/admin/login', { form: { password: 'admin-pass-1' } })).status, 303);
  assert.match((await me.go('POST', '/admin/bands', { form: { name: 'Admin?', slug: 'admin', password: 'xxxxxxxxx' } })).location, /err=/);
  assert.match((await me.go('POST', '/admin/bands', { form: { name: 'Blues', slug: 'blues', password: 'short' } })).location, /err=/);
  assert.match((await me.go('POST', '/admin/bands', { form: { name: 'Blues', slug: 'blues', password: 'blues-pass' } })).location, /msg=/);
  assert.ok(fs.existsSync(path.join(dir, 'bands', 'blues.db')), 'new band database created right away');
  assert.match((await me.go('GET', '/admin')).data, /\/blues\//);

  // separate sign-in and data
  assert.equal((await me.go('GET', '/blues/api/songs')).status, 401, 'signed into andonix, not blues');
  let band = (await me.go('GET', '/andonix/api/band')).data;
  assert.deepEqual(band.others, [], 'not signed into blues yet: nothing to copy to');
  const legacyId = songs.find((s) => s.title === 'Legacy Song').id;
  assert.equal((await me.go('POST', `/andonix/api/songs/${legacyId}/copy`, { json: { to: 'blues' } })).status, 403);

  await me.go('POST', '/blues/login', { form: { password: 'blues-pass', next: '/blues/' } });
  const bluesSongs = (await me.go('GET', '/blues/api/songs')).data;
  assert.ok(!bluesSongs.some((s) => s.title === 'Legacy Song'), 'blues does not see andonix songs');
  // members and member cookies are per band
  const m = (await me.go('POST', '/blues/api/members', { json: { name: 'Bluesman' } })).data;
  assert.equal((await me.go('GET', '/andonix/api/members')).data.members.length, 0);
  assert.equal(m.name, 'Bluesman');

  // copy a song across
  band = (await me.go('GET', '/andonix/api/band')).data;
  assert.equal(band.name, 'Andonix');
  assert.deepEqual(band.others, [{ slug: 'blues', name: 'Blues' }]);
  const copied = (await me.go('POST', `/andonix/api/songs/${legacyId}/copy`, { json: { to: 'blues' } })).data;
  assert.equal(copied.slug, 'blues');
  const copy = (await me.go('GET', `/blues/api/songs/${copied.id}`)).data;
  assert.equal(copy.title, 'Legacy Song');
  assert.equal(copy.body, 'G\nla la');

  // a new password signs the band's devices out
  assert.match((await me.go('POST', '/admin/bands/blues', { form: { action: 'password', password: 'new-blues-pass' } })).location, /msg=/);
  assert.equal((await me.go('GET', '/blues/api/songs')).status, 401);
  assert.equal((await me.go('GET', '/andonix/api/songs')).status, 200, 'other bands stay signed in');

  // two bands: the start page lists the ones this device is signed into
  const start = await me.go('GET', '/');
  assert.equal(start.status, 200);
  assert.match(start.data, /\/andonix\//);
  assert.doesNotMatch(start.data, /\/blues\//);
});

test('a band without a password (local install) is open, and the admin page is open locally', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'songbook-local-'));
  const base = await startServer(t, dir, { SONGBOOK_PASSWORD: '', SONGBOOK_ADMIN_PASSWORD: '', SONGBOOK_FIRST_BAND: 'home:Home' });
  const me = browser(base);
  assert.equal((await me.go('GET', '/home/api/songs')).status, 200);
  assert.equal((await me.go('GET', '/admin')).status, 200);
  const page = await me.go('GET', '/home/');
  assert.match(page.data, /src="js\/app\.js"/, 'the app loads its files relative to the band');
  assert.equal((await me.go('GET', '/home/js/app.js')).status, 200);
});
