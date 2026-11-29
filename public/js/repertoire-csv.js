// One spreadsheet row represents a gig slot or a song at a rehearsal.
function readRows(source) {
  const text = source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n') + '\n';
  const rows = [];
  let cells = [], value = '', quoted = false, afterQuote = false;
  let line = 1, start = 1;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { value += '"'; i++; }
      else if (ch === '"') { quoted = false; afterQuote = true; }
      else { value += ch; if (ch === '\n') line++; }
    } else if (ch === ',' || ch === '\n') {
      cells.push(value.trim());
      value = '';
      afterQuote = false;
      if (ch === '\n') {
        if (cells.some(Boolean)) rows.push({ line: start, cells });
        cells = [];
        start = ++line;
      }
    } else if (ch === '"' && !value && !afterQuote) {
      quoted = true;
    } else if (afterQuote || ch === '"') {
      throw new Error(`Unexpected character near a quotation mark on CSV line ${line}.`);
    } else {
      value += ch;
    }
  }
  if (quoted) throw new Error(`Unclosed quoted field starting on CSV line ${start}.`);
  return rows;
}

const fold = text => text.normalize('NFKC').toLowerCase();

// Later slots may omit metadata already supplied for this event or arrangement.
function mergeFields(target, fields, line) {
  for (const [name, value] of Object.entries(fields)) {
    if (!value) continue;
    if (target[name] && fold(target[name]) !== fold(value)) {
      throw new Error(`Conflicting ${name} on CSV line ${line}.`);
    }
    target[name] ??= value;
  }
}

export function convertRepertoireCsv(source) {
  const [header, ...rows] = readRows(source);
  const names = (header?.cells || []).map(fold);
  for (const required of ['type', 'date', 'title']) {
    if (!names.includes(required)) throw new Error(`Missing CSV column "${required}".`);
  }
  if (names.includes('') || new Set(names).size !== names.length) throw new Error('Each CSV column needs a unique name.');
  if (!rows.length) throw new Error('The CSV contains no events.');

  const songs = new Map(), gigs = new Map(), rehearsals = new Map();
  function songFor(row, line) {
    const identity = row.ref ? ['ref', row.ref] : ['song', fold(row.title), fold(row.artist || '')];
    const key = JSON.stringify(identity);
    if (!songs.has(key)) songs.set(key, { ref: 's' + (songs.size + 1) });
    const song = songs.get(key);
    mergeFields(song, { title: row.title, artist: row.artist, reference_version: row.version, performance_key: row.key }, line);
    return song.ref;
  }
  for (const { cells, line } of rows) {
    if (cells.length > names.length) throw new Error(`Too many columns on CSV line ${line}. Quote fields containing commas.`);
    const row = Object.fromEntries(names.map((name, i) => [name, cells[i] || '']));
    if (!row.date) throw new Error(`Missing date on CSV line ${line}.`);
    const type = fold(row.type);
    if (type === 'gig') {
      if (!row.name || !row.set || !row.title) throw new Error(`Gig rows need a name, set and title on CSV line ${line}.`);
      const key = JSON.stringify([row.date, fold(row.name)]);
      if (!gigs.has(key)) gigs.set(key, { name: row.name, date: row.date, sets: [] });
      const gig = gigs.get(key);
      mergeFields(gig, { venue: row.venue, formation: row.formation, playlist: row.playlist, playlist_assignment: row.playlist_assignment }, line);
      if (gig.sets.at(-1)?.label !== row.set) gig.sets.push({ label: row.set, song_refs: [] });
      gig.sets.at(-1).song_refs.push(songFor(row, line));
    } else if (type === 'rehearsal') {
      if (!!row.start !== !!row.end) throw new Error(`Give both start and end times or leave both blank on CSV line ${line}.`);
      const time = row.start ? `${row.start}-${row.end}` : '';
      const key = JSON.stringify([row.date, time]);
      if (!rehearsals.has(key)) rehearsals.set(key, { date: row.date, time, songs: [] });
      const rehearsal = rehearsals.get(key);
      mergeFields(rehearsal, { name: row.name, venue: row.venue, status: row.status }, line);
      if (row.title) rehearsal.songs.push({ song_ref: songFor(row, line), readiness: row.readiness || 'pending' });
    } else {
      throw new Error(`Choose gig or rehearsal on CSV line ${line}.`);
    }
  }
  return { catalog: [...songs.values()], programmes: [...gigs.values()], rehearsal_plan: [...rehearsals.values()] };
}
