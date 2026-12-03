// Import songs + setlists from a JSON file into a running songbook server.
// Usage: node tools/import-json.mjs import.json [http://localhost:3070/<band>]
// JSON: { songs: [{k, title, artist, key, tags, body, layout}], setlists: [{name, date, venue, notes, items: [{kind:'song', k} | {kind:'break', label}]}] }
// Songs whose title already exists (case-insensitive) are updated instead of duplicated.
import fs from 'node:fs';

const [file, base = 'http://localhost:3070/andonix'] = process.argv.slice(2);
if (!file) { console.error('usage: node tools/import-json.mjs import.json [server]'); process.exit(1); }
const data = JSON.parse(fs.readFileSync(file, 'utf8'));

async function req(method, url, body) {
  const r = await fetch(base.replace(/\/$/, '') + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status} ${await r.text()}`);
  return r.json();
}

const existing = await req('GET', '/api/songs');
const byTitle = new Map(existing.map((s) => [s.title.toLowerCase(), s.id]));
const ids = new Map();
let created = 0, updated = 0;
for (const s of data.songs) {
  const payload = { title: s.title, artist: s.artist || '', key: s.key || '', tags: s.tags || '', body: s.body || '', layout: s.layout || {} };
  const id = byTitle.get(s.title.toLowerCase());
  if (id) { await req('PUT', `/api/songs/${id}`, payload); ids.set(s.k, id); updated++; }
  else { const r = await req('POST', '/api/songs', payload); ids.set(s.k, r.id); created++; }
}
console.log(`songs: ${created} created, ${updated} updated`);

const lists = await req('GET', '/api/setlists');
for (const sl of data.setlists || []) {
  const items = sl.items.map((it) => (it.kind === 'break'
    ? { kind: 'break', label: it.label }
    : { kind: 'song', song_id: ids.get(it.k), transpose: 0 }));
  const missing = sl.items.filter((it, i) => it.kind === 'song' && !items[i].song_id).map((it) => it.k);
  if (missing.length) throw new Error(`setlist "${sl.name}" references unknown songs: ${missing.join(', ')}`);
  const payload = { name: sl.name, date: sl.date || '', venue: sl.venue || '', notes: sl.notes || '', items };
  const same = lists.find((l) => l.name === sl.name);
  if (same) await req('PUT', `/api/setlists/${same.id}`, payload);
  else await req('POST', '/api/setlists', payload);
  console.log(`setlist: ${sl.name} (${items.filter((i) => i.kind === 'song').length} songs)`);
}
