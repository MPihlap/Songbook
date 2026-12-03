// Give every highlight that has no owner yet to one band member:  ==Sha la==  ->  ==@Meelis Sha la==
// Works through the app's API, so it runs against the local app or the hosted one.
//
//   node tools/own-highlights.mjs Meelis                          (local app, band /andonix/)
//   node tools/own-highlights.mjs Meelis https://…/<band>          (hosted; asks for the band password,
//                                                                  or set SONGBOOK_PASSWORD)
//   add --dry-run to only count what would change
import readline from 'node:readline/promises';
import { MARK_OWNER_RE } from '../public/js/chords.js';

const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const [owner, base = 'http://localhost:3070/andonix'] = args.filter((a) => a !== '--dry-run');
if (!owner || !/^[^\s=+~@]+$/.test(owner)) {
  console.error('usage: node tools/own-highlights.mjs <Name> [band-url] [--dry-run]   (one word, e.g. Meelis)');
  process.exit(1);
}

/** Add `@owner ` after every opening marker that has no owner tag. */
export function tagLine(line) {
  let out = '', last = 0, added = 0;
  const open = {};
  for (const m of line.matchAll(/==|\+\+|~~/g)) {
    if (m.index < last) continue;
    out += line.slice(last, m.index + 2);
    last = m.index + 2;
    if (open[m[0]]) { open[m[0]] = false; continue; }
    open[m[0]] = true;
    const tag = line.slice(last).match(MARK_OWNER_RE);
    if (tag) { out += tag[0]; last += tag[0].length; } else { out += `@${owner} `; added++; }
  }
  return { line: out + line.slice(last), added };
}

let cookie = '';
async function api(method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}) },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw Object.assign(new Error(`${method} ${path}: ${r.status}`), { status: r.status });
  return r.json();
}

async function signIn() {
  let password = process.env.SONGBOOK_PASSWORD;
  if (!password) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    password = await rl.question('Band password: ');
    rl.close();
  }
  const r = await fetch(`${base}/login`, {
    method: 'POST', redirect: 'manual',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ password, next: '/' }),
  });
  const set = r.headers.get('set-cookie') || '';
  if (r.status !== 303 || !set.includes('sb_session=')) throw new Error('Sign-in failed (wrong password?)');
  cookie = set.split(';')[0];
}

let songs;
try { songs = await api('GET', '/api/songs'); } catch (e) {
  if (e.status !== 401) throw e;
  await signIn();
  songs = await api('GET', '/api/songs');
}

let changedSongs = 0, tagged = 0;
for (const s of songs) {
  const song = await api('GET', `/api/songs/${s.id}`);
  let added = 0;
  const body = song.body.split('\n').map((l) => { const r = tagLine(l); added += r.added; return r.line; }).join('\n');
  if (!added) continue;
  changedSongs++; tagged += added;
  console.log(`${dryRun ? 'would tag' : 'tagged'} ${String(added).padStart(3)}  ${song.title}`);
  if (!dryRun) await api('PUT', `/api/songs/${s.id}`, { body });
}
console.log(`\n${dryRun ? 'Dry run: would give' : 'Gave'} ${tagged} highlight(s) in ${changedSongs} song(s) to ${owner} (${base}).`);
